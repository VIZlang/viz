# Refusal policy: what a component does with a message it does not take (research and design)

**Status: reviewed; the owner's decisions are taken (2026-12-16): Q1 to Q13 accepted as recommended (section 7).**
No code is changed by this document. It answers the owner's request that a component
be able to read its messages in different ways: when a message is refused, either go on to the next one or wait until
it can be taken, and that the choice be flagged. It inventories every way a received message is refused or not taken
today, in the model and in the runtime (section 2), lists what does not agree (section 3), defines three policies,
`reject`, `wait` and `park` (section 4), proposes how the choice is declared and reported (section 5), how it stays
proved (section 6), and leaves the decisions to the owner (section 7).

The code cited is `packages/vizlang/src/run/step.ts` (`Semantics`), `packages/vizlang/src/runtime/index.ts`
(`Runtime`) and `packages/vizlang/src/runtime/http.ts` (`serveHttp`), on the branch `release/0.2`. The reproductions
of section 3 were run against that code.

## 0. The results in brief

- **Today every refusal is "continue".** In the model, a message the component does not take leaves the head of its
  queue (rule 4, the `late` delivery, a date outside its window, an opening beyond `max`), and the next message can be
  delivered. In the runtime there is no queue to the component at all (L0's late send: a message enters the model when
  the runtime takes it); a refused message is answered once (409 or 429 over HTTP), and a VIZ sender settles any 4xx
  as taken and sends the next. Nothing ever waits on purpose. What looks like waiting (a 5xx that the sender retries
  three times and then loses) is an accident of the adapter, not a policy. (L0-F3's fix, item 1 M2, adds the first
  deliberate wait: an opening on a port that the component provides, while it has `max + 1 + 64` conversation entries,
  is answered 503 `deferred`, whatever the policy; section 4.2.)
- **A refusal is almost invisible.** Only the opening beyond `max` has an event (`p~Refused`). Rule 4 and the window
  rejections have none, so no property can count or forbid them, no verdict says that one is reachable, and the
  model's peer is never told: its protocol state stays ahead of the component's.
- **Eight findings** (RP-F1 to RP-F8, section 3), four of them checked by running the code: the 409 body has no
  `reason` (a timeline or date window rejection carries neither `state` nor `error`); `Idempotency-Key` caches the 409
  of a value that was only early, so the same request retried once the value is inside its window is still refused
  (replayed); `late` is reported for an instant on either side of its window, so "too early" (which time cures) and
  "too late" (which nothing cures) cannot be told apart; a reply rejected on a `requires` port and retried with the
  same `Message-Id` gets `discarded` (200).
- **Policies.** `reject` (today's behavior, the owner's "continue"), `wait` (the message stays at the head of its
  queue until it can be taken; only where time or load can lift the refusal: a value above its window, an opening
  beyond `max`), and `park` (taken off the queue, set aside for the host, and visible as the event `p~Parked`).
- **Flagged.** A `refusals { … }` block in the service, written like `faults`: `early wait on cli, late park on cli,
  capacity wait on cli`. Without it every cause is `reject`, as today (but for L0-F3's deferral), and `viz check`
  warns (`warning.refusal_undeclared`) for each window field and each `max` port that has no declared policy. The result
  gains `refusals`, which causes the search reached on which port and what the policy did with them; the runtime and
  the HTTP adapter report `cause` and the new outcomes `deferred` (503, `Retry-After`) and `parked`.
- **Proof.** `wait` is a delay, which the model already has: a deferred delivery records nothing and is no action of
  the model's run (lemma W, the same argument as L0's T4 and T9). For instants and timelines the model does not change
  at all; for dates and for `capacity` one enabling condition of `Semantics.deliver` changes. `park` is rule 4 plus an
  event. Each is a case of L0 and of G7's bounded check.
- **Where it belongs.** The report fixes and the flag are 0.2 and change no verdict. `wait` is 0.2, after item 1's M2
  fixes of L0-F2 (one message at a time per queue) and L0-F3 (an opening not taken is a 503), on which it depends:
  L0-F3's fix is itself a `wait`. `park` with a durable dead-letter record needs item 1's store (0.2, late). Holding a
  message at the receiver, and the native broker's `Reject`, are 0.4.

## 1. Terms

- **A refusal**: a message reaches the component's runtime and its handler does not run, for a reason of the message
  (its protocol state, a value outside its window) or of the runtime (no room for another conversation). A copy that
  is discarded or replayed is not a refusal: it was taken once.
- **The queue position.** In the model each port (each conversation on a keyed port) has a FIFO queue to the
  component; only its head may be delivered, unless `order none` or a `reorder` budget. A refusal either **consumes**
  the head (the next message becomes the head: "continue") or **leaves** it (nothing behind it can be delivered:
  "wait").
- **The runtime's side.** The runtime is pushed messages by its host (`Runtime.receive`, one POST per message). With
  L0's late send (durable-l0.md, section 3) its queues to the component are always empty: the queue lives at the
  sender. So in the runtime "continue" means the sender is told the message is done (a final answer, which settles
  it), and "wait" means the sender is told to send it again later and keeps it at the head of its own queue.
- **The causes**, as this document names them: `protocol` (rule 4), `late` (a value below its window: it can never be
  taken), `early` (a value above its window: time may cure it), `capacity` (an opening beyond `max`). With several
  window fields the cause is the message's, not a field's (section 4.2): `early` only if time can bring every field
  inside its window at once, `late` otherwise.

## 2. Inventory

### 2.1 The table

"Model" is the step function (`Semantics.step`, what `viz check` and `viz run` explore). "Runtime" is `Runtime.receive`
and `serveHttp`. "Sender" is what a VIZ sender's `serveHttp` did with the answer when this was written (`send`: a status below 500
settled the message; a 5xx or a network error was retried, `attempts` times, then the message was lost and passed to
`onLost`). What it does since is in durable-l0.md, L0-F19.

