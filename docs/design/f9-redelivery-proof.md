# F9': the ledger of a broker

The proof note of the semantics of every broker port (docs/spec.md, "Brokers"; docs/design/item3-proof.md: decision Q8 (b), items OI-1
and OI-8). F9 is the semantics of 0.1. **Status: the rules of the checker and of `viz run`, approved by the owner on 2026-12-25, and the corrections after it on 2026-12-26,** with the
results that they change (section 5). **The runtime does not follow them yet** (section 9), and 0.2 is not released without it.

What was wrong in F9, and in the first form of F9', is one thing: what the broker knows was computed from what the component did.
The broker then knew of an `Ack` that was lost, counted what never reached it, or took the answer to one message as the answer to
the next. So the broker has a **ledger**, which it alone writes, from what it sends and what it takes:
- it keeps a message until it takes its `Ack`, or gives it up;
- it counts its own sends of the message, whatever becomes of them;
- an answer to a message that it is done with changes nothing.

## 1. The rules

`Deliver` stands for the contract of the port, `N` for the number of `dead_letter N`. In a conversation (one for each key) the
state has `rd`, the message that the broker keeps; `nk`, how many times it sent it; and on a message in flight the mark `g`: it
belongs to a message that the broker is done with, it is *stale*. `gu` is the same mark on the conversation that the component is
in. An `Ack` in flight may have the mark `l` (*late*, rule 9), never beside `g`. The message that the broker keeps may have the mark `l` (its late `Ack` may still come, rule 10), with `g` beside it once that `Ack` is refused (rule 11).

**The broker sends.**
1. *A new message* under a key only when it keeps none of that key, and `nk` is 1. It is a send of its protocol.
2. *A redelivery* of the message that it keeps, any number of times without `dead_letter`, else while `nk < N`; `nk` is one more.
   The broker does it when nothing of the conversation is on its way. For one `dup` of the port's budget it also does it past what
   is on its way: a broker whose time ran out while the job, or the answer, was still travelling.
3. *Only where the component has a place* (A1). A conversation takes a place of `max` while the component is in it, or while a
   message to it is on its way. The component is out of it when its protocol is at an end or back at the start, so the place is
   free when the component *sends* its `Nack`, and not when the broker takes it. Another delivery of a message uses the place of
   the one before. So a port with a broker has no `~Refused`, and a message with no place stays in the queue.

**The broker takes an answer.**
4. An `Ack`: it is done with the message (`rd` and `nk` go), and everything of the conversation that is still on its way is stale.
5. A `Nack` when `nk < N`: the message waits, and rule 2 sends it again.
6. A `Nack` when `nk = N`: the message is *due*. The take has no event. What else is on its way is stale, and rule 7 follows, now or at any later time.
7. *The dead letter.* With `nk = N` the broker gives the message up: after the last `Nack` (rule 6), at any time and with no place
   needed; or, with no answer to the `N`-th delivery, when it would have sent it again (rule 2: nothing on its way, or a `dup`).
   It is the action `redeliver`, with the event `p~DeadLetter(fields)` and the message's fields. The key is then free,
   also while the component still works on the message: the broker cannot know that it does. The component is not told: if it is in the
   conversation it stays there (`gu`), and its later answers are stale. A new message of the key that comes meanwhile is rejected, as any
   message outside the protocol; it is a send of the broker, so it comes again, or is given up without having been received.
8. A stale answer is taken with no effect at all. A stale job reaches the component as any copy does, and its answer is stale.

**The time of a delivery.**
9. An `Ack` is *late* when the component sends it, for a message that the broker still keeps, in a later step than the one that takes a delivery of it: a timer's step, the step of another port's message, or of another key's. The time of the delivery may end before the broker takes a late `Ack`, and that costs no fault. The `Ack` then leaves the queue
   (it is the first there, or the port has `order none`), and the message that the broker keeps has a mark: *its late `Ack` may still come*. Nothing holds the broker back any more: rule 2 sends the message again, or rule 7 gives it up.
10. *The late `Ack` comes after all*, at any time while the message is kept and marked, and the component is in its conversation or a delivery of it is on its way. It is taken as any `Ack` (rule 4): the broker is done with the message, what is on its way is stale, and the key is free while the component may still work on it.
11. *In order.* On a port in order, whatever the broker takes from the queue was sent after the marked `Ack`. So that `Ack` does not come any more: the broker had refused it. The mark goes with a `Nack`. After another answer, or a copy, it says "refused" until the component handles the next delivery. A `reorder` of the port's budget keeps the mark, as for any message that
    another one passes. With `order none` the mark stays. It goes with the message, and with its last `Nack` (rule 6).

An `Ack` of the step that takes the delivery is not late, and neither is one that a `dedup` record says again: for those it is an assumption that they come in time (A11). A `Nack` needs no rule of its own where the adapter names the delivery in each answer, which is a part of A11: the message comes again, or is given up,
and a broker that ignores the `Nack` of a delivery whose time was over does what it does when it takes that `Nack` before it sends the message again. Without the name, the late `Nack` of delivery 1 ends the time of delivery 2, whose `Ack` is on its way, and delivery 3 crosses that `Ack`.

**Is anything to come?** Once the time of a late `Ack` ended, a broker takes that `Ack` after all (rule 10), or it does not, and then it sends the message again, as often as it can: it does not leave both. A state is a deadlock when there is such a broker with which nothing happens any more.
- *It takes the `Ack`.* That is another state, of this run or of the one in which it took the `Ack` at once (Lemma L), and it is looked at by itself.
- *It never takes it.* Then the marked message is something to come (`againDoes`) only if sending it again does something: it has a place, and either the port has `dead_letter`, so the message is given up in the end; or the component's side of the conversation can take the message as it is now, no `dedup` record answers it, and its dates have not gone by.
  Else each delivery is rejected or answered from the record, with no event, the state is the same again, and so on for ever. It is the same for an `Ack` that was refused (rule 11), where there is no other way.

So no deadlock rests on a broker that ends the time of a delivery, does not take the `Ack`, and never sends the message again; and none is hidden by an `Ack` that a broker may refuse. An example of the second: on a contract with `W ! Ack -> V` and `V ? More -> E`, the component waits in `V` for `More`, which the client sends only after the `Ack`,
and rejects the job each time it comes. For an obligation nothing changes.

After a `Nack` it is otherwise: the broker may send the message again, and need not ("What is still to come"), while after an ended time it sends it as often as it can. So a component `per` key that refuses the first delivery, and answers its other client only on the second, is in a deadlock after the `Nack`, though sending again would help. That is the safe side: a deadlock too many is seen, and one too few is not.

**What the network does is not in the ledger.** A copy that `dup` makes is no send, so it does not count. `loss` can lose a job or
an answer; the broker keeps the message and sends it again. A `dedup` record answers each redelivery with what was answered
before; the broker counts that delivery as any other, so a message that always fails ends in the dead letters.

**`dead_letter` needs `redeliver`** (`type.dead_letter_needs_redeliver`). Without it the broker sends a message once and has no occasion to give it up.

### 1.1 What the rules mean for a property

- *`never p~DeadLetter`* needs that some delivery of the `N` is answered with an `Ack` that arrives, in time. A worker that
  answers in a later step, or a port where `loss` or `dup` can use up the deliveries, does not have it.
- *The next job of a key while the component has the job again.* With a worker that answers in a later step the broker may send the job again, and then take the `Ack` of the delivery before (rule 10). The key is free, the next job of it is rejected
  by the protocol that is still in progress, and may be given up though no delivery of it was handled.
- *A dead letter after the `Ack`.* With a worker that answers in a later step the `Ack` may be sent and the dead letter still come (rule 9). For one that answers in the step that takes the job, "no dead letter after its `Ack`" is
  proved, and holds as far as A11 does.
- *Order between messages.* The component can have other jobs between a `Nack` and the next delivery, and between the last `Nack`
  and the dead letter. So `jobs?Job(b) precedes each jobs~DeadLetter(b)`, with no key, can be violated by another job with the
  same `b`, while `for each k: jobs[k]?Job(b) precedes each jobs[k]~DeadLetter(b)` is proved for a worker that answers in the step that takes the job.
  Say it by the key. For one that answers later it is violated also by the key: the broker gives the job up, sends the next one of the key while the component
  still works, and gives that one up too, which the component rejected each time.
- *A counter for all the jobs* does not count the tries of one job. Keep it by key, or in a component `per` key, as `examples/queue-worker` does.
- *An answer owed.* A state is quiet, for `respond`, only when no message is due: the dead letter is still to come. After an
  earlier `Nack` the broker may never deliver again, so `for each k: after p[k]!Nack respond p[k]~DeadLetter` holds with
  `dead_letter 1` and not with more. Nothing says how soon the broker gives up, so `within D` is refused wherever a last `Nack`
  can happen.

### 1.2 One message of a conversation at a time

A broker keeps *each* message that has no `Ack`, and the model keeps one, `rd`. With two in one conversation a real broker delivers
both again (a partition read again from its last committed offset, in order; a queue whose consumer holds several, each with
its own count), and the model only the last. So the two must not happen in one conversation.

**The condition,** on the contract alone. Call a state of the protocol *open* if a path from the initial state leads to it that
takes a message of the client and sends no `Ack` or `Nack` after it. A port with `redeliver` or `dead_letter` needs a contract with no
transition `S ? M -> T` from an open `S`. Else the service has the error `type.broker_second_message`, at the first such transition in
the order written.

- *Why the contract, and not the component's handlers.* A handler that always answers in the step that takes the message makes a
  program with such a contract harmless. But the condition would then need the reachable states of the program, so the error would
  come late, move with an edit elsewhere, and say nothing to the author of the service. The contract is what the broker may do, and nothing is
  lost with the transition: a message delivered again needs none, since the component's protocol rejects the copy, or `dedup` answers it.
- *It is enough.* **Lemma F0.** Under the condition, no message is taken in a conversation while the component has sent no `Ack` and no `Nack`
  since the last one it took there. *Proof.* A message is taken only by a transition of `mv` (rules 4 and 5), and a conversation starts
  with `mv` initial. So the transitions of `mv` since are a path as above, and the next `?` would leave an open state. A
  replayed or rejected copy moves nothing. A timeout ends the conversation (`type.timeout_not_final`), so none is between two messages. ∎
- *A key that is the message.* The condition is the same. `W ? Job -> W` was used there for "the job comes again while I work": it ran the handler a
  second time for a message that it was working on, which no other rule of the model does.
- *`order none`, `reorder`, `queue` above 1.* These are of the channel, and the condition is on the protocol of one conversation. Two
  messages may still be in flight; the second is taken only after an answer.
- *Ports without a key* have no broker's freedom (`type.broker_port_needs_key`).
- *What it does not cover.* A second message in another conversation, that
  is, of another key: a partition that is read again brings back the messages of all its keys, acknowledged ones too. That is not in the model
  (D-MSG-4 of roadmap-1.0.md, `rewind` in 0.4), and the spec's table says so.

`test/brokers.ts` has a contract for each case, and 600 random programs that are refused with such a transition and accepted without it.

## 2. The machine, and the rule of the last Nack

`E` is the step function as `viz run` has it: it forgets nothing and has no bound of its own. A message **waits** when the
component is out of its conversation, nothing of it is on its way, and the broker keeps it. Since the place is free at the `Nack`,
any number of messages may wait at once, so the graph of `E` can be infinite. `A` is the step function of the search: `E` with the
messages that wait forgotten in part (section 3), with a bound of the other conversations (Lemma C), and with some answers taken
first (Lemma T).

**Lemma N (the last `Nack`).** Compare rule 6 with the rule in which the take of the last `Nack` is the dead letter itself.
(a) Every run of that rule is a run of this one: take the `Nack` and let the give-up follow at once; the events and the state after the two are the same.
(b) The runs that are new are those with other steps between the two: the broker has the refusal, and moves the message to its dead letters later.
(c) Nothing that is on its way in between can change what will come: all of it is stale. (d) The key stays taken until the dead
letter, as for any message that the broker keeps. ∎
*With rule 10.* A marked `Ack` could come between the last `Nack` and the dead letter, on a port with `order none`. The run in which it comes just before that `Nack` has the same events and the same state after the two: the `Nack` is stale there, and what (c) calls stale is so already. So the mark may go with the last `Nack`, and (a) to (d) stand as they are.

**Lemma L (when a late `Ack` can come).** Rule 10 leaves out the late `Ack` that comes while the message waits, or while only answers of it are on their way. No events are lost by that. *Proof.* Take the last step before the `Ack` comes in which the component was in the conversation or a delivery was on its way (there is one, since the message was delivered). After that step nothing of the message has happened but
that its answers were taken or lost, with no event. Let the `Ack` come just before that step; or, if it was itself sent in that step or later, let the broker take it from the queue in the place of ending its time. What was taken or lost after it is then stale, and is taken or lost as before. If that step is a delivery, it is a delivery of a stale job, with the same events. If a `reorder` was spent to pass the `Ack` it is
saved. Between the two moments the first run has a message that takes no place and sends nothing, so no other step asked for it, and the new run has at least the steps of the first. ∎

**What is still to come.** A state is not quiet, and is no deadlock (`checkState`), while the end of a message is to come: it is due, or it had its
`N` sends and nothing of it is on its way (rule 7; it needs no place). The broker's time for the answer ends, as a message in flight
arrives. With a send left there is no such end: the broker may send again, and need not. This is also what makes the search and `viz run` agree: the give-up is the one
fault with an event, and the search looks at the steps out of a state before the checks on it, while `viz run` checks each state on arrival. A state from
which the give-up breaks a property was a deadlock for `viz run`. A client's read has an event too, and is nothing that is to come: with reads the search checks
a state on arrival as well.

A new message is to come only where rule 3 lets the broker send it. So a component that keeps a job without an answer, and has no other place, is in a deadlock while the
broker has a delivery left, whether it is one for all the keys or one `per` key. Nor may it send a new message of a key while it keeps one of that key: on the
port of an instance there is no other key. `enabled` and `checkState` read the same conditions (`mayOpen`, `freeKey`, `maySend`), and
`test/broker-ledger.ts` compares the two in each state of its programs. One difference is left: a message on its way for which the port has no place is not
delivered, and `checkState` counts it as to come. No failure is lost. *Proof.* Take a run to a state in which nothing else is to come, and leave out the sends of
the messages that wait so. Nothing took these messages, so the other steps are still possible, and they lead to the same component with the
same places taken: no new message comes there either. What can be to come in that state is the end of a message that had its last delivery; it needs no place, and
after it nothing is. So the deadlock, or the missing answer, is found on that run. ∎ If `checkState` did not count such a message, a state in which the
broker still owes a dead letter could be reported as a missing answer, only because a copy is waiting.

## 3. What the search forgets

A key is **named** when it is in the component's state, a monitor, a message in flight, a conversation that does not wait, or that
part of any port. The bodies of other waiting messages, the memo of a pure external and the list of used keys do not name it. The
dead letters of a port are **seen** when a property or a goal has `p~DeadLetter` without a key. A name is **in the state** when anything has
it: also the body of a waiting message that is kept, and the memo.

- **R0.** A field of type `time` or of a timeline of a waiting message has no value: the delivery chooses it. The rules below hold for a
  message with such fields as for any other: in R3 the field is part of the kind with its one value, "none", and in R4 it comes back so.
- **R1.** A waiting message with a named key is kept as it is. There is no bound. So is every message of a port whose contract lets the component send in
  the initial state (Lemma X).
- **R2.** Its key is not named and the dead letters of its port are not seen: the message goes from the state whole. It comes back in one
  of the ways in which the broker or the client send it in `E`, each the step of `E` on the message as it waited. *Again* (`redeliver`): with any number of sends from 2 to `N`,
  that one counted; without `dead_letter` it is a new send (`env_send`). *Late* (`resend`), with a `dup` left, which it spends: a copy from the client, which needs no place; the message has any number of sends from 1 to `N`, or
  had its last `Nack` taken. The peer's side is where the message left it, or back at the start. With the contract `Deliver` each
  number has one of the two: the start after the last `Nack`, else where the message left it (Lemma S says why that is enough).
  *With a mark:* when a message with a mark goes from the state whole, the port keeps one marker, "a marked message was forgotten here", for good. While it is there, each of these ways is offered twice, without a mark and with one, and without `dead_letter` a marked redelivery is a third way, since a new message has no mark. The marker has no key, no
  fields and no count; it names nothing, takes no place, and nothing is to come of it. "Refused" is forgotten.
- **R3.** Its key is not named and the dead letters are seen: what stays is its **kind**: the state of the protocol, the message's
  name, the fields that are neither opaque nor ordered, `nk`, the mark, whether a last message is kept for a copy, and the replies of its
  `dedup` record. Of the messages of one kind at most three stay; the third says "three or more".
- **R4.** It comes back with a key that is new, or is in the state (one of `wk`: at a place of the key's type), is not watched by a `for each`, and has no conversation on the
  port. Its opaque and ordered fields take any value. From the third of a kind on it comes back with the third staying, and
  without.
- **R5.** A violation, or a goal, that was reached through a return is given only when a run of `E` gives it (Lemma R).
- **R6.** The key of a forgotten message stays, alone, while it is in the state: each port has a list `wk` of such keys. After each step a key leaves
  `wk` when nothing but `wk` and the used keys has its name, or when the port has a conversation of that key. `wk` names nothing: R1, the memo, the
  used keys and `wk` itself do not look at it.
- **R7.** A new message with a key of `wk` is a **return** too (`env_send` with the mark `from`), with any fields, and with the first number. It is offered
  when a place of the key's own type has the name; when only places of other types have it, the key is not offered.

Why R2 has the numbers from 2 on: a message that is refused once more and dies unseen leaves its key free for another message with
*another body*, which the component can tell. With number 1 alone the broker would still keep the old one.

**Lemma I (no instant waits).** In every state that `E` reaches, a field of type `time` or of a timeline is "none" in each message in
flight, in each message that a broker keeps, in each last message kept for a copy, and in each answer of a `dedup` record; and a
waiting conversation holds no clock. *Proof.* By induction on the run. `env_send` offers "none" alone, and redeliveries, copies and
`resend` copy the message as it is. A delivery makes the values in an array of its own, for the event and the handler. A variable, an
entry or a timer that keeps one is the component's. No answer has such a field (`type.send_instant`,
`type.timeline_on_sent_field`). The clock of a contract's timeout goes when the component leaves the conversation. ∎ So a message
with an instant differs from another in its delivery alone, which has more branches.

**Lemma S (`A` misses nothing).** Let `E` reach `s`. Then `A` reaches a `t` that is `s` but for waiting messages forgotten under
R2 or R3, for names, for the word "refused" at messages that wait or are on their way to the component, and for the markers; for each message with a mark that is in `s` and forgotten whole in `t`, the port has its marker in `t`; and the monitors and goals of `t` are those of `s`, and its budgets are those of `s` or more. *Proof.* By
Lemma U, take a run of `E` in which no name serves two types. Then by induction on it, by the cases of a step of `E`.
- *A step that touches no forgotten message.* The guards of `E` read the waiting messages at three places: a new message of a key
  that the broker keeps; the bound of the conversations; the places of `max` (A1). The last two count the others alone, and the
  first only takes steps away from `E`. The one guard that `A` has and `E` has not is R7. If `E` sends a new message of a key `k` that is in `wk`, the
  message that `A` forgot is over in `E`, and `A` has the marked step, with the same choices of a `for each`. (In `t` too the name is then at a place of the key's
  type, so R7 offers it.) A key that is not in `wk` is as before. So `A` has the step, with the same event. A value that
  `E` finds only in a forgotten message is new to `A`. `E` then asks no `for each` choice for it, and does not watch it (a watched key is in the monitor, so
  named: R1); `A` asks, and has the branch "not watched".
- *A redelivery, or a late copy, of a forgotten message.* If its key is in `t`, R4 offers it: it is not watched, and has no
  other conversation on the port. Else the new key is offered, and names do not count (symmetry of opaque values). The fields: R4
  offers any, or the kind has them. The count: the kind has it (R3), or every number is offered (R2). What `E` knows of a waiting message besides is where the peer's
  side is. Under R2 a redelivery leads it to one state from wherever it is, so it was in that state, when the answer was lost, or before it; and before it is the start, since the component is out of the
  conversation (rule 3) and the peer has taken its answers. R2 offers both. With the contract `Deliver` it offers one for each number. After the last `Nack` the side is at the start and nowhere else.
  Before it, the two sides cannot be told apart: the broker holds the message of the key, so the peer sends nothing else in the conversation from either; an `Ack` ends it from both, and a `Nack` leads both to the start.
  Taking an answer has no event. So `A` has, up to that side, the step of `E` itself, with the same guards and the same `dup`: a late copy asks
  for no place of `max` in either. (That matters: with `max 1` a late copy of a refused job may come while another job is on its way, and be handled first.)
  Several alike: from the third on both answers to "is there another" are offered.
- *A give-up of a forgotten message.* R3: as before, with the same event. R2: no monitor and no goal moves, since the key is not
  watched and nobody says the event without a key; `t` has not the message, so `t` stays.
- *With time or a timeline* the clocks of `s` and `t` are the same ones (Lemma I), and the zone of `t` contains that of `s`: no guard
  reads a clock of a waiting message, a delivery chooses in the same window from the same reading, and a late one has no event and
  leaves a waiting message, which `t` forgets again. The constants of the extrapolation come from the program, so it keeps
  "contains". No property binds such a field (`type.bind_instant`, `type.bind_timeline`).
  A return of a message forgotten whole (`redeliver` or `resend` by R2) has "none" in such a field, as the message had: that is the one value that R2 has to offer.
- *A redelivery that the `dedup` record answers.* R3: the record comes back with the message. R2: no handler runs and there is no
  event, so `t` stays; after the replies the message waits again, is given up, or is acknowledged, and `t` has each. What `E` has on its way of it are copies, or their replies,
  on a `dedup` port: no queue counts them, and one before a new message of the key only delays that one in `E`.
- *A redelivery of a forgotten message without `dead_letter`.* `A` has no step of its own for it: the message comes back as a new one (R2). When its key is in
  `wk`, that is the marked step of R7, so R7 may not be left out on a port without `dead_letter`. The key alone is kept, and not the body, so `A`
  offers every body, and `E` has one of them. In `E` the redelivery is a copy, which the queue does not count, and in `A` it is not. No step tells: a message that waits has nothing on its way, so this one is
  the first of its queue, what comes behind it are copies (`resend`, or a redelivery that costs a `dup`) with the same text, and without `dead_letter` nothing is given up on its way. So it can be the one that leaves first, and no new message of
  the key comes before.
- *A message with a mark.* The late `Ack` whose time ends, in a conversation that `t` has: the same step. If the message then waits and is forgotten, its kind has the mark (R3), or the port gets the marker (R2), so the invariant holds. *It comes back:* under R3 with the mark of its kind; under R2 in the way with the mark, which the marker offers, with any number of sends, or without `dead_letter`, where the marked way has the
  conversation that `E` has: the copy on its way, the fields, the peer's side after the job. A message without a mark comes back in the way without. *The late `Ack` comes:* by rule 10 the component is in the conversation or a delivery is on its way, so the message does not wait, `t` has it, with its mark, and takes the same step. This is what Lemma L is for: else `t` would need a step for a forgotten message whose key only becomes free.
  *Refused* is read by the steps of rule 10 alone, which are not there with it; `checkState` counts a marked message the same with the word and without. When the component handles a delivery the word goes (rule 11), so in a conversation that came back it is not there; on the way, the delivery is what is to come.
- *`checkState`.* On a port that forgets, the component never sends in the initial state (R1), so there the client opens each conversation; and a message that waits holds no place. If a place is free, a new key may come, in `s` and in `t`; if none is, the message cannot be sent again, and is nothing to come (`againDoes`). So `s` and `t` have the same answer.
  Where the component may speak first (`Ready ! Hello`), a free place alone would not say that a client may open. But such a port forgets nothing (R1): `t` has the marked message as `s` has it, and the answer is the same. And where the component alone speaks first (`I ! Hello -> H`, `H ? Job -> W`), no client ever opens, so the broker has no message to keep.
- *A message becomes one that is forgotten.* `t` forgets it too, by the rules, which read nothing but `t`; its key goes to `wk` if it is in `t`. ∎

So `proved` holds for the properties, and `unreachable_goal` holds. That a goal is reached is Lemma X, or Lemma R.

**Where a name can be, and what each place does.**

| Place | R1 | `wk` |
|---|---|---|
| a variable, an entry of a collection, a monitor (its key, its bound values), a message in flight, `last` and the key of a conversation that does not wait, on any port | names the key: the message is kept | - |
| the instance's own key | names it. The port of an instance forgets nothing: its key is always there | - |
| the key, the body, `last` or the `dedup` record of a waiting message that is kept, on this port or another one of the same type | does not | keeps the key |
| the memo of a pure external | does not | keeps the key, as long as the memo has the entry: an entry goes when no other place has one of its values |
| the list of used keys | does not | does not: a used key goes when nothing else has it |

A key that is in `wk` can be named later, when the kept message comes back and the component reads its body. The forgotten message is not made whole again then; its key
stays in `wk`, and its return is checked.

**With `dead_letter`.** `E` gives the forgotten message up, and `A` does not see it (R2), so the key stays in `wk` although the broker is done with it. That is why R7 offers the
key and does not refuse it: Lemma R tries the new message after the give-up. The key leaves `wk` with that new message, whose conversation the port then has, or when its
name leaves the state. Until then the list only says "perhaps". When the end is seen (R3), the give-up has its event, and it is one of a message whose key `A` does not know: the key
stays as well, for the same reason.

**Lemma D (the `dedup` record in a kind).** The text of a kind has the names of the answers on record and not their fields. That is all there is of them: the peer takes an answer by its name, taking it has no event, and
a redelivery that the record answers runs no handler, so nothing reads a field but the lists of the names in a state, and a name more or less there is harmless (Lemma R). The search keeps the names of the answers in the text: it costs little, and
a kind then needs no more than Lemma S.

*On a port with no `dup`, no verdict is lost either when the record is left out of the text.* Then messages with different records count as one kind: the search keeps three of them, offers a return of the first alone, and drops a fourth. So one of them can stand
before another that the run needs. *Proof.* Call a record *free* when it has no `Ack`: a redelivery that it answers costs no `loss`, since the peer takes each answer (a last `Nack` makes the message due). A message is *over with* a run when no event of it is still to come
there. Take a run of `E`. It is changed into another one with the same events, but for the names of keys that nobody watches, with the same kind of end, and with no more `loss`. Only messages that wait at some time with a key that is not named are changed; no
`for each` watches these.
1. *A message that is never handled.* If the run gives it up, all its other sends are made right after the first, each lost or rejected as it was: the first had a place, and it is free again. It waits then at its last count. If the run does not give it up it is left out.
2. *A message handled at its first delivery, or after deliveries that were lost.* It is sent just before the delivery that is handled, whose place is free then, so its count is 1 there. Each loss that this saves pays for one more redelivery later.
3. *A message rejected for free before it is handled:* an instant or a value of a timeline out of its window, or a new message of a key whose old one was given up while the component still works on it. If in between it waited with a key not named, then the job that the component
   handles later need not be this one: it is a new message, sent just before, with another name for the key from there on, and the peer takes its last `Ack`. That name is changed
   everywhere it stands for this key after it, the bodies of other messages that wait included, as in Lemma S. A pure external that is asked of the new name gives what the run had for the old one: no answer for a new name is in the memo, so the run may choose it. If the run gives the first one up, that one is rejected as often as its count allows, in the moment of its first rejection, and
   waits at its last count; its dead letter has the same fields. If the run does not, it is left out. If its key was named all the while, it is no kind, and nothing is changed before the delivery that is handled.
4. *After the handling.* A message that the run does not give up: the peer takes its answers, so one with an `Ack` is gone, and one with a free record waits, and has no other redelivery. One that the run gives up goes to its last count at once. If the component still works on it, the
   redeliveries are rejected for free, and a late `Ack` is lost for free (rule 9). Else each redelivery has the place that the component left. With a free record they cost nothing. With an `Ack` on record the handled delivery (unless its `Ack` is late) and
   each one after it cost one `loss`, as many as the run spent: there each delivery was lost, or its `Ack` was, but for the free rejections, which are in 3 and in this step.

In the run so made, a message that waits with no name for its key is at its last count, and has only its end left; or it is below it, has a free record, and is over with the run; or it is on its way through the steps of 4.
- *At the last count* the messages of one text differ in nothing that a step can show: the end asks for no place and no budget, and its event has the fields of the text and any names. Of three the third says "or more". So the search has as many ends as the run needs, whichever message stands first.
- *Below it* the one on its way may be dropped, or stand behind one that is over with the run. Then that one goes instead: it has the same count, fields and side of the peer, its redeliveries cost nothing, and the place is free. It may meet the same again at the next count, and the next one goes on. The one that stayed is now
  over with the run, so if it has an `Ack` on record the peer takes the last one instead of losing it, and it is gone. So what waits below the last count has a free record again.

No step that was moved, added or left out has an event or takes time, so each deadline of a property is where it was. *With marks* the lemma stands, since on a `dedup` port they give no new events. The step that handles a job leaves a record, so no later delivery of that message is handled. Where a late `Ack` comes after all, let the broker take it from the queue in the place of ending its time, and leave out the deliveries between: they had no event. The run then has no mark that is used, and the
steps 1 to 4 change it as before. (The place that these deliveries had is free, and a new message of the key that came after the `Ack` comes where it came.) *The end of the run:* a quiet state has no message at its last count, in either run, and one that waits below it is not to come (section 2). A run that ends elsewhere needs its events alone. ∎ By Lemma S the
search without the record then has this run.

*With a `dup` left this is not proved* (J10): a late copy can come of a message that has no redelivery left to come, so "over with the run" does not say that nothing of it is needed, and a copy costs a place in the counts of 2 to 4. The checker does not need the lemma, since it has the record in the text. The lemma is about three changes of
the source that no gate stops (section 8).

**Lemma U (one list of names for all the opaque types).** The search offers each name of the state for a field of any opaque type, also a name that only
places of another type have. This is sound by itself, with a broker or without, and adds no result. *Proof.* Every place of a state has one type: a
variable, an entry of a collection, a field, a key, a value that a monitor bound, an argument of an external. A type rule refuses to compare, or to assign, two
values of different opaque types. So replace, in a run, the name `v` at the places of type `T` by a name `(v, T)`. Every comparison gives what it gave, so every handler,
guard, property and external can answer as it did, and the run has the same events up to names. One rule asks without the type: whether a value is new in
the state, for the choice of a `for each`. A value that is new for its type and known by another one gets no choice, which is the branch "not watched"; the run with
two names has that branch, and the others. (Types that are `ordered` are not concerned: only a new opaque value asks for that choice, and `wk` has opaque keys only.) So each run in which two types share a name is one in which they do not, and the search has that one too. ∎
What the search *concludes* from a name being in the state must ask for the type, or be safe without it. It keeps a used key and a memo entry too long, which costs states and
nothing else. For `wk` see R7.

**Lemma X (a trace without a return is a run).** Let a trace of `A` have no return: no message of R4 comes back, and no new message has a key of `wk`. Then
it is a run of `E`, up to names. *Proof.* By induction, with this invariant: `E` is in a state that is `t` and some waiting messages more, and *each of them
whose key is in the state `t` has its key in `wk`*. It holds at the start.
- *A message is forgotten.* Its key goes to `wk` if it is in the state (R6).
- *A key leaves `wk`.* Either its name left the state: then the invariant asks nothing of it, and a later value of `t` that has the same name is another value,
  which gets a name in `E` that `E` never had. Or the port has a conversation of the key: only a return gives one to a key of `wk`, and the trace has none.
- *A name comes into the state.* It is a value of the message that brings it, so it is new, or was in the state. No step takes a value from a
  forgotten message.
- *A new message with key `k`.* It has no mark, so `k` is not in `wk`. If `k` is new, `E` never had it. If it was in the state, the invariant says that `E` keeps no
  message of `k` but those that `t` has too. In both cases the guard of `E` is the one of `A`. The other guards read only what `t` has.
- *A send of the component.* It goes into the conversation of its key, and `E` may have one there that `t` has not: that of a forgotten message. A message waits only when the component is out of its
  conversation, so the component's side is in the initial state there, as in a conversation that does not exist yet. By R1 the contract has no send of the component in that state, so both
  runs end with the same `send_outside_protocol`. Without that condition the component would open a conversation of a key of `wk` in `t`, and end it; the key would leave `wk`, and the next
  message with it would have no mark, while `E` still keeps the first.