| # | Cause | Model | Runtime and HTTP | Sender | Position | Copies, redelivery |
|---|---|---|---|---|---|---|
| R1 | protocol gate (rule 4) | the head leaves its queue, outcome `rejected`, no event; the peer's protocol state is not moved back | `rejected`, `reason: "protocol"`, `state`; the step commits (the id stays in `seen`); 409 | settles: taken | continue | a retry with the same id on a `requires` port is `discarded` (RP-F4); on a `dedup` port no record is made, a copy is checked again |
| R2 | instant outside `time[A..B]` | `deliver` with `late: true` (`Semantics.delivers`, for every message with an instant except a copy on a `requires` port), `rejected`, no event | `receiveIn` computes `late` for an offset below A **or above B**; the step returns `rejected`; `reason: "late"`; 409 | settles | continue | a `dedup` copy is replayed before the check, late or not |
| R3 | date outside `D[lo..hi]` | the checker sends every unit; `Semantics.outOfWindow` in `deliver`, `rejected`, no event | the same step; `apply` sets `reason: "window"`; 409 with no `reason`, `state` or `error` in the body (RP-F3) | settles | continue | a `dedup` copy is replayed before the check |
| R4 | timeline value outside `H[A..B]` | never: the environment chooses an offset inside the window (`Disabled` outside) | 0.1 runtime (`Runtime.receive`, `serveHttp`): `receiveIn` rejects before the step and before the record lookup, with no event (L0-F6, fixed; it had a `?` event), `reason: "window"`, nothing recorded (no id in `seen`, no `dedup` record); 409, kept for the `Idempotency-Key` (RP-F5). Durable runtime (`DurableRuntime`, `serveDurable`): the same rejection, but for a single delivery (`receive`) `runSteps` commits it, as it commits every `rejected` delivery: the commit has an entry in the response index, with the 409 as its response (a committed rejection is no receipt: no fence raised, no copy counted), and it also records the breaches its attempt found before the window check (a timeline that moved back beyond its budget, say), reported with the commit's id; a unit (`receiveUnit`, and over HTTP a VIZ sender's hand-off) with a member rejected is committed the same way, that member with its rejection and the others as they are taken, and answered 200 with the outcome of each (durable-proof.md 3.7; durable-l0.md, L0-F16) | settles | continue | 0.1 runtime: a copy is rejected, not replayed (spec, "dedup"). Durable runtime: a retry of a committed rejection (`retry`; over HTTP a request with a `Message-Id` or `Idempotency-Key` on a `provides` port) is answered from the response index with the same rejection, also once the value is inside its window (item9-proof.md 3.1, `ref`, and check 8) |
| R5 | opening beyond `max` | rule 5's refused branch: event `p~Refused` (properties see it), outcome `refused`; the entry goes at `tidy` | `refused`, committed; 429. L0-F3: the runtime also refuses openings the model cannot send (its fix defers them: 503, section 4.2) | settles | continue | the copy of a refused opening is a new opening |
| R6 | stale reply of a closed `key exchange` | discarded (a closed exchange) | `discarded` before anything, 200 | settles | continue | |
| R7 | network copy on a `requires` port | rule 3, `discarded` | `discarded` by `seen`, 200 | settles | continue | |
| R8 | bad message (unknown message, missing field, value outside its type, no `Conversation-Key`) | never (E1: a peer follows its contract) | `BadMessage`, 400, nothing recorded | settles | continue | |
| R9 | step outside the date ranges | never (the horizon ends runs) | violation `outside_date_range`, 500, a breach; the `Message-Id` is not kept, the 500 is kept for the `Idempotency-Key` | retries, then lost | wait, bounded, then a loss | |
| R10 | a refused step (property, `runtime_error`, `missing_handler`, `send_outside_protocol`, `too_many_conversations`, `queue_full`) | a violation: a verdict | 500; the `Message-Id` is not kept, the 500 is kept for the `Idempotency-Key` | retries, then lost | wait, bounded, then a loss | on a `provides` port the retries get the cached 500 |
| R11 | reentrant delivery | never | 500 `error`, nothing recorded, not cached | retries | wait, bounded | |
| R12 | a message after a contract timeout closed its conversation | what is in flight is dropped at the timeout | nothing is queued (late send); a later message opens a new conversation or is R1 | | continue | |

Two existing forms are refusals in the protocol rather than by the runtime, and are the precedent for "flagged":
`Publish`'s `Rejected` (std/broker.viz), an ordinary message the peer sends, and `dead_letter N`, whose event
`p~DeadLetter(fields)` lets a property count what a broker gave up on.

### 2.2 What the table says

- **Every refusal of R1 to R8 consumes the message.** There is no "wait" anywhere in the model; the rows R9 to R11
  that look like waiting are refused steps, outside the model's runs (a verdict, a breach, a host error), which a VIZ
  sender retries `attempts` times and then loses.
- **`queue_full` is not a refusal of a received message.** It is the component's own send overflowing `queue` (rule
  5.4), a violation the checker reports. A proved component meets it in the runtime only through L0-F1 (a settlement
  processed late), where it is R10; L0-F1's fix removes it.
- **The window is the environment's in two of three cases.** For dates (R3) the checker explores values outside the
  window; for instants (R2) it explores "outside" as one branch, `late`, without saying which side; for timelines (R4)
  it never sends one. The runtime meets all three.

## 3. Findings

RP-F3 to RP-F5 and the `reason` of RP-F2 were reproduced with a script that builds the conformance cases `timeline`
and `time` (test/conformance/cases) with `loadGenerated` and calls `Runtime.receive` and `serveHttp`; the outputs
below are its own.

### RP-F1. A refusal leaves the model's peer ahead of the component, and no property can see it

Rule 4 moves nothing: the peer's protocol state, which moved when it sent (rule 1), stays where it is. On a plain port
the two sides then disagree for good: with `Idle ? Authorize -> Analyzing`, a rejected `Authorize` leaves the peer in
`Analyzing` (it waits for an answer) and the component in `Idle` (it waits for a request), and neither can move on
that port. No `deadlock` is reported (the component's state has a receive), and no `obligation` (no `?Authorize`
event armed a `respond`). On a keyed port an opening rejected this way leaves nothing (`tidy` drops the entry); a
rejection inside a conversation leaves it stuck in the same way.

This is sound for the component: by L0's mapping a rejected original is no action of the run (durable-l0.md,
section 9, on case 5 of durable-proof.md 4.6), and the run in which the peer never sent it, and later sent another
message, is explored too. It is still the heart of the request: a verdict never says that a refusal can happen, and
a property cannot bound one (only `~Refused` and `~DeadLetter` are events).

### RP-F2. `late` names both sides of an instant's window

`receiveIn` sets `late` when an offset is below `A` or above `B`; the step's `late: true` delivery is "an instant
outside its window". Reproduced: `Open` of case `time` (`time[2ms..4ms]`) with an instant 100 ms ahead gives
`rejected late`. For dates and timelines the reason is `window`, again for both sides. The side decides whether
waiting can help (section 4.2), and no report gives it.

### RP-F3. The 409 body does not say why

`serveHttp` builds the body from `outcome`, `events`, `sent`, `state` with an `error` (protocol), an `error` for
`late`, and `violation`; `Delivery.reason` is never written. A date or timeline window rejection is a 409 with
neither `state` nor `error`. Reproduced (case `timeline`, counter at 100, `Offer` with expiry 110 against `[3..5]`):
`409 {"outcome":"rejected","events":[{"port":"cli","dir":"?","msg":"Offer","values":[110,1]}],"sent":[]}`. The `?`
event in that body is L0-F6.

### RP-F4. A rejected reply on a `requires` port, retried, is "discarded"

A rejected step commits (`apply` keeps `r.state`, `att.committed`), so its `Message-Id` stays in `seen`; the retry is
then a network copy (rule 3). Reproduced (case `time`, `be` in `Idle`): `Ok` with id `r1` gives `rejected protocol`,
the same `Ok` with `r1` again gives `discarded`. A sender that retries a 409 gets a 200. The model agrees (a copy on
a `requires` port is discarded), so this is a report difference, not a divergence; it matters for `wait`, whose
deferral must not record the id.