- *The marks of rule 9.* The steps of rules 9 to 11 read the conversation of their message alone, and `t` has it. The marker is read where a return is offered, and nowhere else; the trace has none.
- *Any other step* reads nothing of the messages that `t` does not have. ∎
The messages that `E` still keeps are never sent again there, or given up: nobody obliges the broker, and an unbounded wait is no violation. Where the end of one of them is
owed, Lemma Q adds it. The old form of this lemma had no `wk`, and took every key of a new message for one that `E` does not keep. That is false for a
key that only the body of a kept message still names: `A` offered it, `E` keeps a message of it, and a goal that only this step reached was `proved`.

With a return, `A` can add runs: "three or more" may be three, a return may take the key of something that came later or fields that were not its own, and under R2
a message may come with a number that no send gave it. It may also come with a mark that it did not have, since the marker stays when the message that left it is over. So:

**Lemma R (what is reported is real).** For a trace with a return, the checker looks for the message that comes back among those
sent before on that port with the same name, latest first (under R2 and R7 also a new message, and a new message just after the give-up of the one that the
broker still has of that key); it makes the two names one in the whole trace and runs it with `viz run`, which is `E`. The violation is reported only when `E` gives the same one, and the steps reported
are those of `E`. When no choice gives a run, the search goes on past it, at most 20 times. At its end, if there was such a
violation, or a goal that only such a state reached, **the search runs again and forgets nothing**, with the states that are left.
That second search is `E` with Lemmas C and T alone, so what it finds is a run, and when it ends it has seen every run. When the
states run out, the result is the plain state limit. By Lemma X a trace without a return needs no such search, on any port. With time a goal has no trace to try, so a goal that no state without a
return reached asks for the second search too. ∎ The number of states told after a second search is that of both. As the limit it
gives the same result, and one less does not. With `--workers` a violation that a worker meets on such a program is looked at
again by the main thread, which goes on past it as the serial search does.

**Lemma F (the search ends).** Named waiting messages are at most the opaque values that the variables, the monitors, the other
conversations and the queues hold. A kept message does not make another one named by its body, so there is no chain: if a body named a key, the message of that key would
be kept with its own body, and so on without a bound. `wk` has the key and no body, and names nothing, so it does not go on either. Every key in it is a name that the rest
of the state has, so on each port it is at most as long as the names of that rest, which are finitely many. Kinds are finitely many, each at most three times. Counts are at most `N`, a mark has three values, and a port has one marker or none. So `A` has finitely
many states whenever the port is one that forgets (R1), the other conversations are bounded (Lemma C), the kept fields have finitely many values, and the program
without the broker has finitely many. ∎ An instant or a value of a timeline adds one value to a kind (R0), and its
clocks are of what does not wait. Not when a message may cross the last answers (J3), which is so wherever the component may send first and end the conversation alone.