### RP-F5. The `Idempotency-Key` keeps a 409 that time would cure

`serveHttp` keeps every response for its `Idempotency-Key`, except `runtime.reentrant_delivery`. Reproduced (case
`timeline`): `Offer` with expiry 110 at counter 100 is 409; at counter 106 the value is inside its window, and the
same request with the same key gets the cached 409 with `Idempotent-Replayed: true`; with a new key it is
`received`. The same holds of the 500 of `outside_date_range` before the range starts (R9): the spec says "a message
refused there is not recorded, so its retry inside the ranges is not a copy", which is true of `Message-Id` and not of
the `Idempotency-Key` of a `provides` port.

### RP-F6. A VIZ sender takes a 409 or a 429 as delivered

`send` settles on any status below 500 and calls no `onLost`. The sending component's model took rule 2: the peer
received the message and its protocol state moved. Between two VIZ components the receiver can refuse with
`capacity` (its `max` is not in the shared contract) or `protocol` (a copy or a reordered message): the sender's
model then has a peer that moved and a component that waits for an answer that will not come, which is a loss its
model has only if the port declares `loss`. (In durable mode a VIZ receiver answers a VIZ sender 200 with the outcome
of each message, and the sender's host is told of those rejected or refused: durable-l0.md, L0-F16.) (Windows cannot
cause it between VIZ components: a component cannot send a field with a window, `type.window_on_sent_field`, nor an
instant.)

### RP-F7. A rejection on a broker port is neither acknowledged nor redelivered in the model

On a `Deliver` port the model keeps `rd` (the message the broker may redeliver) only at rule 5 (`Semantics.deliver`).
A `Job` rejected by R1 to R3 sets no `rd`; its conversation, opened by the rejected message, is dropped by `tidy`. So
the model's broker never redelivers it and `dead_letter N`, which counts `Nack`s, never fires. A real broker that gets
a non-2xx for a pushed message, or no `Ack`, redelivers it: a message that is late stays late, and it comes back
without end. The component's safety is unaffected (each redelivery is another rejection, no action), but the loop is
invisible to the checker and to the report.

### RP-F8. The model explores a value outside its window for dates, as one branch for instants, never for timelines

R2 to R4 treat the same idea three ways. For L0 this is consistent (a rejection is no action, T4), but it means that a
warning or a report computed from the search alone would see date rejections, instants as one merged branch, and no
timeline rejection at all. Section 5.3 takes the flag from the program's declarations for that reason.

## 4. The policies

### 4.1 `reject`: refuse and read the next (the owner's "continue")

- **Model:** today's rules, unchanged. The head leaves its queue; `capacity` keeps its `p~Refused` event.
- **Runtime:** today's outcomes, `rejected` (409) and `refused` (429), with the fixes of RP-F2 and RP-F3: the body
  carries `reason` and the new `cause` (section 5.4).
- **Checker, liveness, order, dedup, timers:** unchanged. A `respond` is never armed by a refused message.
- **Durable runtime:** a commit, as today (the id is recorded, so a copy on a `requires` port is discarded).

### 4.2 `wait`: hold the head until it can be taken

The message is not taken now and is not consumed: it stays at the head of its queue, and nothing behind it in that
queue is delivered until it is taken (unless the queue is out of order: `order none` or a `reorder` budget, as for
any message).

**When waiting is meaningful.** Only when something the component does not control can make the message takeable,
and does so in every run:

| Cause | Can it be lifted? | `wait` |
|---|---|---|
| `protocol` | only by the component's own sends on that port, from a timer or another port's handler; a copy or a reordered message never is | not allowed: a copy at the head would block the queue for ever |
| `late` (instant, date) | never: time only moves forward | not allowed |
| `late` (timeline with `back`) | only if the counter moves back, which nothing promises | not allowed |
| `early` (instant, date) | always: the message enters its window at a known instant (for one field, `t - B` for an instant, the first instant of unit `d - hi` for a date; for several, the start of their common window, below), unless that is after the last unit of the date range | allowed; `Retry-After` is known |
| `early` (timeline) | only if the counter moves forward, which nothing promises | allowed, with `warning.refusal_wait_unbounded` |
| `capacity` | when one of the `max` open conversations closes | allowed: it is L0-F3's fix (a), extended from the over-bound case to every opening beyond `max` |

**A message with several window fields.** It can be taken only when every field is inside its window at once, so the
cause is decided for the message, not per field. A field with an instant or a date is inside its window over an
interval of the clock (an instant `t` in `time[A..B]` from `t - B` to `t - A`; a date `d` in `D[lo..hi]` over the
units `d - hi` to `d - lo`), and the message over the intersection of these intervals, its common window. The message
is `early`, and deferred under `early wait`, only when every field outside its window can still enter it at a common
time: no field is below its window, and the common window of the fields above their windows and of those inside them
now is not empty and starts after now. Otherwise the message is `late` and takes the policy of `late` (`reject` by
default). For example, with two fields `D[0..0]`, one dated tomorrow and one today, the first is above its window, but
the second leaves its window when the unit advances: the common window is empty, no time makes the message takeable,
and `wait` would hold the head for ever, so the message is `late`. Timeline fields follow the same rule per timeline,
on its counter (the counters move independently of time and of each other, and nothing promises that they move:
hence the warning); a message that one of its clocks makes `late` is `late`. With one field the rule is the table's.

**Model.**
- *Instants:* no change. Under `wait` the runtime never rejects a message that is `early`; it defers it, and the later
  delivery, when every instant is inside its window, is the model's `deliver` with `times` inside the window after
  the `advance`s between. "Delivery takes any time" (spec, "Time") already gives every such run. The `late: true`
  branch stays: a value below its window is still possible, and the model does not say which side (RP-F2). So the
  search, the states and the verdicts are the ones of today.
- *Timelines:* no change, for the same reason: the model never sends a value outside its window (R4).
- *Dates:* one change in `Semantics.delivers` and `Semantics.deliver`: under `early wait`, a head whose dates make it
  `early` by the rule above (every date outside its window is above it, and their common window with the dates inside
  theirs starts after today) is not deliverable (no rejected branch); the boundary steps of the date's clock make it
  deliverable. A head whose dates make it `late` (one below its window, or no common window) keeps the rejected
  branch, under the policy of `late`. The values are concrete in the state, so this is exact. A message that also has
  an instant keeps the `late: true` branch at every point, also while its dates hold it, under the policy of `late`
  (with `park`, its `p~Parked` at that point; the policy of `early` is `wait` here, which adds no outcome to the
  branch, 4.3): the model does not hold the instant's value (R2), and the branch covers every point at which the
  runtime finds the common window of all the fields, the instant's included, empty or past, which the rule above
  makes `late` at once. For example, a date valid tomorrow and an instant whose window ends
  today: the runtime parks the message today under `late park`, and the model has `p~Parked` today. Otherwise the
  held message is delivered once its dates are inside their windows, with `times` inside the window. The model and
  the runtime classify a message by one check, `Semantics.outOfWindow` with the side and the message's rule above
  (shared code; the runtime on the concrete instant). The model under `wait` has a subset of today's transitions (the
  early rejections go; the `late: true` branch of a held head is today's rejected branch for its dates, with the
  event of `late`'s policy), so a proof stays a proof; a violation that needed an early rejection goes; a `deadlock`
  or an `obligation` may appear where the only enabled action was that rejection (a head waiting for a unit past the
  horizon: the horizon's rule already says that no deadlock is reported because of the stop).
- *Capacity:* the refused branch of `Semantics.deliver` becomes "not enabled": an opening beyond `max` waits in its
  conversation's queue (it is already in the state: `cap` keeps `max + 1` entries), with no `~Refused` event, until
  an open conversation closes.

**Checker.** No new action. The search explores the head waiting while time passes and other queues move, as it
explores any message in flight. The cost: a waiting head keeps its entry and its queue longer, so more states hold
it (section 8).

**Liveness and `respond`.** A waiting message has produced no event, so it arms no `respond`. The obligation check
("no action other than a fault or a client's new message is possible") counts a waiting head as nothing enabled. A new
check is proposed (Q9): **`wait_forever`**, a state where some queue's head waits under `wait`, and no action other
than faults, a peer's new message and `advance` can make it takeable. It inspects the heads the model holds, so it
covers dates and `capacity` only: for dates it cannot happen before the horizon; for `capacity` it is the case "every
open conversation waits for its client, and the next client waits for a slot". Instants and timelines are outside
it: the model, unchanged for them, delivers their values inside the window and never holds one at a head, so no state
of the search shows them waiting. For instants that loses nothing (time always brings an `early` message into its
window); for timelines, whose counter may never move, `warning.refusal_wait_unbounded` alone names the risk.

**Order.** `wait` is head-of-line blocking per queue: one port, or one conversation of a keyed port. Other queues go
on. In the runtime the queue is the sender's, so `wait` needs the sender to send the messages of one queue one at a
time and keep the head until it is settled: L0-F2's fix (the sequential publisher, durable-proof.md 3.5, Q9). Without
it the adapter's concurrent sends let the next message overtake a deferred head, which the model forbids.

**Dedup and copies.** A deferral records nothing: no id in `seen`, no `dedup` record, and its HTTP response is not
kept for the `Idempotency-Key` (as `runtime.reentrant_delivery` is not; RP-F5). So the retry is the message, not a
copy; RP-F4 is avoided by construction.

**Redelivery.** On a broker port, `wait` answers 503 to the push, and the broker delivers again later: what
`redeliver` describes, with no `rd` needed (the message was never taken).

**Timers.** In 0.2 the receiver holds nothing and arms no timer: the sender retries at `Retry-After` (instants and
dates) or with a backoff (capacity, timelines). Holding the message at the receiver, with a timer at the instant it
becomes takeable, puts a queue to the component into the runtime's state and so changes L0's abstraction (its queues
to the component are empty); that is the native queue's "prefetch that withholds" of 0.4 (roadmap-0.3-0.4.md, M1).

**Durable runtime.** A deferral is no commit, like a refused step (durable-proof.md 3.3, line 5); the timeline
readings that the deferral observed still update the breach ledgers, and go in an observation commit (3.7) as they do
today.

**What the sender must do.** A VIZ sender's `send` treats a 503 whose body is `{"outcome": "deferred"}` as "not yet":
it retries the same message at the body's `retry_in` (else `Retry-After`), without counting it against `attempts`,
until the adapter closes; the next message of the queue waits behind it. A foreign sender that gives up turns `wait`
into a loss: that is a named assumption, **EW** (a sender honors a deferral), on the same footing as E1 to E5 of
L0. A plain 503 (any other body, for instance a proxy's) stays a 5xx: retried after `retryDelay`, counted against
`attempts`, then lost (`onLost`).

**The durable sender (decided 2026-12-21; durable-op6.md 11.5; built with item 1's M4c).** The paragraph above was
written for `serveHttp`'s `send`. The durable mode's sender (`serveDurable`'s transport) gets the same rule first, ahead
of RP-M3: a 503 `deferred` from a VIZ receiver keeps the unit in flight, never settled `lost`, outside `attempts`,
handed again at `Retry-After` (or the body's `retry_in`), with the next unit of its queue behind it (the sequential
publisher); Q11's "until the adapter closes" holds as it is. Three things differ from the paragraph above. (1) In
durable mode a deferral is recognized by the receiver being a VIZ receiver (its answer's fencing headers, and, with
`peerAuth` keys, their signature verified: durable-op6.md 11) and its status (`serveDurable` answers 503 only for a
deferral, and for an instance stored under other rules of a named zone, which a durable sender takes the same way:
durable-op6.md 11.5), not by the body alone; a 503 of a receiver outside VIZ stays `unknown` (D-FT-1: it may come after
a take), so its unit stays in flight and is handed again, counted as a copy. (2) A second answer keeps a unit in flight:
a 403 `runtime.peer_unauthenticated` (the receiver could not authenticate the sender's fencing headers), reported to the
host (`onNotice`) and handed again after `retryDelay`, a delay until the two sides' keys agree. (3) A third cause of a
deferral, under every policy like L0-F3's: a new id on a port with retention by age whose `seen`, response index or, on
a `dedup` port, `dedup` records are full of entries not past their expiry, or that arrives after a restart that raised
`E` while an id the earlier run dropped could still pass item 9's expiry check (reason `retention`; durable-proof.md Q10
amended and 3.7), answered 503 with `Retry-After` and `retry_in` up to the earliest stored expiry of the counted entries
(or the end of that window), nothing committed and the id not recorded, so at the receiver that deferred it its retry is
the message, not a copy (at the sender, a later hand-off of the unit is still counted as a copy unless durable-proof.md
4.7's rule exempts it: an earlier attempt answered `unknown` may have reached a receiver outside VIZ that took the unit;
durable-op6.md 11.5). A unit with more ids than the port's capacity, none of them recorded, which could never fit, is
not deferred but refused (422 `runtime.unit_over_capacity`, durable-proof.md 3.7, after the response index is read: a
retry of a recorded unit is answered from its record whatever the capacity), a refusal the sender settles as any, so its
queue goes on. As built (M4b-2), the durable sender takes a 503 of a VIZ receiver as an answer that proves the unit not
taken, tries again within `attempts`, and then settles it `lost` ("a deferral … take nothing; the unit is handed again,
then lost", `http.ts`): a loss the port's model may not budget, which the rule above removes. EW is then met by
construction by VIZ durable senders, and stays named for the others.

**What `wait` does not promise: hitting the window.** The runtime does not hold the message (Timers, above), so a
deferred `early` message is taken only if the sender's retry arrives while it is inside its common window. The
retry's time is the sender's and the network's, not the runtime's: with `time[2ms..4ms]` the window is 2 ms wide,
and a retry that comes later finds the message `late`, which takes the policy of `late` (409 under `reject`,
`~Parked` under `park`): the message is not handled. This is a condition, not a refinement gap: the model has the
same run (for an instant the `late: true` branch of `deliver`, enabled for every message with an instant, R2, also
while its dates hold it, so a date and an instant with no common window are parked at the runtime's point; for a
date, delivery is not urgent, so a head inside its window may wait past a boundary and be rejected as `late`; for a
timeline the rejection is no action, T4, and `park` is excluded, 4.3), so every verdict covers it, and a property on
`~Parked` counts it. What `wait` guarantees is that no message is refused because it came early; that it is then
handled needs EW with timing: the retry arrives inside the window. To keep the sender from missing it by rounding,
the 503 body carries `"retry_in"` (ms, when known) and a VIZ sender retries at it; `Retry-After` carries it in whole
seconds, rounded down, as HTTP requires (a retry that comes early is deferred again). A window narrower than a round
trip can still be missed; holding the message at the receiver, which would remove the condition, is 0.4 (Timers).

**L0-F3's deferral, under every policy.** L0-F3's fix (a) (durable-l0.md, T4') already defers one case, whatever the
policy of `capacity`: an opening on a keyed port that the component provides, while the port has `max + 1 + 64`
conversation entries (open conversations, and closed ones a message of which the component sent is still in flight).
Below that an opening beyond `max` is taken and refused as before (under `reject`, 429 and `p~Refused`), and one that
`max` admits is received, whatever closed conversations there are. (The fix first deferred from `max + 1` entries on,
`Semantics.cap`, at both ends, which is the number that Q8 names. Two services could then wait for each other for
ever, L0-F13, so rule 4 of durable-l0.md 6.7 took the bound to 64 more, and to the `provides` end alone.) The
runtime's outcome is `deferred`, with no event, and nothing is recorded (no id in `seen`, no `dedup` record). Over
HTTP the answer is 503 with `Retry-After: 1` (seconds; when a slot frees is not known) and the body `{"outcome":
"deferred", "events": [], "sent": [], "error": "…"}`, to which RP-M1 adds `"cause": "capacity"`. It is not kept under
the `Idempotency-Key`: the adapter keeps only the responses of steps the runtime took (durable-l0.md, "Incoming"), so
a retry with the same key is delivered again. Under `capacity wait` every opening beyond `max` gets this answer;
under `park` the case of `max + 1 + 64` entries is still deferred, not parked. A VIZ sender, until RP-M3, treats this
503 as any 5xx (retried after `retryDelay`, ignoring `Retry-After`, within `attempts`, then lost), so a deferral that
outlasts the attempts is a loss; from RP-M3 it is a `deferred` 503 and is retried as above.

### 4.3 `park`: set aside, flag, read the next

- **Model:** rule 4 (or the refused branch for `capacity`) plus an event, `p~Parked(fields)` (with a key on a keyed
  port), like `p~DeadLetter`: properties see it, handlers do not. `property no_parked: never cli~Parked` or
  `at_most 3 cli~Parked` bound it. The protocol states do not move (as rule 4). On a `dedup` port the transition also
  adds the message's record with no replies (`{p, k, id, r: []}` to `dd`, as `handle` adds a handled message's), so
  the model records a parked id as the runtime does and a later copy is replayed, not delivered (Dedup and copies
  below); rule 4 without `park` adds none (row R1). For an instant the model does not
  know on which side of its window the value falls (R2, RP-F2), so its one out-of-window branch (`late: true`) offers
  the outcome of each policy that can apply: the policy of `late` always, and the policy of `early` unless the
  message's dates make it `late` (a date below its window, or the common window of its dates empty or past, 4.2).
  `reject` is rule 4, `park` is rule 4 with `p~Parked`, and `wait` adds no outcome (a deferral is no step, lemma W;
  the later take is a `deliver`). With `early park` and `late reject` (or the reverse) the branch has two successors,
  which differ only in `p~Parked`; with one policy for both sides, or with `early wait`, it has one, as before. The
  runtime classifies the concrete instant by the shared check (`Semantics.outOfWindow`), and its outcome is one of
  these successors whichever side it finds. The model offers both because it does not choose the instant: a property
  such as `never cli~Parked` is proved only if no out-of-window instant can be parked, and each successor is a run
  of the runtime for some instant (above the window for `early`'s outcome, below it for `late`'s), so a
  counterexample stays concrete. Not for timeline windows: the model
  never sends a timeline value outside its window (R4, RP-F8), so it could not show the `~Parked` that the runtime
  would emit, and a property such as `never cli~Parked` would be proved while the runtime breaks it. `park` for
  `early` or `late` on a port where a message the component receives has a timeline field with a window is therefore
  a type error (`type.refusal_park_timeline`, 5.2); `reject` and `wait` stay, since they emit no event.
- **Runtime:** outcome `parked`; the host gets the message through `onParked(entity, port, message, cause)`; HTTP
  answers 202 (`{"outcome": "parked", "cause"}`), which a sender settles and a push broker takes as acknowledged.
- **Dedup and copies:** a parked message is recorded like a handled one, with no replies, in the model (Model above)
  and in the runtime, so what a copy gets depends on what the port records (rows R1 to R3). On a `dedup` port a copy
  is answered `parked` again (outcome `replayed`, nothing sent, no event) and is not handled: on both sides `deliver`
  finds the record before any check, as for a handled message. This holds while the record is kept, which is the
  retention of a handled message's record: the model keeps it while a copy of its message can still arrive (`tidy`:
  its id is in its conversation's `ci`, `last` or `rd`), and the runtime keeps, while the conversation lives, as many as a copy can need, and, of the
  others, the last `DEDUP_KEEP` (64) per port (durable-l0.md, lemmas D and D2). A copy that comes after its record is gone is
  not run while its id is still in `seen`, and is reported as a breach (durable-proof.md, decision Q10; in process since L0-F29 of durable-l0.md); once the id is gone too, it is
  a new message on both sides (durable-l0.md 6.5: an `env_send`, then `deliver`): it is checked again and may be
  handled. That no copy comes so late is the retention assumption durable-proof.md names for handled messages (OP-4; the
  horizon is counted in commits, roadmap-1.0.md F11); `park` adds no retention of its own. On a `requires` port the
  id stays in `seen`, as for `reject`, and a copy is `discarded` (200, RP-F4). On a `provides` port without `dedup`
  no id is kept: a copy is checked again, as in the model, and is parked again (a second `p~Parked`, which `never`
  and `at_most` count) or, if its refusal has lifted (an `early` value now inside its window, a free conversation),
  handled. Over HTTP a retry with the same `Idempotency-Key` gets the kept 202 while that response is kept, as for
  any step the runtime took.
- **Redelivery:** on a broker port, `park` is the policy that ends RP-F7's loop: the broker is answered 2xx (HTTP
  push) and the model's conversation ends with `~Parked`. With a broker whose acknowledgement is the protocol's `Ack`,
  `park` needs the native broker's `Reject` (dead-letter at once, roadmap 0.4); until then it is allowed only on an
  HTTP push port.
- **Durable runtime:** a commit that holds the parked message in a dead-letter record of the store, kept until the
  host takes it, and the response in the response index (durable-proof.md 3.2), so a copy after a restart is answered
  as before it (on a `dedup` port, `parked`). This needs item 1's store; without it `park` keeps the message in memory
  and hands it to `onParked` at once.
- **Liveness:** as `reject`.

### 4.4 Alternatives considered

- **A handler for refusals** (`on cli?Offer refused(late) { send cli!TooLate }`): the most explicit, but a handler
  that runs on a message the protocol did not take needs its own protocol rules for what it may send. The same effect
  is available today without new semantics: drop the window, take the value, compare it in the handler, and answer
  with a protocol message (the `Publish`/`Rejected` pattern). The guide should say so.
- **`wait` with a bound** (`early wait 10min`, then `reject`): useful against a far-future instant that blocks a FIFO
  queue for days, but the bound needs a clock per waiting head in the zone, a new cost. Left for after 0.2 (Q12).
- **`wait` for `protocol`**: rejected (a copy at the head blocks for ever); under `order none` the model already
  takes another message first.

## 5. Making the choice explicit

### 5.1 Syntax

A service block, written like `faults` (contextual words, `on p, q` optional):

```
service Market {
  provides cli: Offers max 4 dedup
  requires feed: Prices
  refusals {
    early wait on cli          // a value above its window waits until it is inside
    late park on cli           // a value below its window is set aside: cli~Parked
    capacity wait on cli       // an opening beyond max waits for a conversation to close
    protocol reject            // every port: refuse, read the next (today's behavior)
  }
  property few_parked: at_most 3 cli~Parked
}
```

- **Causes:** `protocol`, `late`, `early`, `capacity`. **Policies:** `reject`, `wait`, `park`.
- Without `on`, a line covers every port where the cause can happen. Each port has at most one policy per cause.
- No block: every cause is `reject`, which is today's behavior, except the opening that L0-F3's fix defers while a
  port that the component provides has `max + 1 + 64` entries (503, section 4.2), whatever the policy.

### 5.2 Type rules and codes

New codes, in the style of docs/codes.md (only added, never renamed):

| code | meaning | values |
|---|---|---|
| `syntax.expected_refusal_cause` | The parser expected 'protocol', 'late', 'early' or 'capacity'. | `found` |
| `syntax.expected_refusal_policy` | The parser expected 'reject', 'wait' or 'park'. | `found` |
| `type.refusal_not_waitable` | 'wait' for a cause that time and load never lift ('protocol', 'late'). | `cause` |
| `type.refusal_cause_impossible` | A policy for a cause the port cannot have: 'capacity' without 'max', 'early' or 'late' on a port with no window or instant in a message the component receives. | `port`, `cause` |
| `type.refusal_twice` | Two policies for one cause on one port. | `port`, `cause` |
| `type.refusal_park_broker` | 'park' on a broker port whose acknowledgement is the protocol's 'Ack' (until 0.4's 'Reject'). | `port` |
| `type.refusal_park_timeline` | 'park' for 'early' or 'late' on a port where a message the component receives has a timeline field with a window: the model never sends such a value outside its window, so it cannot show the event. | `port`, `cause` |
| `warning.refusal_undeclared` | A port can refuse a message for 'late', 'early' or 'capacity', and the service declares no policy for it: 'reject' applies. | `port`, `cause` |
| `warning.refusal_wait_unbounded` | 'wait' on a cause nothing promises to lift: 'early' on a timeline window. | `port`, `cause` |
| `warning.refusal_broker_reject` | 'reject' (declared or by default) for a cause that never lifts, on a port with 'redeliver': a real broker delivers it again without end (RP-F7). | `port`, `cause` |

### 5.3 What is flagged, and why from the declarations

The warning comes from the program, not from the search (RP-F8): a port has `early` and `late` when a message the
component receives on it has an instant, or a date or timeline field with a window; it has `capacity` when it has
`max`. `protocol` is not warned: on a VIZ peer it comes only from copies and reordering, and its policy is `reject`
unless declared otherwise. In 0.2 an undeclared cause is a warning (a verdict is unchanged); after a release with the
warning, it may become an error (Q3).

### 5.4 What the reports say

- **`viz check`:** every result except an error gains `refusals`, one entry per port and cause the program can have:
  `{"port": "cli", "cause": "early", "policy": "wait", "declared": true, "reached": true}`. A cause is `reached` when
  the search reaches a state in which a message at the head of a queue of that port is refused or held for that
  cause, whatever the policy (`reject`, `park`, or `wait`, where the head is held and not refused): `true` or `false`
  for `protocol`, dates and `capacity`; for instants, `late` and `early` are one branch (`late: true`) and both report
  it, under every policy (the model holds no instant); for timelines it is `"not_explored"` (R4). It is the same on
  every run.
- **Violations:** the kind `wait_forever` (Q9), with the waiting queue in `detail`; dates and `capacity` only (4.2).
- **Traces:** `p~Parked` is an event of the step; a deferral is no step. `act` is unchanged (a date that waits is a
  `deliver` not yet enabled).
- **Runtime:** `Delivery.outcome` gains `deferred` and `parked`; `Delivery.cause` (the four causes) and, for
  `deferred`, `retry_at` (ms of the runtime's clock) when it is known. `reason` keeps its values and gains `early`
  for an instant above its window (Q5). `onRefusal(entity, port, cause, policy, delivery)` is called for every
  refusal, and `Runtime.refusals()` returns counters per port, cause and policy.
- **HTTP:** 409 bodies carry `reason` and `cause` (RP-F3); `deferred` is 503 with `Retry-After` (and `retry_in`, ms,
  in the body when known) and is not kept for the `Idempotency-Key`; `parked` is 202; `capacity` under `reject` stays
  429, except L0-F3's deferral of an opening while the port has `max + 1 + 64` entries, a 503 `deferred` under every
  policy (4.2).

## 6. Keeping it proved

- **Lemma W (a deferral is a delay).** A delivery that the runtime defers changes nothing: no state, no id in `seen`,
  no `dedup` record, no cached response, no event. So it is no action of the model's run `ρ`, as a rejection outside
  the date ranges is (T3) and a refused step is (T9). The later take is, by L0's late send, the message's `env_send`
  and `deliver` at that moment, which are enabled: for instants because the value is then inside its window, for
  timelines because the value is then inside its window, which needs its counter to have moved forward, for dates
  because the new enabling condition is the runtime's own check (`Semantics.outOfWindow` with the side and the
  message's rule of 4.2, shared code), for `capacity` because an entry is free. A retry that comes after the window
  is a `late` delivery, also a run of the model (4.2, "What `wait` does not promise"), and so is a message that the
  runtime finds `late` while its dates would hold it (an instant that leaves no common window): the `late: true`
  branch at that moment, with the outcome of `late`'s policy (4.2, Model; 4.3). EW (section 4.2) is the assumption
  that the sender honors a deferral; without it the message is lost, which the model has only with a `loss` budget.
  The take also needs the message inside its window. For an early timeline that happens only when its counter moves
  forward, which nothing promises (4.2, `warning.refusal_wait_unbounded`).
- **Lemma K (park).** A parked delivery is rule 4 (or the refused branch) with the event `p~Parked` and, on a `dedup`
  port, the message's record with no replies; the runtime commits the same state, record and event. It is the case
  of section 6.5 of durable-l0.md for rule 4, with one event and the record of a handled message. Lemma D of
  durable-l0.md holds with "whose handler ran" read as "handled or parked": the record is kept by the same rule on
  both sides, so a later copy finds it on both, is replayed (no action of `ρ`, 6.5), and is never handled while it is
  kept; a copy that comes after the record is gone is a new message on both sides (4.3, Dedup and copies). For
  an instant, whose side the model does not know, the `late: true` branch offers the outcome of each policy that can
  apply (4.3: `late`'s always, `early`'s unless the dates make the message `late`), so a parked or rejected instant
  of the runtime is one of the model's successors whichever side `Semantics.outOfWindow` finds; when the two
  policies differ, the model has both, and every verdict covers either.
- **The model's changes are local:** the enabling condition of `deliver` for a date above its window and for an
  opening beyond `max` under `wait` (a held head with an instant keeps its `late: true` branch), the event under
  `park` and, on a `dedup` port, its record with no replies (kept and dropped by `tidy`'s rule, unchanged), and, for
  an instant, the outcomes of the `late: true` branch, one per policy that can apply (4.3). The reference explorer
  is the step function, so the differential tests (`test/differential/run-keyed.ts`, `run-timed.ts`) check the
  checker against it with the policies drawn at random.
- **The bounded check G7** (`test/durable-l0.ts`) plays the runs of programs with each policy on the model and the
  runtime side by side; a deferral is checked to leave `α` as it was.
- **0.3's symbolic backend** encodes the new enabling condition and the event like every other rule (its obligation
  that every encoding is proven covers them).

## 7. Decisions

The owner accepted each recommendation of the table on 2026-12-16.

| Q | Question | Recommendation | Alternatives |
|---|---|---|---|
| Q1 | The policy words | `reject`, `wait`, `park` | `continue`, `wait`, `dead_letter` (the owner's words; `dead_letter` clashes with the broker freedom); `skip`, `hold`, `park` |
| Q2 | Where the choice is written | a service block `refusals { cause policy on p }`, like `faults` | a port modifier (`provides cli: C max 2 early wait`); a contract clause (binds both sides, but the policy is the receiver's); per message or per field |
| Q3 | Default and strength of the flag | default `reject`; `warning.refusal_undeclared` in 0.2; an error from the next minor release | an error now (breaks every program with a window or `max`); no flag |
| Q4 | Which causes may wait | `early` and `capacity` (timelines with a warning) | also `protocol` (blocks on copies); `capacity` only |
| Q5 | Reporting the side of a window | add `reason: "early"` and a `cause` field; `late` keeps meaning "below" from 0.2 on | keep `late` for both sides and add `side`; no change |
| Q6 | Events for refusals | `p~Parked` only, so programs without `park` keep their traces byte for byte | `p~Rejected(cause)` for every refusal, so any property can bound any refusal (changes every counterexample that has a rejection); no event |
| Q7 | HTTP statuses | 409 with `reason`/`cause`; 503 with `Retry-After` for `deferred`, not cached; 202 for `parked`; 429 unchanged | 425 Too Early for `early`; 200 for `parked` |
| Q8 | `capacity` default | `reject` (`~Refused`, 429) as today; L0-F3's fix (a) is applied whatever the policy, since L0 needs it (so an opening while the port has `max + 1` entries is a 503 deferral even under `reject`) | `wait` as the default for `capacity` (removes `~Refused` from runs) |
| Q9 | A check for a head that waits for ever | the violation kind `wait_forever`, only for programs that declare `wait` | a warning in the result; no check |
| Q10 | Broker ports | `warning.refusal_broker_reject` for `reject` on causes that never lift with `redeliver`; `park` allowed on HTTP push ports, and with `Ack`-protocol brokers after 0.4's `Reject` | count a rejection as a `Nack` toward `dead_letter N` (a model change in F9) |
| Q11 | How long a VIZ sender honors a deferral | until the adapter closes, at `Retry-After` or with backoff, outside `attempts` | a bound (`deferLimit`), after which the message is lost and needs a `loss` budget |
| Q12 | A bound on waiting | not in 0.2; revisit with measurements | `early wait 10min` then `reject` (a clock per waiting head) |
| Q13 | The version | flag and report fixes in 0.2 now; `wait` in 0.2 after item 1 M2; `park` durable in 0.2 with item 1's store; receiver-side hold in 0.4 | all of it in 0.4 with the native queue |

**Owner decisions.** Each question is decided as its recommendation: Q1 the words `reject`, `wait`, `park`; Q2 a
service block `refusals { … }`; Q3 default `reject` with `warning.refusal_undeclared` in 0.2, an error from the next
minor release; Q4 `wait` only for `early` and `capacity`; Q5 `reason: "early"` and a `cause` field; Q6 the event
`p~Parked` only; Q7 409 with `reason`/`cause`, 503 with `Retry-After` (not cached), 202 for `parked`, 429 unchanged;
Q8 `capacity` defaults to `reject`, with L0-F3's fix applied whatever the policy; Q9 the violation kind
`wait_forever` for programs that declare `wait`; Q10 `warning.refusal_broker_reject`, `park` on HTTP push ports and on
`Ack`-protocol brokers after 0.4's `Reject`; Q11 a VIZ sender honors a deferral until the adapter closes; Q12 no bound
on waiting in 0.2; Q13 the placement of section 10.

**Decided under the owner's standing approval (2026-12-21)** (with item 1's follow-ups of M4b-2, durable-op6.md
11.5): a 503 `deferred` and a 403 `runtime.peer_unauthenticated` from a VIZ receiver keep the durable sender's unit in
flight, never settled `lost`; the publisher waits for `Retry-After` on a deferral and reports a 403. This is Q11 applied
to the durable sender ahead of RP-M3, with the differences 4.2 lists ("The durable sender"); no decision of the table
changes.

**Refinements after review** (clarifications and narrowings; no decision changes). (1) With several window fields the
cause is the message's: it is `early` only if every field outside its window can still enter it at a time common to
all fields, and `late` otherwise, taking the policy of `late` (4.2; the date enabling condition and lemma W follow
it). (2) `wait_forever` (Q9) covers dates and `capacity` only: the model never holds an instant or a timeline value
at a head, so the check cannot see them; timelines are covered by `warning.refusal_wait_unbounded` alone. (3) A cause
is `reached` when the search reaches a head refused or held for it, whatever the policy (5.4). (4) "429 unchanged"
(Q7) and "as today" (Q8, and the default of 5.1) hold except for L0-F3's deferral, which Q8 already applies under
every policy: an opening while the port has `max + 1 + 64` entries is answered 503 `deferred` with `Retry-After: 1`,
records nothing and is not kept under the `Idempotency-Key`; a VIZ sender retries it as any 5xx until RP-M3, and as a
deferral after (4.2). (5) `park` is not allowed for `early` or `late` on a port whose messages have a timeline window
(`type.refusal_park_timeline`, 4.3): the model never sends such a value outside its window, so it could not show the
`~Parked` the runtime would emit. (6) `wait` promises that no message is refused for coming early, not that it is
handled: the runtime holds nothing, and a retry that arrives after the window finds the message `late`, under the
policy of `late`. The model has that run, so verdicts cover it; that the message is handled is EW with timing (the
retry arrives inside the window), helped by `retry_in` (ms) in the 503 body (4.2). (7) A copy of a parked message is
answered `parked` (`replayed`) only on a `dedup` port; on a `requires` port it is `discarded`; on a `provides` port
without `dedup` it is checked again, parked again or handled once its refusal has lifted, as in the model (4.3).
(8) A message with dates and an instant is classified by the common window of all its fields, the instant's included,
by one check shared by the model and the runtime: when that window is empty or past it is `late` at once, and the
model keeps the `late: true` branch while its dates hold it, so under `late park` its `p~Parked` comes at the
runtime's point, not later (4.2, lemma W). (9) Lemma W names its premises apart: EW is only that the sender honors a
deferral; the take also needs the message inside its window, which for an early timeline needs its counter to move
forward, which nothing promises (`warning.refusal_wait_unbounded`). (10) The model's one out-of-window branch for an
instant (`late: true`) does not know the side, so it offers the outcome of each policy that can apply: the policy of
`late` always, and the policy of `early` unless the message's dates make it `late`; `wait` adds no outcome. Under
`early park` and `late reject` the model so has both the `p~Parked` successor and the rejected one, and the runtime's
outcome, decided by the shared `Semantics.outOfWindow` on the concrete instant, is always one of them (4.3, lemma K).
No type rule restricts the combination: the superset is sound, and each successor is a run for some instant.
(11) On a `dedup` port the model's park transition adds the message's record with no replies, as the runtime does, so
a later copy with that id is replayed (`parked`, nothing sent, no event) and never reaches the handler, in the model
as in the runtime; lemma K covers the record, and rule 4 without `park` still adds none (4.3, section 6). (12) That
promise is bounded by the retention of a handled message's record: the model keeps it while a copy can still arrive,
the runtime keeps those that a copy can need while the conversation lives, and the last `DEDUP_KEEP` (64) others per port (durable-l0.md, lemmas D and D2); a copy that comes
after its record is gone is a breach and is not handled (Q10), until its id is gone too, when it is a new message on both sides. That no copy comes so late is the
assumption already named for handled messages (durable-proof.md OP-4, horizon in commits per roadmap-1.0.md F11);
`park` adds no retention mechanism (4.3).

## 8. Milestones and gates

| Milestone | Content | Gate |
|---|---|---|
| RP-M0 | this document; the decisions Q1 to Q13 | owner approval |
| RP-M1, reports (no semantics) | RP-F3 (`reason` and `cause` in the 409 body), RP-F2 (`early`), L0-F6 (`events: []` for every rejection), `refusals` in `viz check`'s result, `warning.refusal_undeclared` and `warning.refusal_broker_reject` | every verdict and state count of the corpus unchanged; the new keys only; codes in docs/codes.md; a test per finding |
| RP-M2, syntax and `park` | `refusals { }`, the type rules and codes of 5.2, `reject` and `park` (`~Parked`, `parked`, 202, `onParked`, the dedup record) | parser and type tests per code; differential tests with `park` drawn at random at 0 differences; conformance cases with `park`, in process and over HTTP; G7 extended at 0 differences |
| RP-M3, `wait` | the enabling conditions for dates and `capacity`; `deferred`, 503, `Retry-After`, no record, no cache; the sender's handling of 503 `deferred`; `wait_forever`. Depends on item 1 M2's fixes of L0-F1, L0-F2 (sequential publisher) and L0-F3 | lemma W written as a case of durable-l0.md; G7 with `wait` at 0 differences; conformance with an early instant, an early date and a full `max` over HTTP, the message taken once inside its window and in queue order; run-timed and run-keyed with `wait` |
| RP-M4, durable `park` | the dead-letter record and the parked response in item 1's store; restart answers a copy `parked` | item 1's crash-point gate with parked messages |
| 0.4 | receiver-side hold (the native queue's withholding prefetch), `Reject` for brokers with `Ack`, `~Expired` | the native queue's N5 refinement covers the policies |

## 9. Risks

- **Head-of-line blocking in production.** One far-future instant or date under `wait` blocks its queue until it is
  in window; with `key` the blast radius is one conversation, without it the whole port. The `refusals` report and
  Q12's bound are the answers.
- **States.** Under `wait` a date or an opening stays in the state longer; programs that declare it pay for it. The
  programs that do not declare it keep their state counts exactly (RP-M1's gate).
- **New verdicts.** `wait` can make a program that was proved report `deadlock`, `obligation` or `wait_forever`: the
  intended effect, but it surprises; the guide should show one.
- **Foreign senders** that ignore 503 or `Retry-After` turn `wait` into a loss or a retry storm (EW is assumed, not
  monitored, at the receiver).
- **API changes** in 0.x: `reason: "late"` no longer covers "above"; HTTP bodies gain keys; an opening while the port
  has `max + 1 + 64` entries is a 503 instead of a 429 under the default (L0-F3). Within the 0.x rule that minor versions
  may break, and listed in the changelog.
- **Warning noise** on every program with a window or `max` until it declares its policies.

## 10. Placement and dependencies

- **0.2:** RP-M1 to RP-M3, and RP-M4 if item 1's store lands in 0.2. RP-M3 depends on item 1 M2: L0-F2's sequential
  publisher (order behind a deferred head), L0-F3's fix (a deferral of openings, which `capacity wait` generalizes)
  and L0-F1's fix (otherwise `queue_full` still shows up as an accidental wait, R10). The flag (RP-M1) depends on
  nothing and can go first.
- **0.3:** no new work beyond encoding the enabling conditions and the event in the symbolic backend.
- **0.4:** the receiver-side hold, `Reject` for brokers whose acknowledgement is a protocol message, and the native
  queue's refinement proof (N5) with the policies in it.

## 11. For the reviewer

1. Check the table of section 2.1 against `Semantics.delivers`, `Semantics.deliver` and `tidy`, and against
   `Runtime.receiveIn`, `Runtime.apply` and `serveHttp`'s server and `send`.
2. Run the reproductions of RP-F2 to RP-F5 (the cases `time` and `timeline`, as described in section 3).
3. Check the claim of 4.2 that `wait` leaves the model unchanged for instants and timelines: the runtime's deferral
   followed by a take inside the window is a delayed `deliver`, and the `late: true` branch still stands for the
   values below the window.
4. Check the claim that, for dates and `capacity`, the model under `wait` has a subset of today's transitions, and
   which checks on a state (deadlock, obligation) can change.
5. Check lemma W against L0's T3, T4 and T9: a deferral must record nothing, including the `Idempotency-Key` cache.