**Lemma Q (the quiet state).** `A` drops a due message whole when nobody sees its end (R2), so `A` can be quiet where `E` still
has the give-up to come. Let `s` be the state of `E` at the end of a run, and `t` that of `A`. Let `s'` be `s` after the give-up
of every message that `A` dropped and whose end is still to come. Then `s'` is reached by steps of `E`; no property, goal, variable or budget differs between
`s` and `s'`; and `s'` is quiet if and only if `t` is. *Proof.* The give-up of a due message, and of one that waits after its last delivery, asks for no place
and no `dup`, and nothing of that message is on its way or matters. It reads no other conversation, no other port and no clock. So the give-up of one leaves the others possible, and
they can all happen at the instant of the last step. Its event is one that no monitor and no goal reads (R2). What `s'` has less
than `s` is those messages alone. ∎ (With `order none` a message that is due has no mark, by rule 6 and Lemma N. One that waits after its last delivery with a mark owes its dead letter as one without, and the run in which its `Ack` came instead is one of Lemma L.) So `viz check` adds these steps to the counterexample of an obligation, and the user's own
`viz run` of the steps shown gives the violation. (Calling such a state quiet would make the result of `viz run` depend on the
program's other properties.)

## 4. The conversations that do not wait

**Lemma C (the bound).** Let `D` be the sum of the `dup` budgets on the port. *The answers cross* when the peer may send a message
of its own in a state from which the component's answers alone lead to the end of the conversation or back to its start. If they
do not cross, then for every run of `E` there is one with the same events and the same end in which at every moment at most `max +
1 + D` conversations of the port do not wait; with the protocol of `Deliver`, `max + D`. *Proof.* Call a conversation *charged*
from a step that spent a `dup` on it until it waits or is gone. Take an answer `x` on its way in a conversation `c` that is not
charged and where the component's part is over. `x` is taken by the broker, or lost, or the run ends first. Move that step, for
all such answers of `c` in their order, to just after the step in which the component's part ended.
1. *It is allowed there.* A take needs `x` in its queue, and perhaps a `reorder`; a loss needs a `loss`, or that `x` is late (rule 9), which no step after its sending changes but the end of its message. (Whether a send is left does not matter here: a lost `x` leaves the message waiting, or at its end.) The budgets are for the
   whole port, and the total is the same.
2. *The steps passed over do not touch `c`.* There is no other delivery without a `dup` while `x` is there, and no new message of
   its key while the broker has this one. When the entry is gone already (`x` stale) a new message of the key may be passed over,
   which asks nothing of the queue of `x`. (It may also have come before `x` was sent, while the component was still in `c`: it is then on its way in `c`, and
   uses the place that the component leaves.) The peer sends nothing else there: that is the hypothesis.
3. *The step moved* has no event (rule 6), changes `c` and one budget alone, takes no time, and disables nothing after it: it frees room.
4. *A late `Ack` that comes after all* (rule 10) while `x`, sent after it, is on its way: by the argument of Lemma L let it come before the step that sent `x`, or before the delivery that this step took; `x` is then stale. So no step of rule 10 is passed over that needs the mark which taking `x` ends. A late `Ack` that comes later than `x` is taken, with `order none` or for a `reorder`, comes later in the new run too, and the mark is there
   at least as early.

One event can depend on `x` staying: `queue_full`, when a later answer of `c` finds the queue full. It ends the run, so it is of
one conversation: the `+ 1`. With `Deliver` the `Ack` and the `Nack` end the component's part and are not counted against the
queue, so there is none. In the run so made a conversation that does not wait has a place of `max` (rule 3), or is charged, or is
that one. ∎ Lemma S then maps the run to one of `A`, which has the same conversations that do not wait.

Where the answers cross there is no bound, and the search may not end (J3). `viz run` has no bound. A port without a broker keeps
its `max + 1`, where the runtime itself puts off an opening.

**Lemma T (some answers first).** On a port with the protocol of `Deliver`, in order, with no `dup` left and no time: when the
component is out of `c`, nothing is on its way to it and one answer `x` is on its way, the search takes "the broker takes `x`"
alone; with a `loss` left and `x` not stale, that and "`x` is lost"; with `x` late, that and "its time ends" (rule 9); and with a `reorder` left and a mark on the message, also "the broker takes `x` past the marked `Ack`", which spends it: these alone. *Proof.* By steps 1 to 3 of Lemma C whatever
happens to `x` may happen now, and these are all that can. A run in which `x` stays for ever is a prefix of one in which it is
taken. Each such step leaves one answer less on its way, so no cycle has them alone. With a timeline it holds too: such a step
reads no counter and no value of the timeline and changes none, so it may come before a move or after it. "In order" is that the
contract does not say `order none`; a `reorder` budget may be left, and changes nothing. A `reorder` takes a message past an older one of its queue, and
`x` is alone in its queue, with nothing on its way to the component. Another answer `y` of `c` could pass `x` only if the component is given a message of `c` before `x` is taken or lost. If `x` is not stale there is none: the peer
waits for it, and with no `dup` left the broker sends nothing again while `x` is on its way (rule 2). If `x` is stale, the peer may send a new message, and `y` may answer it; but the broker ignores `x`
wherever it takes it, so with `x` taken first the run has the same events, and the `reorder` that `y` would cost is left. ∎ Without the loss it would be unsound. When
several conversations are so, the search offers this for each of them: a choice by their order would tell apart two states that
layer B holds for one.

A counterexample of a program with a broker port can therefore be longer than the shortest one: it may have these steps earlier
than a shortest one has them, and one that a second search finds is the first of that search.
For the same reason, and because it stops at a limit of states, the search may end `inconclusive`, or name another violation first, on a program where the search that forgets nothing finds a deadlock within the same limit. Neither is a wrong result: `inconclusive` claims nothing, and the violation it names is one of the program. It is `proved` that must not differ.

**What is the same, and what is new.** *Two states* that differ by a mark alone are two: it is in the canonical text, in the record of the store and in the signature of layer B. *A copy* that `dup` makes of a late `Ack` has no mark, and the broker takes the first of the two that comes. The search and `viz run` make the marks by the same lines of the step function.

**Lemma W (without `dead_letter`).** On a port with `redeliver` and no `dead_letter`, take a run in which no late `Ack` comes after all (rule 10). There is a run without rules 9 to 11 that has the same events at the same instants, and spends no more of any budget; and an obligation in the last state of the first run is one in the last state of the second. A deadlock in the last state of the first run is one in the last state of the second too, or it is one of a broker that never takes a late `Ack`, where sending the message again does nothing ("Is anything to come?"). So on such a port rule 9 alone gives no new violation but this deadlock, and what else is new are the runs of rule 10.
*Proof.* Take the first late `Ack` that rule 9 loses, of a job `J` of key `k`. In the new run the broker takes it, so `J` is over there, and the client may send under `k` again. What the first run does with `J` after that is changed as follows; the rest stays.
1. *A copy of `J` that the component does not handle* (rejected by its protocol, answered from a `dedup` record, or lost) has no event. It is left out, with what was spent on it. On a `dedup` port each later delivery is one of these, since the step that took `J` left a record.
2. *A copy of `J` that the component handles.* The copies are left out, and just before the delivery the client sends a new message with the fields of `J`, where the message before it of this key is over in the new run; where that one is still kept (it had a `Nack`, or its answer was lost by a `loss`), the broker sends that
   one again, and it has the same fields. The send is possible. The component's side takes the job there, and the client's side is in the same state once it has taken the answers on their way; taking them has no event, needs no budget, and leaves nothing else to wait for, since no contract with a broker lets the client send
   a second message before the answer to the first (1.2). The place is the one that the copy had. The new message is the only one in its queue that counts for `queue`.
3. *The answers.* The component handles the same job in the same state, so the step is the same, with its events. The next late `Ack` that is lost goes through the same steps, as its message is one that the broker keeps.
4. *Nothing else tells the two apart.* No event says whether a message was sent before. Every property, `within` and the goals included, and every `for each`, is a function of the events and their instants; `never`, `after ... respond`, `first`, `count` and the others need no case of their own. An instant, a date or a value of a timeline is
   checked, or gets its value, when the message arrives, for a new message as for a copy. An `order none` or a `reorder` only gives more orders. A `loss` or a `dup` that was spent on a copy is saved.
5. *The end.* In the last state the new run has on its way at most what the first one has, and the client's next message is not among what an obligation waits for on a port that the component provides. So where the first run is quiet with an obligation open, the new one is too. In a deadlock of the first run nothing is to come. The new run has the same, but that `J` is over: if the client may then send its next message, or a new one for the place or the key that `J` had, the new run is in no deadlock, and that of the first run is the new one, of the broker that refuses the `Ack` for ever. If not, both are. ∎

*What rule 10 adds, on every port with `redeliver`:* the key is free while the component has the job again. Two programs were proved before that a broker breaks. (1) With `dead_letter 3`, `max 1`: the component holds `j1`, and sends its `Ack` in a later step; the time of the delivery ends; `j2` comes and is refused; the broker sends `j1` again, and the component holds it; the `Ack` comes; the next job of the key is rejected each time and
given up, though it never was the first. (2) Without `dead_letter`, on a contract whose first message is `Job` or `Note`: after the component refused a `Job` of a key, `Note` comes under that key, though in the model the broker still kept the job. (`for each k: after jobs[k]!Nack never jobs[k]?Note`.)

*Checked.* The step function without rule 10, against the one without rules 9 to 11, in step, each as the set of states that a sequence of events can reach: 2,300 random programs of ports without `dead_letter`, 797 with a late `Ack`, 1,998 compared whole, and in none another sequence of events, another open obligation or another
deadlock (with each marked `Ack` counted as taken, as the rule had it then). And rules 9 to 11 as they are, against the model of `test/broker-model.ts`, which has them from the text of docs/spec.md, lets the late `Ack` come at any time, also while the message waits (Lemma L) and after the last `Nack` on a port with `order none` (Lemma N): 2,100 random setups, with one set of sequences of events and of deadlocks. The model has no condition for a deadlock: it plays the broker that never takes a late `Ack`, by its own moves, until something happens or a state comes again. Without `dead_letter` most of these setups ended at a limit, since the model counted sends that nobody reads; it does not any more,
and 600 setups of each kind have been compared since, and 2,400 random programs in which a component comes to rest beside a late `Ack` (`rests`), again with one set of sequences of events and of deadlocks.

*With a send left (`nk < N`)* rule 9 also adds the runs in which the job comes again more than once after its `Ack`, and at `nk = N` those with the order `!Ack`, `~DeadLetter` of one message.


## 5. The results that change

The owner approved a table of results on 2026-12-25. Four corrections after it turn more results: they are in the part "After the approval", and the owner
approved them on 2026-12-26. Compared with 0.2 before the ledger, which has the rules of 0.1. Programs without a broker port do not change, by a byte, but for correction 4.

**A type error now.** `dead_letter` without `redeliver` (`type.dead_letter_needs_redeliver`). A contract that takes a second
message before the answer to the first (`type.broker_second_message`, section 1.2).

**Each way in which a result turns,** with a program for each in `test/f9-prime.ts`, in both modes:

| Program | Before | Now | Why |
|---|---|---|---|
| always `Ack`, with as many `loss` as deliveries; `never p~DeadLetter` | proved | violation, 5 steps | every `Ack` is lost |
| one `Nack` ever, on a `dedup` port | proved | violation, 7 steps | the redelivery is answered with the `Nack` on record |
| a contract that ends with the `Nack` (`Working ! Nack -> Done`) | proved | violation, 7 steps | the broker sends the message again |
| an `Ack` in a later step | proved | violation, 3 steps | the broker's time ends first |
| no answer, `dead_letter 2` | proved | deadlock, 2 steps | the place stays taken, and the broker need not send again |
| `Ack` and then `Nack`, no fault; also a property about the fields, or after the `Ack` | violation | proved | the broker takes the `Ack` first |
| the same, with a `loss` | violation, 2 steps | violation, 3 steps | the `Ack` has to be lost |
| two `Nack`s of one delivery | violation, 2 steps | violation, 8 steps | they are the answer to one delivery |
| the same where the contract rejects the copy | violation, 2 steps | deadlock, 4 steps | the component keeps the place |
| one `Ack` or two `Nack`s; after an `Ack` no dead letter | violation, 5 steps | violation, 11 steps | the same |
| a `goal` that only lost `Ack`s reach | `unreachable_goal` | proved | they are lost |
| a second `Ack` outside the protocol, with `loss 1` | `send_outside_protocol` | violation, 3 steps | both are true; the other shows when the first is corrected |
| a `Nack` of nothing, sent first by the component | violation | `inconclusive` | the answers cross (J3) |

Three more follow from the place that is free at the `Nack`:
- a worker with one counter for all its jobs (`examples/queue-worker` before this change) proved `never p~DeadLetter`, and has a
  violation: another job uses up the tries. The example is now a component `per` key;
- a `queue_full` that came from a redelivery past the `Ack` is gone, and what the program has after it shows;
- a program whose states ran out for the orders of its conversations may have a result, and one whose jobs are never answered in
  the step may run out of states now.

**Measured** on two sets of programs, before against now, with the same limit of states (`reference`, and `native` where it differs):

| | 46 broker programs of the examples, the tests and the benchmarks | 457 random programs |
|---|---|---|
| refused by the types | 0 | 37 |
| the same result | 30 (29) | 263 (264) |
| proved, and a violation now | 7 | 22 |
| proved, and `inconclusive` now | 0 | 21 (17) |
| a violation, and proved now (a `queue_full`, or a property) | 1 | 7 (10) |
| a violation, and another one now | 3 | 31 |
| a violation, and `inconclusive` now | 1 | 39 (34) |
| `inconclusive`, and a result now | 4 (5) | 35 (40) |
| `unreachable_goal`, and proved now | 0 | 1 |
| `unreachable_goal`, and a violation now | 0 | 1 |

A program is `inconclusive` more often on random programs because many of them leave jobs unanswered, or have a contract where the answers cross.
`test/broker-table.ts` prints this table; its programs are in `test/broker-table.jsonl`.

**After the approval.** (1) The broker sends the next message of a key that it gave up on, also while the component still works on it. (2) The end of a message
with no answer to its last delivery is still to come, so its state is no deadlock and not at rest.
(3) A new message is to come only where the port has a place, and under no key of a message that the broker keeps. (4) With reads, a state is checked before the reads in it, as `viz run` does.
Each kind that turns, against the approved results:

| Program (`dead_letter 1`, unless it says another) | Approved | Now | By |
|---|---|---|---|
| an answer in a later step; `for each k: jobs[k]?Job(b) precedes each jobs[k]~DeadLetter(b)` | proved | violation, 6 steps | 1 |
| a component per key that never answers, no property; or `goal: reach jobs~DeadLetter` | deadlock, 2 steps | proved | 2 |
| the same; `after jobs?Job respond jobs~DeadLetter` | obligation, 2 steps | proved | 2 |
| the same; `after jobs?Job respond jobs!Ack` | obligation, 2 steps | obligation, 3 steps | 2 |
| the same; `never jobs~DeadLetter` | internal error (deadlock, with time) | violation, 3 steps | 2 |
| a component of all the keys that never answers, `max 1`; `redeliver` alone, or `dead_letter 2` | proved | deadlock, 2 steps | 3 |
| the same with `dead_letter 2`; `never jobs~DeadLetter` | violation, 5 steps | deadlock, 2 steps | 3 |
| the same; `for each k: after jobs[k]?Job respond jobs[k]!Ack or jobs[k]!Nack` | obligation, 2 steps | deadlock, 2 steps (both hold) | 3 |
| no broker, a `read N`, a component that never answers; `after cli?Go never cli@N` | violation of the property, 3 steps | deadlock, 2 steps | 4 |
| the same, with `after cli?Go respond cli!Ack` too | violation of the property, 3 steps | obligation, 2 steps | 4 |
| the last two with a broker port, `redeliver` alone or `dead_letter 2` | internal error | deadlock or obligation, 2 steps | 4 |
| the same with `dead_letter 1`, per key; the property alone | internal error | violation of the property, 3 steps: by (2) the first state is no deadlock | 2 |
| a component per key that answers `Nack`, `redeliver` alone or `dead_letter 2`, and a second port whose client asked and waits | proved | deadlock, 5 steps | 3 |

With `dead_letter 2` a component per key that never answers is a deadlock as before. Of the 46 programs none turns. Of the 457, 43 turn (42 in the
native mode): 18 of them, in either mode, are a deadlock now, by (3), and more run out of their 4,000 states, since the search has more to look at.

(5) The key of a forgotten message is kept while the state has it (R6, R7; J5 in section 7). A goal, or a property, that only a job reaches which the broker does not send was
`proved`, or an internal error, on the approved version, and is `inconclusive` now. No program of the 503 is of that kind.
(6) With a `dup`, a late copy of a forgotten message comes also while the port has no place (R2), and where the component may send first nothing is forgotten (R1). No verdict changes by
it; the search has more states. By (5) and (6) 13 programs pass the limit of 4,000 states (12 in the native mode), and each has the result from before with a limit of 60,000. Of the 1,006 searches
813 have the same number of states. Of the programs without a `dup` 21 grow by more than a tenth: a queue worker of the benchmarks (`dead_letter 4`,
`max 2`) from 17,239 to 21,263, and the most a random one, from 1,161 to 2,017 (native). Of the 114 with a `dup` 43 do, most of them to some times as many, and one from 1,373 to 35,253 (with the limit of 60,000); J7 has how to have that back. For (5), on two programs
with `wk` left out of the states, the set of them is the one from before.

(7) Rule 9 (an `Ack` of a later step may come after the time of the last delivery), against the version before it: 1,124 programs with a broker port (of the examples, the tests and the benchmarks, of this note, and random ones), in both modes. No verdict of these is another one where both searches end; the program above, written for it, has another one.
In 14 programs a search has another number of states or another counterexample. Three counterexamples are shorter. The cost is where a dead letter is seen, the worker answers later, and the port has no `loss`: messages with a lost `Ack` wait there now. The most is a random one, from 2,291 to
20,567 states (native: 1,378 to 5,970), which passes the limit of 4,000 and has the same result with a greater one. The new assumption (A11) is listed with 124 results `proved` (native: 134).

(8) Rules 9 to 11 for each delivery, with or without `dead_letter`, where before rule 9 was for the `Ack` of the last one alone: 1,136 programs with a broker port (of the examples, the tests and the benchmarks, of this note, and random ones), in both modes, and 859 of them also in the search that forgets nothing, against the version before.
One has another verdict, `proved` before and a violation now: a worker that answers in a later step, and the order of its `Ack` and of the refusals after it (the program is of this note). No other verdict, kind of violation, property, assumption or counterexample is another one, step by step. Three searches of random programs pass the limit of 4,000 states (or of 2,000, where nothing is forgotten), and
with a higher one each has the result from before: 1,693 states are 2,336, 2,150 are 6,858, and 3,647 are 8,353 (native; 3,711 are 8,420 in the reference). Where both searches end, the random programs have 1.1% more states, and those of the examples and tests 1.0%; the most is from 95 to 415. A message with a lost `Ack` is another state than one without, and it waits in the ports without `dead_letter` too.
Four programs were written for the new rules (`test/broker-ledger-programs.ts`, "the late Ack comes after all" and the two after it): `proved` before, and violations now that `viz run` plays.

(9) What is to come once the time of a late `Ack` ended ("Is anything to come?"), against the version that counted each such `Ack` as taken: the same 1,136 programs, in both modes, and those with `dead_letter` also in the search that forgets nothing. No verdict, counterexample or number of states is another one.
A worker that waits for the client's message after its `Ack`, and rejects the job when it comes again, was `proved` and is a deadlock now; programs of this kind were written for it ("a broker that never takes the late Ack" and those after it, and `ANSWERS`). `viz run` plays each.
And A11 is listed for each port where a step can answer `Ack` at once, not for those with `dead_letter` alone: with 166 of the 242 results `proved` of these programs, before 127 (native: 177 of 259, before 136). Of the programs of the tests three have it that did not. No verdict changes by that.

## 6. What the proof assumes of the adapter

`viz check` lists these with `proved`, in `assumes`: they are for whoever writes the adapter between the broker and the component.
- **A1, `broker_places`.** The adapter takes from the broker no more messages than the port has places for. Else a message could
  be refused for want of a place, and the broker would count a delivery that the component never saw.
- **A5, `one_state_per_key`.** Every delivery of a message meets the state that the deliveries before it left: with several
  instances of the component, they share the state of a key, or a key always goes to the same one.
- **A6, `dead_letter_reported`** (with `dead_letter`). The adapter reports each message that the broker gave up. The event
  `p~DeadLetter` is that report, so it can come later than the last `Nack`, and the runtime learns of it in no other way.
  It can come later than an `Ack` too: the broker gives the message up, the component, which does not know, sends its `Ack`, and then the report comes. 9.4 says what a proof
  covers of such a run.
- **A11, `answer_in_time`.** An `Ack` sent in the step that takes a delivery reaches the broker before that delivery's time ends. The time counts from the broker's send: the hand-over, deferrals, the step, its commit, the
  transport, retries and restarts are all in it. The answer to one delivery does not end the time of another: the adapter names the delivery in each answer, and a broker does not take an answer that names an earlier one as the answer to the last.
  With `dead_letter`, if it is false, a message that was done is given up, and a dead letter comes that the proof excludes.
  With `redeliver` alone, or before the last delivery, two more things can happen that a proof excludes: the broker takes the `Ack` while the component has the message again, and the next message of the key comes (as in rule 10); or it refuses the `Ack` each time, and the client's next message never comes (a deadlock). `loss any` covers the second, and not the first: an `Ack` that is lost is not taken afterwards.
  This is so for each delivery, not only the last: an `Ack` sent with `nk < N` that
  comes too late leaves the message at the broker, which sends it again. A component that refuses it then has a dead letter after its `Ack` (`Ack`, then `Nack`, with `dead_letter 2`), and `never p~DeadLetter` is proved of it.
  The runtime tells the breach only for the last delivery, for now: when an `Ack` sent in the step of an earlier delivery stays open or settles `unknown`, and a later delivery has a `Nack`, the dead letter comes and no breach is told.
  It is listed for a port where a handler of one of its messages can send `Ack` there
  (of a component that is not of the language nothing is known, so it is listed), with any budget of `loss` and `dup`. It was first listed with `dead_letter` alone, and not with `loss any`; four programs whose proof rests on it, and did not say so, are in `test/broker-ledger-programs.ts` ("answer_in_time: ...").

That the broker keeps to its declaration is the assumption of docs/spec.md's table.

## 7. Open items

- **J10, the `dedup` record left out of a kind, on a port with a `dup`.** Lemma D is for ports without one. With a `dup` the three changes of `kindText` in `BROKER_ACCEPTED` are tested and not proved: 1,842 programs, with and without a `dup`, and no verdict differs. The checker
  keeps the record in the text and needs neither. Solution: the lemma with the copies in it, or a program that tells the difference, which then is a gate.
- **J1, the time of a second search.** It keeps every waiting message, so its states grow, and the limit of states does not bound
  its time by itself. A trace with a key of `wk` (R7) needs this search too, so a goal that only such a trace reaches may
  be `inconclusive`. Solutions: (a) a limit of the waiting messages that raises itself, with the result `inconclusive` past it;
  (b) a faster canonical form for many alike. Recommended: (b), then (a).
- **J2, a message with an instant or a value of a timeline** (a field of type `time` or of a `timeline`), or with a key that is
  not opaque: closed by R0 for the instant and the value, and there is no such key (`type.key_not_opaque`). One case is left: a
  second search forgets nothing, so where late messages wait without end it ends at the limit of states, for example for a goal
  with time that is reached only through a return. Solutions: (a) try the trace of such a goal with `viz run`, as that of a violation;
  (b) let the second search keep at most W waiting messages, W = 1, 2 and so on. Recommended: (a), then (b).
  The search may also have more states than one that keeps such messages: up to about three times as many on random programs that
  both decide. So at a tight limit a result may become `limit.state_budget`: at a limit of 200 states, 11 of 2,003 random programs lost
  their result and 327 got one.
- **J3, answers that a message of the broker may cross** (Lemma C's hypothesis). There is no bound of the conversations, and the
  search may not end. 0.1 cut such runs without a word. Solutions: (a) treat a conversation whose component's part is over, with
  an answer on its way, as a kind, as R3 does the waiting ones; (b) stop at the bound and say so, with a code of its own.
  Recommended: (a). The native mode pays more for it than the reference: each state has more conversations (6 after 2,600 states of
  `generateReplies(410016)`, 8 after 9,600, 11 after 36,000), and it looks for the least of their orders in each. That program takes 0.6 s in the reference and
  11 s in the native mode for 8,000 states. With (a) the number of conversations has a bound, and so has that cost.
- **J4, layer C of item 3** (docs/design/item3-proof.md, section 7) was proved for the rules of F9 and is not built. Its proof has
  to be made again on the ledger before it is.
- **J6, a definite answer where a kept body names the key of a forgotten message** (what J5 leaves). R6 and R7 make the result `inconclusive` when only a job that the broker does not send reaches the
  goal, or breaks the property, and the second search does not end. Solutions: (a) without `dead_letter`, keep the message, and blank in it the names that nothing else in the
  state has; its return gives them any value again. A trial of about 25 lines gives `unreachable_goal` for the goal and `proved` for the property, each in 734 states, on the program of section 5 (5). But
  of 129 random programs 4 without `dead_letter` went from a result to `inconclusive`, and a goal that is reached took 6,187 states and not 1,798; (b) the same only in the second search, in the place
  of the one that keeps everything, so that a program with a result today keeps it. Recommended: (b), after (a) is proved. To prove: that a run of `E` and one of the blanked search are the same up to the blanked names, in
  both directions, and that the chain of the names in kept bodies has a bound.
- **J7, the states of a port with a `dup`.** The search has each late copy of a forgotten message as a step of its own (R2), also where another order of the same events does without it. The rule
  before had fewer states, and no such steps. Measured, on random walks of `viz run` over 6,602 programs: at 94 places the rule before had no step for the one of `viz run`, of three kinds: a late copy while another message has the
  place (90), a copy after the last `Nack` was taken (3), and a return that the queue counts and the copy it is (1). At each of the 94 the rule before has another run with the same events and the same component,
  monitors and goals at that place. So no wrong `proved` is known of it; that the runs go on alike from there is not measured, and is what is to be proved. Solutions: (a) Lemma S by order, as Lemma C does, on the
  three kinds: the message that has the place can go on its way after the copy, since its sending has no event. Then the rule before, with its states, is right; (b) offer the copy as its own step only while the port has no
  place, which still needs a proof for the other two kinds. Recommended: (a). It has to say what the queue counts, what of a message that was given up is still on its way, and what the `dedup` record answers.
- **J8, seven changes of `src/run/step.ts` that no gate sees** (section 8; `BROKER_ACCEPTED` in `test/differential/sweep-accepted.ts` has their names, as "not held"). Each takes an action from the search, so if the
  action is needed a proof could miss a run; if it is not, the code can be simpler. No wrong result is known of any. For each family, what settles it:
  - *A late copy of a message forgotten whole* (5: the conditions of `resend` in `backs`). A proof: Lemma S by order, J7 (a): the same events come from a new message, or from one sent again. Then these steps can go,
    and the search has fewer states. A program: a run of `viz run` that ends on such a copy and that `follow` does not find; none in 800 random programs with a `dup`.
  - *Lemma T not with time* (1: `this.timed` in `settleFirst`). A proof: taking an answer reads and starts no clock, and no state is quiet, or late for a `respond … within`, only because the answer is still on its way.
    Then the condition goes. A program: with time, a violation that is reached only while an answer waits.
  - *A name that only places of another type have* (1: `wk` in `unwatched`). A proof: Lemma U for a return, that such a key and a new one give the same runs up to the names. A program: two opaque types, and a rule that
    compares a returned key with a name of the other type; the types refuse to compare them, so a proof is the more likely.
  Recommended: J7 (a) first, since it settles five and makes the search smaller; then the two of one change.
  (Where the answers cross, the search has no bound: that is now held by a test of the bound itself, `bounds` in `test/broker-gates.ts`, for each contract of a small family. Whether a program needs it is open
  with J3: 474 random programs of such contracts give the same with the bound and without, where both end.)
- **F9'-5, a redelivery over HTTP that has the id of a request on record.** The adapters tell a client's retry by its
  `Idempotency-Key` (in durable mode, by its `Message-Id` too), and answer it from what they answered first. A redelivery has both
  ids of the message, so it is answered from the record after a `Nack` that the broker took: the handler does not run, no reply is
  sent, and the job is never worked on again while the record is there. Seen on a worker that answers `Nack`, the same `Job` sent
  twice, 400 ms apart: `serveHttp` with `Idempotency-Key`, and `serveDurable` with any of the two headers, with and without
  `dedup`, answer "received" twice and send one `Nack`; `serveHttp` with `Message-Id` alone sends two. The gap is older than F9'.
  No step differs from the model's; what is lost is progress. Section 9 has the rule that closes it. Until then a broker behind
  these adapters has to give each delivery an id of its own, which on a port with `dedup` runs the handler again.
- **F9'-12, two mutations of `test/honest-peers.ts` that no walk showed: closed with the runtime's part.** *W1* (a bounded side forgets a
  redelivery too early) changed `PeerSide.rd.end`, which no rule reads any more (9.4), so it is gone. *W3* (the runs start again before they take the last message)
  has a contract now, the last but one in `WRITTEN`: the message that ends the conversation takes a client that crossed it to another state, not a final one, and the wrong order then keeps a run that
  leaves the component no room. The test did not see it, since its own runs kept a peer of a forgotten conversation where it was, as well as at the start; they follow `tidy` now. A third one, *R2* (the peer
  of a closed conversation does not start again in `cfg`), was shown by a dead letter that the runtime was not told of. Now it is told, and the rule was
  shown to add nothing, so it was removed (durable-l0.md, section 3, "The start again").

**Closed by the ledger:** a contract that takes a second message before the answer (F9'-8, section 1.2); the `N`-th delivery with
no reply (F9'-1, rule 7); an old copy of an `Ack` taken for the next message's (F9'-2, rule 8); the bound of the kept
conversations (F9'-3, section 3); a redelivery that crosses an `Ack` (F9'-4, rule 2); a component blamed for an answer after the
give-up (F9'-9, rule 7); another body after a `Nack` (F9'-10, rule 1); another message after a refused one (F9'-11, rule 3); a
dead letter that only the broker sees (F9'-6, A6).

**Closed after the approval: J5, a forgotten key that is still in the state** (J6 has what is left). A message A waits and is forgotten, and the body of another waiting message
has A's key. The search offered that key as the one of a new message, which the broker of `E` does not send while it has A. A goal that only such a step
reaches was `proved`, and a property that only such a step breaks ended in the internal error "viz run does not reproduce the counterexample". A `proved` of a
property was not affected (Lemma S). R6 keeps the key alone, and by R7 a message with it is a return, on a port without `dead_letter` too: the broker does send
A again there. The programs are in `test/broker-ledger-programs.ts` ("a key that only a body names" and those after it). Such a goal is now `inconclusive`
where the second search does not end, which is so when jobs can be refused without a limit.

## 8. Gates and mutations

- `test/f9-prime.ts`: a run for each rule of section 1, step by step; the table of section 5; and 17 mutations of the rules in
  `src/run/step.ts`, each of which fails a run that it names.
- `test/broker-model.ts` is a second model of the broker, written apart: it gives each message a number, and an answer has the
  number of its message. `test/broker-ledger.ts` compares the sequences of events of both on random programs of six contracts, and the
  states that each calls a deadlock: the model has its own statement of what is still to come.
- `test/broker-ledger.ts` also has: a program for each case of sections 3 and 4 (`test/broker-ledger-programs.ts`), in both modes,
  with each counterexample replayed by `viz run` as the user has it; the number of states told; the output with workers; random
  programs against the search that forgets nothing, takes nothing first and has no bound (where the two give two violations of one program, the counterexample that only the other gives must be a run of this search too, event by event); how many dead letters can follow a bell,
  with the bound of Lemma C and with none; walks of the search in which nothing returns, each step made by `viz run` too (Lemma X), on programs whose
  messages have keys in their bodies, and on programs whose messages have an instant or a value of a timeline (R0), with late deliveries; runs of `viz run`, each step made by the search too, with every return that fits (Lemma S), on the same programs and those of the broker's generators; the same with `viz run` as it is,
  which has none of the search's shortcuts: each of its steps, and each place where it rests, is matched by the search, by steps that take or lose an answer in between, so that a step which Lemmas C, S or T
  leave out by mistake is missed there (a run whose answers on their way give too many states is left, and the test counts those); one state in which `viz run` must have the actions that Lemma T leaves out; the second model again,
  on setups with more keys, bodies that name keys, `order none`, `reorder` and copies; of the messages alike that wait, as many come back as there are, and no more (R3); each dead letter as the runtime takes it (`letter`) against the
  step of the search; the runs of rules 9 to 11 (`ANSWERS` in `test/broker-gates.ts`), each with the answers that may be lost after it and the late `Ack`s that may still come; what comes back of the jobs that wait, with the mark and without it (`MARKS`); runs with what each step says of its message, which the texts of `viz run` read, and what is left on its way, each listed action made as a step (`WORDS`);
  what the search notes of the messages it forgot, and how many alike it keeps (`NOTES`); and 126 mutations of the rules R0 to R7 and 9 to 11 and of Lemmas C, N, Q, R, T and X. By default it runs every case that was the first to catch a mutant in the sweep below; `--long` has more random programs of the
  same kinds, and the few checks that take seconds and catch none alone.
- `test/brokers.ts` has the types, the properties and the counterexamples of a broker port, against the reference search.
  `test/brokers-native.ts` and `test/brokers-orbit.ts` have the native mode.

Random programs do not tell the bound of Lemma C from one less by themselves; the programs with a bell do. One mutation has no
effect that a program can show, and is not in the list: that the dead letter of a due message costs a `dup` when something stale
is on its way (that message may always come first).

**To run whole before the pull request**, by hand and on a machine that is free for them: `test/differential/sweep-rules.ts` and `test/differential/sweep-broker.ts`. Both write the same mutants of
`src/run/step.ts` (docs/design/item9-proof.md, 11.1). The programs of the first have no broker. The second runs the gates of `test/broker-ledger.ts` on each mutant that a broker's program reaches and the first
does not hold: caught there, or in its list. (A mutant that is neither fails the first sweep; and the second fails when its count of what those programs reach is not the one that the first checks, so none falls between the two.) One that no gate stops is compared with the source on each call that the gates make, by an instance that the mutant itself made, and gets a class: *no effect*; *cost* (only more actions: the search is larger); *loss*
(an action is missing, so a proof could miss a run); *other*. `BROKER_ACCEPTED` in `test/differential/sweep-accepted.ts` has the reason of each, and says of some that nothing holds them.

A mutant may also run past a limit: ten times what the source asks on the same program, 2,400 MB of the heap, or the limit of the states of a search. **The limit is no verdict.** The mutant is run on, on every case that reaches it, for a gate that says what is wrong;
with no such gate it is open, or in the list with its reason, and its line says how many cases the limit stopped. Nothing here is timed: the cases go in the order of what they ask (once a mutant met the limit, those of a million asks or less first), so with
one version of Node a verdict is the same on each machine. No case is left out, so the order can only change which gate is named first, and not whether one is: `--order SEED` runs them in another order, and what is caught must be the same.
*A step that does not end is no limit, and is caught* (docs/design/item9-proof.md, 11.1): it is counted by itself, against a hundred times the most that a step of the source asks on any case.

Each mutant that is reached has a verdict of one of the two sweeps: both write the names that they judged with `--judged FILE`, and `sweep-broker.ts --joined A,B,C,D` fails on a mutant of a broker's rules that is in no file, and counts those of other functions that only a broker's program reaches (held by their own tests: `ELSEWHERE`).

```
npx tsx packages/vizlang/test/differential/sweep-broker.ts --part 1/2
npx tsx packages/vizlang/test/differential/sweep-broker.ts --part 2/2
```

## 9. The runtime

**Status: written (second version), with one part open: the records of the resting conversations in durable mode (9.3, and R5 in 9.12).**
The code is `src/runtime/broker.ts` (the ledger), `src/runtime/index.ts`, `src/runtime/durable/index.ts` and the two HTTP adapters. The results marked
"shown" are from the design: programs run on a trial copy of the tree, or the checker; what is measured now is in 9.10. The owner approved the six recommendations of 9.11 on 2026-12-26; where the text below
follows one of them, it says so.

The first version had four faults in its rules, all shown by a run: a late `Nack` was counted against a later delivery; the adapter could
not tell which message an answer was for; an `Ack` that was only *sent* was read as taken; and a count without its broker's
number broke a proof. Most of what is new here comes from one principle: **every delivery and every answer says what it is
about, and only what has settled proves anything.**

### 9.1 What is missing

The runtime moves its state by the model's step function, but it runs three of the model's actions only: `deliver`, `timer` and
`timeout`. What the broker does is an action of its own in the model (`env_send`, `redeliver`, `env_receive`), and the runtime
has to run the broker's part of it when it *learns* of it. It learns from three things: a message that comes, a settlement, and
the report of a message that the broker has ended. Today it does so for none of them, so an instance never has `rd` or `nk`.

A delivery is a *request*: it may be refused, and then nothing has happened. A settlement and a report are *facts*: they are never
refused, since the broker has already done what they say (9.4).

### 9.2 What names a delivery, and what an answer says

**A delivery** has:

| | In process | Over HTTP | |
|---|---|---|---|
| the message's id | `id` | `Message-Id` | required on a port with `dead_letter`, 400 without it: nothing else tells a repeated report from a new one |
| the broker's count of its sends, from 1 | `delivery` | `Delivery-Count` | required on a port with `dead_letter` (9.11, point 1); an option with `redeliver` alone |
| the broker's identity of this one enqueue | `enqueued` | `Enqueue-Id` | an option. It differs when an operator sends an old message again |

**An answer** (`Ack`, `Nack`) names the delivery that it answers. `output` gets `answers: { id, enqueued, delivery, stale }`, and the POST
has the headers `Answers-Id`, `Answers-Enqueue`, `Answers-Delivery` and `Answers-Stale`. The runtime writes them in the step that sends
the answer, in the same commit, so an answer that is sent again after a restart has the same ones. `stale` says that the message was
over when the answer was made; one that becomes stale on its way is told by the id alone.

The adapter applies an answer to exactly that delivery, never to "the message that I hold of this key", and gives back what the broker said:

| What the broker said | `runtime.settle` | HTTP answer | What the runtime learns |
|---|---|---|---|
| it took it | `taken` | 200 | L5 |
| it does not have that message | `unknown` (new) | 200 with `{"outcome":"unknown"}` | the message is over at the broker, but not how: L5 |
| it still has the message and refuses the answer (an expired receipt) | `lost` | 410 | the answer changed nothing. The broker sends the message again, or gives it up |

Shown: with `dead_letter 1` and a slow worker, `j1` is reported, `j2` of the key is turned down, and the `Ack` that follows says
`{"id":"j1","delivery":1,"stale":true}`. An adapter that went by the key alone acknowledged `j2`, which was lost.

### 9.3 What is kept, for how long, and what it costs

On a port with `redeliver`, for each conversation:

| What | Where | Bound |
|---|---|---|
| `rd`, `nk`, the stale marks `g` and `gu` | the state, as the model's | one message for each key that the broker holds and has sent here |
| `kept`: the id and the enqueue of `rd`, one bit, that an answer to the last delivery has settled, the runtime's own number of the message, and a hash of its key, name and fields | a new field of the instance, `broker` | one for each `rd` |
| what an answer on its way answers | with the answer | the queues of the contract |
| `done`: ids that ended by an `Ack` that settled as taken | `broker` | 256 for each port of an instance, the oldest goes |
| `dead`: ids that ended in another way, each with how (`dead`, `presumed`, `replaced`, `dropped`), its last count, the hash, and for `presumed` whether another message of its key came since | `broker` | 256 of its own, so no number of `Ack`s pushes out a dead letter |
| the peer's side | `peer`, as today | as today |

The first version kept a list of the answers since the last delivery. It had no bound for a contract with `W ! Nack -> W`; the one bit is
enough.

*The runtime's own number.* Each message that is taken as new gets the next number of the instance, and an answer keeps the number of the message that it was made for. The names of 9.2 are not enough: two messages without an id
have the same names, and so have two enqueues of one id without `enqueued`. A late settlement of the first one's `Ack` ended the second, whose own `Ack` was then `stale` and never applied (shown, with no ids).

**Every way in which a message stays.** It has no bound of its own in the model (section 3), so each way needs its end:

| Why it is still there | What ends it |
|---|---|
| the broker has it: after a `Nack`, or before any answer | its next delivery, its report, or the next message of its key |
| the `Ack` has not settled | the settlement. The transport tries until the peer takes it or `attempts` is over. The next message of the key ends it too, where 9.4, L3, says that the broker took it |
| the `Ack` settled as `lost` though the broker took it (the answer to the last try was lost) | the next message of its key; else the operator |
| a contract timeout took the `Ack` off before it settled | the later settlement of that `Ack`: its name stays with `kept`, and it leaves the state's queue too (below) |
| the broker removed it: age, space, a purge | a report with that reason (9.5), the next message of its key, or the operator |
| the report never came | the next message of its key; else the operator |

*The state's queue after a contract timeout.* The model of a broker's port keeps the component's messages in its queue at a timeout, since they can still
reach the broker. The runtime took them out of flight and left them in the state. A message to send is read from the state's queue at the
place that the ids in flight say, so the next one went out as the old one: a worker that refused a job, timed out, and acknowledged the next delivery had a second
`Nack` sent for it (`f9-runtime.ts`, "9.3: what a contract timeout takes off"). The fault came with the model that keeps the conversation at a timeout, so no release has it. Now they leave the state's queue with
their ids: the state from which the model's broker took them, which is a run of the model for all but the `Ack` of the message that is kept. That one stays with `kept` until it settles,
and the state has at most fewer messages on their way than the model's, so no send finds less room. Two tests check after each move that the state's queue and the ids in flight are the same messages in the same
order: `peer-worlds.ts`, in every world of the runtime itself, and `f9-runtime.ts`, in process and stored, after a dead letter, a late report and a restart from the store too.

The operator's way is the report itself, with the reason `purged`. A list of the kept messages, with their age and count, is not there yet (R2 in 9.12).

**The cost.** Today each step copies all conversations: with 50 kept messages a job took 5.4 ms, with 200 it took 16.0 and with 600 it took 41.1
(shown). So a conversation *at rest* (the component's part is over, nothing on its way, only `rd` and `nk` left) is stored apart,
by key (`rest` of the ledger), and is put back into the state when an input for its key comes. *Lemma to prove and test:* a step on key `k` has the same result with and without the resting conversations
of other keys. The reasons: they hold no place (A1), have no timer, and no handler can read them. `test/durable-l0.ts` compares them on both sides at each
step, and `f9-runtime.ts` has a mutation for each direction (one left out of its own key's step, and one that stays in the state).

*In process* the cost is flat now. *In durable mode* it still grows, since the payload of an instance holds the resting conversations, and each commit
writes the payload whole. Measured by `scripts/bench-kept.ts`, a job and its `Ack`:

| | none kept | 300 | 600 |
|---|---|---|---|
| in process | 1.4 ms | 0.3 ms | 0.3 ms |
| durable | 11 ms | 77 ms | 137 ms |
| durable, with as many keys that are done (`Ack` taken) and none kept | | 31 ms | 37 ms |

The last row says that a part of it is older than brokers: the ids of the jobs that are done are in the payload too. About a third of the time is the reading of the
payload (`payloadOf`). Only the time of a step depends on this, and no result.

*What the number kept grows with:* the jobs that wait at the broker and were delivered here at least once: after a `Nack`, or after a delivery whose `Ack` came to
nothing, such as one with a lost lease. A job that ends with its `Ack` leaves none, and neither do jobs that the broker has not sent yet.
*What bounds it:* the broker sends each of them again, or gives it up after `N` sends, and each of these ends the wait. So the number is about the rate of refused jobs
times the time that the broker lets a refused job wait, and at most the length of the queue. A worker that refuses one job in a second, with a wait of 30 s, keeps about 30.
A worker whose every job is refused, since what it calls is down, keeps as many as it was sent in that time: there the cost is felt. The number is for one instance, so a `per`
component, or a queue shared out over several entities, divides it. The solutions are R5 in 9.12.

With an `Ack` settled as taken and nothing on its way, all of the conversation goes: 300 jobs with a key each, all with `Ack`, leave none.
An instance of a `per` component stays, as today (open item R4).

### 9.4 The rules

A message comes with the id `w` and the count `d`. "The same message" as `rd`: the same id, and the same enqueue where both have one.
Without an id (allowed with `redeliver` alone): the same name and fields.

- **L1, a new message** (no `rd`, and `w` is not in `done` or `dead`). `rd` is set, with `nk = min(d, N)`, or 1 without a count, and the
  message is delivered. This holds also where the step rejects it: the broker sent it and will send it again. A step that is not made
  (deferred, a violation, an error) sets nothing. `d > 1` is a hole (below).
- **L2, the same message as `rd`.** *With a greater count* it is a redelivery: `nk = min(d, N)`, and it is delivered as a copy (`d` in the
  model). *With a count that is not greater* it is no send of the broker: a retry of the request, or a copy that the network made. With a
  `dup` budget it is delivered as a copy; without, no step is made and the answer is the first one's. `nk` does not move in either
  case. *Without a count* each arrival is a redelivery.
- **L3, another message while there is an `rd`.** The broker holds the old one no more, or breaks its declaration. What has *settled* decides:

| What is known of the old message | What happens |
|---|---|
| an `Ack` for it is not settled, and the broker may have given it up (`nk = N`, or the port has `loss`) | both ends are possible. The new message waits: `deferred` (503), nothing stored. It is taken once the `Ack` settles, or the report comes |
| an `Ack` for it is not settled, `nk < N`, no `loss` | the broker cannot have given it up: it ended as `presumed`, and the `Ack` is taken off as today, with its try ended. Then L1 |
| no `Ack`, or only ones settled as `lost`; the sends that did not come (`N` less the last count) fit the `loss` that is left | it was given up, and those sends are taken off `loss`. The event `p~DeadLetter` is made now, *before* the new message, marked `inferred`; a report that comes later is `told`. Then L1 (9.11, point 2) |
| no `Ack`, or only ones settled as `lost`; they do not fit, or no `dead_letter` | the broker removed it, or holds two messages of one key. No event; a breach that names the key, the old id, `nk`, `N` and what was not settled. It ended as `replaced`, then L1 |

  In the second row the `Ack` that is taken off is the first one of the old message, with what was sent before it; a later one, to a redelivery, stays until it settles. The
  peer's side cannot show this alone, since the start of a conversation has places with an earlier `Ack` still to come. So the ledger says it, and only where it knows it: on an
  ordered port without `loss` or `dup`, with an id on both messages, and where the new one was never over. Without an id it may be a redelivery that left before the `Ack` came; and
  after a timeout of the broker's side, one of a message that is over can come after the next message. Two wider versions were tried, and `peer-worlds.ts` refused both:
  - *no message is on its way when a conversation starts*, for any ordered port of a broker without budgets. Refused on `broker, no ids` with `S0 ? A0 -> S1, S1 ! X0 -> S0`: the redelivery of A0 leaves, the `Ack` is taken
    and settles, and the redelivery comes. It opens a conversation, and its broker sent it from S1;
  - *the row for each new id, one that was over too.* Refused on `broker` with `S0 ? A0 -> S1, S1 ! X0 -> S2, S1 ! X1 -> S2, S2 ? A0 -> S1` and a timeout of the broker in S2: after the timeout the next message comes before the
    redelivery of the old one, which is then taken for one sent again (9.6) and would take off the `Ack` of the next message.

  Where a condition is not met, the `Ack` stays on its way until its transport settles it, or until a later message shows its receipt by the peer's side. That can cost room, or a refusal of the component's next send, never a receipt that is not there.

  The third row does not ask whether the component still works on the old message. If it does, the contract rejects the new one, as in the
  model (rule 7), and that one waits as the new `rd`: it comes again, or is given up without having been received.
- **L4, a message that is over.** *In `done`:* the broker took its `Ack`. With a `dup` budget it is delivered with the stale mark, as the
  model does. Without one, no step is made: the answer is 200 `ignored`, reason `acknowledged`, on which the adapter
  acknowledges that delivery at the broker. (The first version ran the job again, three times in the reader's program, with no breach.)
  *In `dead`:* see 9.6, a message sent again.

  *When such a send is a breach.* An earlier text said: when its count is greater than the last. That told a breach of a sound broker, in
  a walk of `durable-l0.ts` (`inline/broker-crossing-on`): send 1 is taken, its `Ack` is on its way, the broker's time is over and send 2 leaves, the
  broker takes the `Ack`, the runtime learns so, and send 2 arrives. The model has no such send without a `dup`: rule 2 lets its broker send
  only when nothing of the conversation is on its way. (An earlier text said that it has this run. It has one with the send before the `Ack`, where a later step sent the `Ack`.) No step is made of send 2, so the events are those of the run without it, which the model has. A broker has
  one such send and no more: the next one leaves only after the port's queue has no other send of the message, and a broker that took the `Ack` makes none.
  So with `D`, the count of the last delivery that came before the `Ack` settled, a send with the count `d` is a breach, `acknowledged_again`,
  when the `d - D - 1` sends between them are more than the `loss` that the port has left. They are not taken off that budget, since no step is made.
  Not told, then:
  - *one false send:* a broker that took the `Ack` and sends the message once more, with the count `D + 1`, looks as the crossing one does. It is told at its next
    send, `D + 2`; if it makes none, never. With `loss L` it is told at `D + 2 + L` at the latest, and with `loss any` never;
  - *a count that stands still:* each send with the count `D + 1`, or with one that came before, is taken for that delivery handed over again, however often it comes;
  - *a send without a count,* on a port without `dead_letter`, and each one on a port with `dup`, whose network makes copies;
  - *more than one of these, for ever:* the budget is not charged, so with `loss L` each message can come once more after its `Ack` with any count up to `D + 1 + L`, and none is told. To charge it would tell a breach of a
    sound broker: the send that crossed the `Ack` may be the first one after `D`, and what looks like lost sends are then none that the runtime can count. An answer settled as `lost` spends nothing either, so more `Ack`s and `Nack`s
    than `L` can be lost with no word;
  - what comes when the message has left `done` (256 later ones, R1): it is taken for a new message, and a count above 1 for a hole.

  None of these runs the job again, but the last one and those of a port with `dup`: the answer is `ignored`, and the adapter acknowledges the send. So what is lost is the word to
  the host that its broker does not keep its rules, and no guarantee of the proof.
- **L5, a settlement** of an answer to delivery `a` of message `w`. If `w` is not `rd`, or the answer is stale, it changes nothing here.
  - `Ack`, `taken`: the message is over (the model's `gone`), in `done`.
  - `Ack`, `unknown`: the message is over as `presumed`. Mostly the broker took an earlier try of the same `Ack`. A report that still
    comes is believed, until another message of the key has come (9.5).
  - `Nack`, `taken` or `unknown`, **with `a = N`**: only the dead letter is left; `nk = N + 1`, and what is on its way is stale.
  - `Nack`, `unknown`, with `a = N`, while an `Ack` of the same message has not settled: nothing. The broker may have taken that `Ack`, and its settlement says so. The first text ended the message here, and the next one of the key
    made a dead letter of a job that had its `Ack` (shown, with `N = 2` and `loss 1`).
  - `Nack` with `a < N`: nothing. The comparison is with the delivery that the answer names and not with `nk`: a second delivery
    may have come before the first `Nack` settled.
  - `lost`: nothing. The broker may send it again. On a port with neither `loss` nor `dup` a refused `Ack` is a breach: the model's broker takes
    every `Ack` that arrives.
  - The earlier messages of an ordered queue leave it with this one, in order. An earlier `Ack` ends nothing by that: it waits, with its name, for its own settlement, which can be that it was refused. The first text took it for taken, and the job
    whose `Ack` was refused after a later `Nack` had settled was not run again (shown). So a host settles each `Ack`; one that it never settles keeps the message until its next delivery is answered, its report, or the next message of the key.
- **L6, the report** (9.5): the model's `redeliver` past `N`, which makes the event and ends the message.
- **A contract timeout** of the component leaves `rd` and `nk`, as in the model.
- **A hole:** a count greater than the last by more than one, or a first count above 1. The broker made sends that reached no step. Each is
  the model's `redeliver` and `lose`, and it spends the port's `loss` budget; past the budget it is a breach at that delivery (9.11, point 1).
  A message that was in `dead` starts from the count it comes with, and has no hole there.

**Shown on the trial:**

| Case | First version | Now |
|---|---|---|
| N = 2; the `Nack` of delivery 1 settles after delivery 2 came, then the `Ack` | kept for good (300 of 300 jobs) | nothing left, `j1` in `done` |
| the same, and only the `Ack` settles | kept for good | nothing left |
| N = 2; `Ack` of 1 lost, `Nack` of 2 taken, then `j2` | ended as acknowledged; the report ignored | ended as given up |
| N = 1; the `Ack` not settled, then `j2` | ended as acknowledged | `j2` waits; it is taken after the settlement, or after the report |
| N = 1; given up, sent again by an operator, given up again | second dead letter ignored | two events, one each |

**Why the new message waits (L3, first row).** The second reader proposed to take the old one as acknowledged when its `Ack` is sent and
not settled as lost. That leaves a later report with no right answer: if it is dropped, a dead letter is lost; if the event is made
then, it comes after the new message. The second is shown to break a proof. For the port's property `jobs[k]?Job(b) precedes each
jobs[k]~DeadLetter(b)`, proved for a worker that answers in the step (33 states), the trace `Job(b1)`, `~DeadLetter(b1)`, `Job(b2)` holds, and `Job(b1)`, `Job(b2)`,
`~DeadLetter(b1)` violates it. So the runtime has to know before it takes the new message. The wait has an end: the settlement, or the
end of its tries. It costs the new message a delivery at the broker if its adapter does not hand over the same delivery again, so 9.7 asks
the adapter to settle an `Ack` before it takes the next message of the key; then the row is met only after a crash.

**The peer's side** (durable-l0.md, section 3) needs three changes, each with a difference that shows it:
- *The end of the component's part.* On a broker's port a conversation that is back at its initial state is closed. `peerPoints`
  has to count it as closed too, or the start of the next side has no place for the broker.
- *A stale answer* moves the broker or not, from the moment it is stale and not only when it settles: both places are kept.
- *The end by L5's last `Nack` or by L6* adds the place "at the start" to `cfg` and to `fol`, and what is on its way becomes stale. The place
  where the component's mirror stands is kept, since the component is told nothing.

The second was wrong in the first trial, and `honest-peers.ts` showed it as soon as its broker made reports (written seed 558, and seed 23):
an honest broker was told that no configuration held it. `PeerSide.rd.end` is read by no rule and goes.

**Why this is right.** Theorem L0 is extended by `rd`, `nk`, `g` and `gu`. The state after each input is that of a run of the model
which has made these actions before it:

| Input | Actions of the model |
|---|---|
| L1 | `env_send`, `deliver`; for a hole, `env_send`, `lose`, then `redeliver`, and `lose` for each send but the last |
| L2 | `redeliver`, `deliver`; for each send of a hole `redeliver`, `lose`; a copy: `dup`'s |
| L3, `presumed` | `env_receive` of the `Ack`, then L1's |
| L3, inferred | L6's, then L1's |
| L4 with `dup` | `deliver` of a copy that `dup` made before the end |
| L5 | `env_receive`; `lose` for one that is lost |
| L6 | `env_receive` of the last `Nack` if it is on its way, or `lose` of it; then `redeliver` past `N` |

**A dead letter after an `Ack`.** The broker gives a message up while its `Ack` is on the way, or before the component sends it, and the report comes after. The trace is then `!Ack`, `~DeadLetter`. For an `Ack` of a later step than that of the delivery it is a run
of the model, by rule 9: `lose` of the `Ack`, then L6's. For an `Ack` of the step that took the last delivery it is one only with a `loss` or a `dup` left; else A11 says that it does not happen. When it does, the event is true, it is made once, and a property that it breaks is told as
every dead letter that breaks one.

*A smaller one, of the counts.* The model compares `nk` with `N` when it takes a `Nack`, and L5 the delivery that the `Nack` names. With `N = 2`, where delivery 2 was rejected by the contract while the answer to delivery 1 was still to come, the model's broker is at its last
`Nack` and the runtime waits for the report. The event and what follows it are the same, since no send is left; until then the runtime's `nk` is `N` where the model has `N + 1`.

Two relations are not equalities, and the test has to say so. (a) The model sets `rd` and `nk` at the send and the runtime at the
arrival, so the model's `nk` is the greater one while a send is on its way or was lost. (b) An answer that the model's broker took
and the transport has not settled is still on its way in the runtime (the set `G` of durable-l0.md). The states are compared after the
settlements of `G` are applied to the runtime's. After a breach the hypotheses are false: the runtime goes on from the model state
that the table names, and the theorem says nothing of what came before.

### 9.5 The report

The adapter reports each message that the broker ended without an `Ack`, with all that a delivery has and a **reason**: `limit` (given up after
`N` sends; the default), `expired`, `purged` or `rejected`. A consumer of the dead-letter queue has these: it hands on what it gets.

- In process: `runtime.deadLetter(entity, port, msg, values, { id, enqueued, delivery, key, sender, reason })`.
- `serveHttp` and `serveDurable`: `POST /v0/{entity}/{port}/{Msg}/~DeadLetter`, with the headers and the body of the delivery, and `Reason`
  (`~` cannot be in the name of a message). It passes the same checks as a delivery, `authenticate` included.

It is an input of the instance like any other: one at a time with the others, with its own reading of the clock. No handler runs and
nothing is sent. With the reason `limit` the event `p~DeadLetter(fields)` goes to the monitors, to the trace and to the answer. The report is
compared with `rd` first and with `dead` and `done` after:

| The report | Answer | What happens |
|---|---|---|
| in time: `rd` is this message, and nothing is on its way | 200 `dead_letter`, with the event | L6 |
| while an answer is on its way, `Ack` or `Nack` | the same | L6. The answer goes on, stale; its settlement changes nothing |
| the component is still in the conversation | the same | L6. The component stays there, and its next answer is stale |
| early: fewer than `N` sends are known | the same | L6. The missing sends are a hole: they spend `loss`, and past it a breach |
| of a message that never came | the same, with the report's fields | the event, and the id goes into `dead`. All its sends are a hole |
| repeated, or after an event that was inferred (`dead`) | 200 `ignored`, reason `told` | nothing, or the notice `dead_letter_again` (9.6) |
| of a message that ended as `presumed`, with no other message of its key since | 200 `dead_letter` | the event |
| of one that ended as `presumed`, after another message of its key | 200 `ignored`, reason `acknowledged` | no event, since no run of the model has it there. A sound broker can do this, so it is a stored notice, `dead_letter_after_ack`, with the message's fields. Where the message cannot have been given up (its other sends are more than the `loss` left) it is the breach `broker_sends_lost` |
| with the id of a message that has another key, name or fields | as one of a message that never came | a breach, `message_id_reused` |
| of a message that ended as `replaced` | the same | the event, and no second breach |
| false: the broker took the `Ack` (`done`) | 200 `ignored`, reason `acknowledged` | no event, and a breach |
| with the reason `expired`, `purged` or `rejected` | 200 `ended` | no event; the message is over. On which ports, and whether it is a breach: 9.11, point 3 |
| on a port without `dead_letter` and with the reason `limit`; of an unknown message name; without an id; with other fields than the message of that id | 400 | nothing |

**A report that violates a property** is stored all the same. The first version answered 500 and stored nothing: the broker's queue then
repeats the report for ever, and a key whose next message rests on it is blocked. So the event is made, the message is over, and the
answer is 200 `dead_letter` with `violated: [names]`; `onViolation` is told. Durable, the violation is stored in the same commit and told once that is made, again after a restart if the run stopped before it could note that it told it, so at least once, as a breach is, and with the same `id` each time; a host without `onViolation` gets a notice, and nothing is kept. *What is stored:* the state after the event, but
for the monitor of each violated property, which stays **as it was before the event**; the other monitors and the goals move. Shown, with
`always count(jobs~DeadLetter) bound 9 <= 1`: if the monitor moves, each later step of the instance is a violation, also the arrival
of an ordinary job, so the instance is dead; if it stays, the later jobs are taken, and a third dead letter is told as a new violation.
With `at_most` both give the same. What is given up: the account of that property leaves out the event that broke it, which its message has to
say. `observe` gives the first violated name only today, and has to give all. A delivery that violates a property is refused with 500, as today.
The same holds for the inferred event of L3: the violation is told, and the new message is judged by itself.

**Between the `Nack` and the report a restart can come.** *Durable:* the settlement of the last `Nack` and the report are each a
commit of their own, and the state has `rd`, `nk`, `done` and `dead`. So a run that stops
- before the settlement's commit hands the `Nack` over again, with the same name, and the adapter answers `unknown` if the broker had it;
- between the two takes the report as if nothing had happened;
- after the report's commit and before its answer gives `told` to the report sent again. The event is made once.

*In memory:* a restart loses the instance, as it does today, also the state that the deliveries before it made (A5). The report is
then of a message that never came: the event is made, with its fields, and the breach says what is missing.

### 9.6 A message that is sent again by an operator

A dead message can be moved back to its queue. Some brokers keep its id then. The first version took it for a late copy: the handler ran, nothing
was kept, and its second dead letter was ignored (shown).

- *With `enqueued`* there is no doubt: a new enqueue is a new message, and `done` and `dead` are read by id and enqueue.
- *Without it*, on a port without `dup`, an id that ended without an `Ack` (`dead`, `replaced`, `dropped`) and comes again **is a new message, at any count**: its first sends may have been lost. The duty of 9.7 makes that right: the adapter sends nothing of a key while a
  request of it has no answer, so no retry of an earlier request can still come. An id in `done` is a late copy (L4).
- *Of a message that is held*, with the last count `D` (the operator sent it again before its report), a send with a smaller count is a new message too, by the same duty. The one that was held is over as L3 says: given up, or the new one waits for its `Ack`. The same count again is a retry.
- *Of a message that is `presumed`*, with the last count `D`, a send with the count `n` is
  - `n < D`: a new message, since no retry and no redelivery has a smaller count;
  - `n >= D`: 200 `ignored`, `acknowledged`: it is a retry, or the send that crossed the `Ack`. It can also be a new enqueue where the message can have been given up and the sends that did not come fit the `loss` that is left: `N - D` of the first enqueue, and of the new one `n - 1`, less one where `n > D`, since its send with the count `D`
    may have come and been answered as a retry. The runtime cannot tell which, does not run it, and
    says so: the notice `message_not_run`;
  - without a count, which only a port without `dead_letter` allows: 200 `ignored`, `acknowledged`, with no notice. Its broker gives nothing up, so there is no new enqueue of a message that is not done.
- *On a port with `dup`* the network can bring a copy at any time, and the duty does not help. A message in `dead` that comes again runs as a copy, with the stale mark: no job is lost, no second event is made, and the notice `message_run_as_copy` says that if it was a new enqueue, its
  dead letter will not be told. A request that the adapter gave up waiting for, and that arrives after its retry was answered, is such a copy, and has to be counted in `dup`. `reorder` alone changes nothing here: the broker sends a message again only when no other send of it is on its way.

*A second report of a dead message* is a repeated one, or that of a new enqueue whose sends were all lost. The answer is `told` and no event is made, since a second one could be false. Where the report does not name its enqueue and `N` lost sends fit the `loss` that is left, the notice `dead_letter_again` says so, once for an id. The first
report after a dead letter that was inferred gives none: it is the report of that one.

*A notice* is no breach, since a sound broker can be behind it. It is stored in the commit of the step, and told at least once, by `onNotice`, or on the standard error where the host has none.

*One id for two messages.* An id that comes with another key, name or fields than it had is the breach `message_id_reused`, and the message is taken as a new one. It was answered as a copy before, so a job was lost with no word.

Alternatives: (a) ask for `enqueued` always: not every broker has it; (b) take it for a copy: a message is lost in silence; (c) this. What (c)
gives up: an adapter that does not keep the duty has a job run once more. Doing a job twice is what the broker's contract already allows, and losing one is not. So (c).

Over HTTP the record of answers must not hide such a message: an id in `dead` goes to the step under the same rule, and not to the record.

### 9.7 The adapter, duty by duty

**What it calls.**

| When | Call | What the answer means |
|---|---|---|
| the broker hands it a message | `receive`, or `POST /v0/{entity}/{port}/{Msg}`, with what 9.2 names | 200, 409: the delivery came, and an answer follows by itself (200) or not (409). 200 `ignored`, `acknowledged`: acknowledge it at the broker. 503, 429 or no answer: it did not come; hand over the *same* delivery again, with the same count. 500: the step was refused |
| the component sends `Ack` or `Nack` | (it gets it: `output`, or a POST) | apply it to the delivery that it names, and give back what the broker said (9.2). Do so before the next message of the key is taken |
| the broker ended a message without an `Ack` | `deadLetter`, or the path of 9.5 | 200: take it off the dead-letter queue. 5xx: report it again |
| it wants more messages | `GET /v0/{entity}/{port}/~places`, or `runtime.places` | how many it may ask for, below |

**What it owes, and what the runtime does when it does not.**

| Duty | What the adapter does | When it is broken | The runtime |
|---|---|---|---|
| A1 `broker_places` | asks the broker for no more messages than there are free places | a message comes that needs a place, and there is none | does not take it: outcome `refused` (429), breach `broker_places`. No event: the model has no `p~Refused` on such a port, and a property on it is proved. Neither `rd` nor `nk` moves |
| A5 `one_state_per_key` | sends every delivery of a key to the same instance, or shares its state (`serveDurable` with one store) | a delivery whose count shows that others went elsewhere | sees a hole, and treats it as one: it cannot tell a send that was lost from one that went to another instance |
| A6 `dead_letter_reported` | reports each message given up | another message of the key comes with no report | L3. A report that never comes, of a key with no later message, cannot be seen (R2) |
| new, 9.11 point 1 | gives the id and the broker's count | none is given | 400, nothing is taken |
| new, one request of a key at a time | while a request of a key has no answer, sends nothing further of that key: no later delivery, no next message, no report. It hands over the same one until it is answered | an old request comes after its message was given up | takes it for a new enqueue: the job runs again, and can have a second dead letter |
| new, an answer is applied to exactly the delivery that it names | asks the broker for that message and that delivery, and says `unknown` where it is not there | an `Ack` that is sent again, since its reply was lost, acknowledges the next message of the key, which is lost | **cannot see it.** So the adapter's author checks it (below) |

*The check of the last duty*, for the adapter's author, against the real broker: put two messages of one key on the queue, let the first be delivered, and send its `Ack` twice, with the same `Answers-Id` and `Answers-Delivery`. The second time the adapter has to say `unknown`, and the second message
has to be there and to be delivered. By this duty an answer that is sent again does nothing, so on a port with `redeliver` the durable runtime does not count it as a `dup` unless the option `copies` says so.

A breach is told as every other: `onBreach`, once for an occurrence (PO11), by the identity [kind, port, key, id].
In durable mode it is in the same commit as the step, or in an observation where no step is made.

**The free places.** A place is taken from the arrival until the *component's* part of the conversation is over, whatever the
broker does. A dead letter frees none; an answer frees one when it is sent, whether or not it is ever taken (shown: with `max 1`, a message
given up while the component works, and its answer then lost, the next message of another key is refused before that answer
and taken after it). A `Nack` that leads to a state which is neither the first nor a last one frees none either. So an adapter that counts places by the
answers it gets is wrong in both directions, and can stop for ever. The runtime says the number: it is a function of the stored state.

- `GET .../~places` gives `{ "places": 3, "at": 812 }`. `at` is the instance's number of the step. Each answer to a delivery or a report, and each
  `Ack` or `Nack`, has the same two (`Places: 3; at=812`). Answers can pass each other on their way, so the adapter keeps the pair with the greatest `at`.
- **The adapter has one number of its own:** the messages that it has asked the broker for and not yet got an answer about from the runtime.
  It asks for `places` less that number. The second reader would have it keep none; but the runtime cannot know of a message that is on its way to
  it, and an adapter that reads "1" twice asks for two (shown: the second is refused, with a breach that the adapter could not foresee).
- After a restart it reads `~places` before its first request; messages it had asked for come again by the broker's own time.
- On a port with `from`, `~places` is for a sender that `allow` lets send at least one message of the port; another one gets the 403 of a message.
- Two adapters on one port of an instance each see the same places. For 0.2: one, or they share the places out between them.

Alternatives: places in process only (the first version: an HTTP adapter can stop for ever); a refusal without a breach, with the number as
a hint (it hides that `p~Refused` is out of the proof); the runtime asks the broker itself (the runtime would need a client for each broker).

**`N` against each broker's own number.** `N` is the number of *sends* after which it gives up. This table is from memory and has to
be checked against each broker's documentation, with a run where one can be had, before it goes into the guide:

| Broker | Its setting | `N` | Its count |
|---|---|---|---|
| SQS | `maxReceiveCount = n` | n | on each message, from 1 |
| RabbitMQ, quorum queue | `delivery-limit = n` | n + 1 | a header that counts from 0, and is not there at the first: add 1 |
| Service Bus | max delivery count n | n | on each message |
| NATS JetStream | `MaxDeliver = n` | n | on each message; it has no dead-letter queue: the adapter reports from the advisory |
| Pub/Sub | max delivery attempts n | n, approximate | on each message, approximate: holes and breaches have to be expected |
| Kafka | none | no `dead_letter` | the consumer's own |

### 9.8 The record of an answer over HTTP

A broker's redelivery and a client's retry of its request have the same id. On a port with `redeliver`, a request whose id is on record goes to
the step, and not to the record, if
- `rd` is this message, and its count is greater than `nk`; or
- `rd` is this message, it has no count (so the port has no `dead_letter`), and an answer to the last delivery has settled with none owed or on
  its way, or the delivery was rejected; or
- it is new by 9.6; or
- its `Ack` was taken, its count is greater than the last, and the port has no `dup`: the answer is L4's `ignored`, and a false count is seen; or
- the ledger has the id for a message with another key, name or fields (9.6).

Else it is answered from the record, as today. Without a count, a redelivery that comes while the last answer is not settled gets the
record's answer, and the broker sends it again after its own time. With `dead_letter` that broke a proof: `never jobs~DeadLetter` is
proved for a worker that gives one `Nack` and then an `Ack`, with `N = 2`; the second send met the record, no step ran, and the broker gave up
(shown). There the count is required, so the case is gone.

| | `serveHttp` | `serveDurable` |
|---|---|---|
| stands as the broker's adapter | in one process. Its state goes with it, so a restart breaks A5 | yes, also over restarts; this is the one for a broker |
| before it answers a delivery | keeps in memory the answer by `Idempotency-Key`; a redelivery's answer replaces it | commits the step, with the id, the count and the answer in the response index, and checks the commit. A redelivery is a new commit with the same id; the index gives the last one, as it does now |
| before it answers a report | the event is in the instance's memory, and the id in `dead` | commits the event, `dead`, the violation and the breach, and checks the commit. The report's id is not put in the response index: it is the delivery's |
| an answer to the broker | POSTed until the peer takes it, or `attempts` is over | the same, from the commit, also after a restart |
| past the horizon `R` | - | an id whose entry has gone: run if the rule above says so; else 500 `runtime.recorded_not_run`, as today |

`takeCopies` counts no `dup` for a redelivery, as today.

A VIZ peer that stands for the broker may sign its requests (`Viz-Store` and the other fencing headers). A delivery then goes in as a unit of one message, with the
same names (9.2), and a report as a report. Two faults were found here by `test/openapi.ts` and `test/f9-runtime.ts` before the release: such a report ran as a delivery, so the job
ran again, and such a delivery came without its count. On a port with `dead_letter` a unit (`POST /v0/{entity}/{port}`) is 404 over HTTP, since its messages have no place for the count.

**One name for two messages, and the two answers to it.** A client that gives one name to two requests breaks E3, and gets 409 `runtime.id_reuse`: nothing runs, and it can
name the second one otherwise. A broker cannot: it would send the second job again until `dead_letter`, or drop it at the 409, and the job is lost. So on a broker's port a message whose id the ledger has for another message goes
to the step, before the 409 is looked for (`sentAgain`, in both adapters and in the durable runtime), and it runs with the breach `message_id_reused` (9.6). A port has one of the two at a time:

| the second of two different requests | a port with no broker | a broker's port, `serveHttp` | a broker's port, `serveDurable` |
|---|---|---|---|
| named by `Message-Id`, or by both headers | 409 `runtime.id_reuse` | it runs, with `message_id_reused` | it runs, with `message_id_reused` |
| named by `Idempotency-Key` alone | 409 `runtime.id_reuse` | 409 `runtime.id_reuse`: the key is no id of a message there, so the ledger has none | the key is the message's id (Q8): it runs, with `message_id_reused` |

(On a port with `dedup` or a `dup` budget, `serveHttp` has no 409 for a `Message-Id` alone: its record, or the budget, answers it. Of an id that the ledger has forgotten, past its 256, the kept answers and
the response index still say 409.) The ledger compares a hash of the queue, the name and the fields, without the sender, of which a caller's ids are its own already, and without an instant or a timeline value, which the state keeps relative
to its clock. The adapters compare `Runtime.asksOf`, the sender, the name and the fields. Both read the values as `Runtime.message` gives them, so a value in another form (`12.5`, `"12.50"`) is the same message to both. `test/f9-runtime.ts`
(`oneName`) has each cell of the last two columns, with `authenticate` and without, and a mutation for each guard.

**The messages that are taken off early.** L5 is in `settleIn`, before the adapter is told that the message is off. So an `Ack` that the
host settles by `runtime.settle`, also inside `output` before it is handed over, ends the message in the ledger and is sent no more. The
host has then said that the broker has it. L6 takes nothing off: a stale answer is still sent.

### 9.9 Upgrade

- **An instance** gets a number of its broker rules, `ledger: 1`, stored where a port has `redeliver` (`rules` is taken, by the zones).
  One without it is converted once, when it is read. Of the old `rd`: its id is the side's (`PeerSide.rd.id`). It is kept if the component
  has sent no `Ack` for it; one with the old mark of an `Ack` on its way (`d`) is kept as well, so the settlement ends it. `nk` becomes the
  least of `N` and the old `nk` plus one if an answer is owed, and 1 at least (Lemma U, which holds: section 1.2 refuses the
  contracts that it left out). An answer on its way from before has no name; it is taken as one to the last delivery. A converted message has no
  hole at its next delivery: it starts from the count it comes with.
- **No second event.** Before the ledger the event was made in the step of the `N`-th `Nack`, and the message was then forgotten. Its report
  comes after the upgrade, and would be "of a message that never came". So a converted instance keeps the mark `from: 0`, and for a report
  whose id is neither `rd` nor in `dead` or `done`:
  - the response index has the id, in the same conversation: 200 `ignored`, `told`. The version before kept each message that was not over as `rd`, and what came later is in the ledger, so this one
    had its event or its `Ack`;
  - the index has no trace of it (it is past the horizon, or there is none, as in process): it cannot be known. No event; 200 `ignored`, reason
    `before_upgrade`, and a breach with the report's fields, so that a dead letter which was not told is seen by the host.

  A new instance has no mark. The host's word that the reports from before are through, which would take it away, has no call yet (R6 in 9.12).
- **The sides** change (9.4), so `SIDES` takes the next number, and `peerWiden` widens a stored one, as it did at the last change. An instance of a program
  with no broker's port is read as before: its sides of the number before are of the same rules.
- **A durable file** needs no new format: the fields are in the instance's data. A run writes them at the first commit of the instance. An older version
  would pass over the ledger, and then drop it at its next commit. So a payload with a ledger names it in `needs`, as `inst.broker` (item9-proof.md 3.14), and a version that
  does not know the name refuses the store at its start with `runtime.stored_needs`. Shown once with the runtime of the commit before this one; `test/durable-runtime.ts` has a mutation that leaves
  the name out.
- **Back to an older version:** it would take `nk` for something else. Not proved, so it needs the broker's queues empty.

### 9.10 Gates, mutations, and the red tests

- `test/f9-runtime.ts`, from the paused work: a broker written by itself, with ids, enqueues, counts, losses, late copies and **late settlements in
  every order**, against the set of the model's states. New: a report at each point of 9.5's table, and the store read again after each move.
- `test/durable-l0.ts`: the waiting conversations are compared **on both sides**: `rd`, `nk`, `g`, `gu` and how each ended, under
  relations (a) and (b). The trial's version took them out of the comparison, which hides a message that stays for good. Its settlements were
  immediate; they have to come late too, or it says nothing of L5.
- `test/honest-peers.ts`: keyed programs with `dead_letter`, whose broker counts, reports, and gives answers back late.
- `test/peer-worlds.ts`: the peer's side after a report. `test/durable-runtime.ts`: a stop at each point between the `Nack` and the report's answer.
- HTTP, both adapters: each row of 9.2, 9.5 and 9.8, and an adapter that reads `~places` through a restart of either side.
- The 300 jobs, each way of 9.3's table, the cost with 600 kept, and stores of the version before in each state of a conversation.
- Mutations, each to fail one of these: L1 sets nothing for a rejected message; a hole is not counted, or not told; a count that is not greater
  moves `nk`; L3 reads an unsettled `Ack` as taken at `nk = N`, never lets the waiting message in, makes the inferred event after the new
  message, or at `nk < N`; L4 runs a job without `dup`; L5 compares with `nk` and not with the named delivery, ends at a stale `Ack`, at a lost one, at one
  of another message, or at an earlier one with `loss`; an answer names the message that is there when it settles, and not the one it was made for; the
  last `Nack` makes the event; L6 makes it twice, or drops the component's side; a violated monitor moves; the others do not; `dead` shares
  its 256 with `done`; a message sent again is a copy; each change of the side left out; the record answers for a send with a greater count;
  a resting conversation is left out of a step on its own key; the conversion left out, made twice, or with a second event.

"First trial": the rules of the first version. "Second": those of this one, as far as the trial has them (names, L3, L5, 9.6; not holes, resting
conversations, violated reports or `~places`).

| Red on the branch | Part | First trial | Second |
|---|---|---|---|
| `durable-l0.ts`: queue-worker (two), the case `broker` | L1, L2, L5, L6 | green | green |
| `durable-l0.ts`: `broker-crossing`, `broker-crossing-on` | L4 (a stale answer is on its way there; no test needs its rule, R11 in 9.12) | green | green |
| `durable-l0.ts`: `broker-dead-letter`, and its 4 mutations | L5, L6, the place at the start. Its script has to change: it sends the next `Job` with no dead letter before it | green; mutations not run | the same |
| `durable-l0.ts --mutations window` and `--mutations late`: exit 1, since the code without a mutation fails on `inline/broker-dead-letter` | L5, L6 (step 2) | not run | not run |
| `peer-worlds.ts`: the four kinds of broker | the end of the component's part in `peerPoints` | green, 2,137 contracts | green |
| `peer-worlds.ts --mutations`: 3 not shown | the same; if not, a contract for each | not run | not run |
| `conformance.ts --http`: 6; `conformance/adapter.ts`: 1 | L6 and its call in the harness; the test's queue is named `jobs` | green | green |
| `conformance/examples.ts`: 1 | L1, L5 | green | not run |
| `honest-peers.ts`: no keyed `dead_letter` program | the test's broker, which reports (written) | red | green: 20 programs, 331 dead letters, 82 in a run of the component |
| `honest-peers.ts`: `settledBySend` 180 of 207 | below | 179 | 179 |
| `honest-peers.ts`: W1 and W3 `open` (now closed: F9'-12) | W1: L5 on a port with `loss`; W3: a check of `peerRestart` alone | not run | not run |

Both trials had the comparison of `durable-l0.ts` without the waiting conversations, and with settlements at once.

**Now.** All of these are green: `durable-l0.ts` (209 pairs, with settlements at once and late, the waiting conversations compared on both sides), its `window` and `late`
mutations, `peer-worlds.ts` (2,143 contracts), the conformance suites in process, over HTTP, with the adapter and with the examples, and `honest-peers.ts` with keyed programs that have
`dead_letter`. `f9-runtime.ts` runs each script on 7 hosts: in process, stored after each step, and over both adapters, with and without `authenticate`, one of them started again after each move. A mutation is run on every host until one finds it. It has besides:
random walks of a sound broker, its adapter and the component, each at its own pace, with replies lost, which must give no breach and no false event and an operator who sends messages again, before their report or after it;
a run stopped at each point of its commits and started again, whose host must be told all that a run with no stop tells; and a store from before the ledger.

**`settledBySend`.** The number was 207 before the ledger, and 227 is recorded now. The trials gave 179 and 180, without the second row of L3.
- 27 of the 207 were of programs with `dead_letter`, where a new message of the key showed that the broker had taken the `Nack` before it. With the ledger it shows no such thing: a dead letter
  frees the key with no answer taken.
- 6 came from the test's own broker, which held two messages of one key at a time in one kind of run. That broke rule 1 of section 1, so the test's broker no longer does it. That leaves 174, 3 of them of brokers.
- The second row of L3 gives 32 more: `redeliver` 3 to 21, `redeliver_dedup` 0 to 9, `dead_letter` 0 to 5.
- The written contract for W3 gives 20, and the one for L0-F10 gives 1.

**Witnesses that the rules had overtaken.** Five mutations of the older rules for a redelivery no longer failed, and each has a witness again. Three (a redelivery passed all that was sent, or what
was sent before its message was taken; one without an id is another message) were shown on a contract whose `Nack` leads back to the initial state. A conversation that is there again is over now, so an old
`Nack` may still come at its start, and that covers what the mutation drops. Their contract does not return there any more; the last one in `WRITTEN` of `honest-peers.ts` is of this kind too. *A stored side
forgets the redelivery*: the second row of L3 settles that `Ack` without the mark, so the witness has a message that was over once and comes again. *The dead letter does not close*: `peer-worlds.ts` shows
it, on a contract whose last `Nack` leads to another state than the start.

### 9.11 For the owner

**After the approval below, on the same day, the owner approved six changes,** each from a program that showed a fault: what a send of a `presumed` message is, and the duty of one request of a key at a time (9.6, 9.7); a message whose last sends were lost is given up when the next one comes (L3); a report of a
message whose `Ack` was sent, after the next message, is a notice and no event (9.5); an answer that is sent again is not counted as a `dup` (9.7); and one id for two messages is a breach (9.6). Two more came from the walks with an operator: a held message that comes again with a smaller count is a new one, and a second report that can be of a new enqueue is a notice (9.6). Point 5 below is to be read with 9.6.

Each point changes one of the duties that the owner approved, adds one, or changes a result that a user sees. **All six recommendations: approved by the owner on 2026-12-26.**

1. **The broker's count, and sends that never arrive.** A broker counts a send even when the worker was down and never saw the message, so it
   can give a message up sooner than the program thinks. *Recommended:* with `dead_letter` the adapter must pass on the broker's count, a proof lists
   "at most L sends of this queue never arrive" (`loss`, 0 if none is declared), and the runtime reports when that turns out false.
2. **A message that was given up, when the next one of its key comes first.** Many brokers release the next message of a key at once, before anybody
   has read the dead-letter queue. *Recommended:* if the old message had all its sends and no `Ack` that may have counted, the runtime takes the next one
   as the sign that it was given up, tells the program so first, and ignores the report when it comes; so no adapter has to hold a queue back.
3. **A message that the broker drops for its age, for space, or by hand.** That is neither done nor given up after `N` tries, and today the program
   cannot say what should happen. *Recommended:* for 0.2 the adapter reports it with its reason, the runtime forgets the message and tells the
   host, and the program sees nothing; an event of its own comes in 0.4 with the limits of a queue.
4. **A dead letter that breaks a property.** The broker has already given the message up, so refusing the report changes nothing and only blocks the queue.
   *Recommended:* the runtime records it, reports the broken property once, and goes on with the next messages.
5. **A dead message that an operator sends again.** If the broker gives it a new identity there is no doubt; if it keeps the old one, the runtime cannot
   always tell it from a late copy. *Recommended:* it is taken as new work, so in rare cases a job runs twice, and none is lost.
6. **How many messages may be asked for.** A worker has a fixed number of places, and only the runtime knows which are free. *Recommended:* the runtime says
   the number, also over HTTP, the adapter asks for no more than that, and in 0.2 each queue of a worker has one adapter.

**The alternatives to point 1.** What is at stake is shown by `examples/queue-worker`: its `handled: never jobs~DeadLetter` is proved with `dead_letter 3`
and no `loss`, and is violated with `loss 1` and with `loss any`. The strongest objection to the recommendation is that, at `L = 0`, the assumption is
false in each deployment sooner or later: one crash at the wrong moment is enough.

| | For | Against |
|---|---|---|
| (a) the count is a duty, `L` is in what the proof assumes, a hole past it is a breach | the program and its proof stay as they are; the user sees what they rest on, and learns when it was false | at `L = 0` the assumption will be false one day |
| (b) a duty that each counted send reaches a step | the proof needs no number | nobody can keep it: an adapter that dies has the send already counted |
| (c) `dead_letter` without `loss` is a type error | nothing hidden | also those who write `loss 1` have an assumption; the example's property can then not be proved, and `loss` covers lost answers as well |
| (d) the model loses any send of a `dead_letter` port without a budget | true in every deployment; `N` keeps the search finite | a change of the checker and of the approved proof; `never p~DeadLetter` is then false for every program |

(a), with a hint beside `proved` when `L = 0` that names `loss any on jobs` as the way to prove the program without that assumption. `loss any` exists, so whoever wants
(d) has it today.

**The alternatives to point 2.** (a) The adapter holds the key back from the `N`-th send until its report is accepted: right, but a broker with a dead-letter
queue of its own releases the key by itself, and the adapter would have to refuse the next message, which counts against it. (b) The next message
is always the proof: wrong when the message expired before its `N`-th send, a run that the model does not have. (c) The recommendation: (b)
only at `nk = N`. At `nk = N` the event is always one that the model has at that place, also if the message in truth expired there or its key was
used twice, so no property can be violated by it that the proof covers. The second reader would make the inference depend on a declaration that
the broker keeps one live message for a key. The model has that already, for every such port (rule 1), so nothing is to be declared; a broker that does
not is seen by the breach of L3's last row, or when the old message comes again.

### 9.12 Open items

- **R1, more than 256 ended messages** of one kind before a repeated report or a late copy: a second event, or a second run of the job. A late send of such a message is also taken for the next one of its key, so L3 can take
  off the `Ack` of the message that is held, as if the broker had taken it (`peer-worlds.ts`, with the bound at 0).
  Solutions: (a) a horizon that the host sets; (b) `dedup`, whose ids are kept. Recommended: (a), with 256 as it stands.
- **R2, a report that never comes,** of a key with no later message. Solutions: (a) a call, in process and over HTTP, that lists the messages kept, with their
  age and count, the oldest first, and marks those with `nk > N`; (b) a time after which it is a breach. Recommended: (a); a time would be a new rule.
- **R3, a waiting message (L3) whose predecessor's `Ack` never settles,** since the peer is down and `attempts` has no bound. Solutions: (a) the status
  shows it, and the operator settles the `Ack`; (b) a bound on the wait, after which the old one ends as `presumed`. Recommended: (a); (b) can
  put an event after the next message.
- **R4, the instances of a `per` component** are not removed when their work is over, with a broker or without. Solutions: (a) a call that
  removes an instance which is at its start with nothing kept; (b) the store's retention. Recommended: (a), as an item of its own.
- **R5, the time of a durable step grows with the messages that wait at the broker** (9.3 has the measurements, what the number grows with, and what bounds it). Only time
  depends on it. Solutions: (a) a record of its own for each resting conversation, written in the commit that makes it rest or takes it back, and read when an input for its key comes: a step
  then costs the same whatever waits; it changes what a commit of the store writes, so it needs its own proof that a run which stops between two records leaves neither half; (b) the
  payload is read once for each entry and not for each part of it, about a third of the time. Recommended: (a), as the next step after this one, with `scripts/bench-kept.ts` to show the gain.
- **R6, the mark of an upgraded instance** (`from`, 9.9) stays, so each report of a message that the instance does not know is `before_upgrade`, with a breach, also long after the upgrade.
  Solutions: (a) an option of the runtime with which the host says that the reports from before are through; (b) the mark goes by itself after a time that the host sets. Recommended: (a).
- **R8, a report that comes after the next message, of a message that never came.** All the sends of `j` are lost, `j2` of the key comes, and then `j` is reported. The event is made at once, so it is told while the broker holds `j2`,
  and no run of the model has it there. Solutions: (a) the report is accepted, 200, and stored in the same commit, and its event is made when `j2` is over at the broker and before the next message of the key is taken; (b) the
  report carries the broker's order; (c) the event stays where it is, and the host is told that it is out of order. Recommended: (a). Checked on paper:
  - *It is a run.* Where `j2` is over nothing of the key is held, so `env_send` of `j`, its `N` sends each lost, and `redeliver` past `N` can follow: the actions of 9.5's row "of a message that never came". They spend `N` of `loss`, and past it
    the breach is that row's. The conversation that has just ended frees the place that `env_send` may need.
  - *Order.* The event comes after all of `j2` and before the message that follows, as in that run. That `j` was in truth sent before `j2` is seen by no property: no send of `j` was received.
  - *Time.* The event has the time at which it is made. The model bounds neither the time between sends nor that before the end, and those sends can all fall in one instant, so a run with the event at that time exists.
  - *What it needs.* The waiting reports are part of the stored state, in the order they came, and `inferred` can hold more than one event: `j3` can show that `j2` was given up, and then the order is `j2`, `j`, `j3`. A report that is repeated while
    it waits is `told`. If `j2` is never over, the report waits as long, as the message in R3 does: the status has to show it.
- **R9, a broker with no identity of an enqueue takes an old `Ack` for the new one.** An operator sends `j` again without `Enqueue-Id`, while the `Ack` of its first enqueue is on its way. That `Ack` names `j` and a delivery, and the new enqueue can have both, so a broker that
  goes by them takes it: the new enqueue is over, and did not run. The job did run once, in the first enqueue, whose `Ack` this is, but the operator's second run is lost, and neither the runtime nor the adapter can see it. The walks of `f9-runtime.ts` do not have this: their broker tells the
  answers of two enqueues apart. Solutions: (a) `enqueued` as a duty where an operator sends messages again; (b) the adapter applies an answer by what the broker gave with that one delivery (a receipt or a lease), which is of one enqueue by itself; (c) the operator waits until no answer about the message is on its way, which
  the list of R2 can show. Recommended: (b), as a part of the duty of 9.7 on answers, and (a) for a broker that gives no receipt.
- **R10, two messages of a key without ids and with the same fields.** The second one is a redelivery of the first by 9.4, and nothing tells them apart. If the first one's `Ack` settles after the second came, the answer to the second is `stale`, and the broker sends that one again: it runs twice, and none is lost. Solutions: (a) ids, which
  every broker of 9.7 has; (b) an id required with `redeliver` alone too. Recommended: (a), with (b) for 1.0.
- **R11, the rule of the stale answer has no test that needs it.** 9.4 keeps two places for the broker from the moment an answer is stale. Without that rule every world of `peer-worlds.ts`, every check of `durable-l0.ts` and every script and
  walk of `f9-runtime.ts` still passes, and no answer or queue changed in random histories on random contracts. The rule only adds places, so it is on the safe side: the runtime concludes less with it, never more. Two ways to close this:
  a contract that fails without the rule, or a proof that "at the start" and the marks of L5 and L6 already give each place that it adds, and then the rule goes. The second one is recommended. The same is open of one more line, on a queue out of order: there a side has no log
  (L0-F23 of durable-l0.md), and the place "at the start" takes from the others what the broker may still have to take. With an empty list there nothing was found to change: each kind that the broker may send again stays in `u`
  out of order, so a place of the start stays, with all that was sent. That is a sketch, and wants the same lemma.
- **R7, a unit over HTTP on a port with `dead_letter`** is 404. Solutions: (a) each message of a unit gets the members `delivery` and `enqueued`, which the durable runtime takes already in process;
  (b) one request for each delivery, as now. Recommended: (a), when a broker's adapter that hands over groups is written.

## 10. For 0.4: the limits of a queue

The owner wants the queue of 0.4 to have limits that each queue sets, also for consumers that do not use VIZ: the longest time a
message is kept (max TTL), the most space, with the choice between refusing the new message and removing the oldest, the most
deliveries, and the time to wait for an `Ack`. The model already covers the last two, and a queue that refuses: the broker *may*
redeliver and need not, so any time to wait for an `Ack` gives runs the model has (one that crosses the `Ack` at the cost of a
`dup`), and the most deliveries is `dead_letter N`; a queue that is full and refuses the new message is `Publish`'s `Rejected` at
the producer, and to the consumer a message that was never sent, which no peer of the model has to send. A message that is removed
after a delivery and before its `Ack`, for its age or for space, is also covered at the consumer: it is a broker that does not
redeliver (the answer that comes later is one that the queue has to accept and drop). What needs a new rule is a message removed
or expired *before its first delivery*. The consumer's safety does not need it, for the same reason as above, but no property can
speak of it: the producer had `Accepted`, and the message never comes, which between the two is a loss that no `loss` budget
declares. It needs an event of the broker (`~Expired` for the time, and one of the same kind for the space, with the message's
fields), a declaration on the queue that allows it, and Q1 ("no loss after confirm") stated with that exception, so that a program
that counts on every message has to refuse such a queue or handle the event. For a consumer outside VIZ the same limits are the
queue's own configuration: the queue's proof (N1, N5) covers what the queue does, and not what that consumer does with a
redelivery.
