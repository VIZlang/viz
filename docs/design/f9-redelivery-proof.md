# F9': the ledger of a broker

The proof note of the semantics of every broker port (docs/spec.md, "Brokers"; docs/design/item3-proof.md: decision Q8 (b), items OI-1
and OI-8). F9 is the semantics of 0.1. **Status: the rules of the checker and of `viz run`, approved by the owner on 2026-12-25, and the corrections after it on 2026-12-26,** with the
results that they change (section 5). The runtime follows them (section 9): 9.4 has what its theorem supposes, and 9.12 what is open.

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

**The answer of a later step, on a port with `dedup`.**
12. *The record of a message takes its late `Ack`.* A record has what the component sent on the port in the step that took the message. When the component sends a late `Ack` of it (rule 9), the record gets that `Ack` too, in the same step and after what it has. So a delivery before that step is answered with what the first step sent, which can be nothing, and one after it with the `Ack` as well.
    - *Only the `Ack`, and only the first.* It is the one message that ends the broker's work, at whatever place of the protocol the broker is (rule 4), so it is all that a message which comes again still needs. A `Nack` of a later step does not go in: it ends nothing, and the message comes again with it or without it. Neither does any other message: the broker waits for none.
      With each of them the record could grow at each step. With one `Ack` it has at most one message more than the first step sent (Lemma F). An `Ack` that the first step sent is the first one: a record that has it takes no other, also where a later step sends one while the broker still has the message. The delivery is then answered with the `Ack` of the first step, which ends the broker's work as the later one would.
    - *Only for a message that the broker still keeps.* The `Ack` of a message that was given up or acknowledged is stale and is not kept: no delivery comes that would need it. (One more case is of the runtime alone: 9.6.)
    - *It is the same answer.* The `Ack` that the record took has the id of its message while it is on its way, and one given again in that time has it too. (A second `Ack` of the component, which the record did not take, has none.) The first of them that the broker takes is the answer, and the others are copies. A copy takes no room of the queue, as every message that a record says again. When the broker is done with the message the ids go, since the rest is stale.
    - *The one given again is not late.* The step that takes the delivery sends it, as it sends all that the record has. So it is in time by A11, and its delivery is the one that it answers. A broker that sends the message once more after such a step, on a port without a `dup` and with no `loss` left, did not keep A11, and the runtime tells `answer_in_time` (9.4), as it does where the component answers at once.
    - *It leaves with the record,* which stays as long as it did: the rule keeps no record longer, and makes none.

    Nothing changes on a port without `redeliver`, on one without `dedup`, and where the component sends its `Ack` in the step that takes the message.

An `Ack` of the step that takes the delivery is not late, and neither is one that a `dedup` record says again: for those it is an assumption that they come in time (A11). A `Nack` needs no rule of its own where the adapter names the delivery in each answer, which is a part of A11: the message comes again, or is given up,
and a broker that ignores the `Nack` of a delivery whose time was over does what it does when it takes that `Nack` before it sends the message again. Without the name, the late `Nack` of delivery 1 ends the time of delivery 2, whose `Ack` is on its way, and delivery 3 crosses that `Ack`.

**Is anything to come?** Once the time of a late `Ack` ended, a broker takes that `Ack` after all (rule 10), or it does not, and then it sends the message again, as often as it can: it does not leave both. A state is a deadlock when there is such a broker with which nothing happens any more.
- *It takes the `Ack`.* That is another state, of this run or of the one in which it took the `Ack` at once (Lemma L), and it is looked at by itself.
- *It never takes it.* Then the marked message is something to come (`againDoes`) only if sending it again does something: it has a place, and either the port has `dead_letter`, so the message is given up in the end; or the component's side of the conversation can take the message as it is now, no `dedup` record answers it, and its dates have not gone by.
  It does something also where the record has the `Ack` (rule 12): the delivery is answered with it, and the broker takes it (A11).
  Else each delivery is rejected or answered from the record, with no event, the state is the same again, and so on for ever. It is the same for an `Ack` that was refused (rule 11), where there is no other way.

So no deadlock rests on a broker that ends the time of a delivery, does not take the `Ack`, and never sends the message again; and none is hidden by an `Ack` that a broker may refuse. An example of the second: on a contract with `W ! Ack -> V` and `V ? More -> E`, the component waits in `V` for `More`, which the client sends only after the `Ack`,
and rejects the job each time it comes. For an obligation nothing changes.

After a `Nack` it is otherwise: the broker may send the message again, and need not ("What is still to come"), while after an ended time it sends it as often as it can. So a component `per` key that refuses the first delivery, and answers its other client only on the second, is in a deadlock after the `Nack`, though sending again would help. That is the safe side: a deadlock too many is seen, and one too few is not.

*A message with an instant or a value of a timeline.* (This says too much in two places. A real broker keeps the value, so a goal that is reached only by a run in which it changed is `proved`, and no broker does it; and a violation can be such a run. docs/spec.md, "Brokers", says so; section 7 has the open item.) Each delivery may choose it again, inside its window or outside, so there is a run in which every redelivery is outside and is rejected, for ever. The state does not count as a deadlock for that: a delivery that comes in its window is a step that does something, and that is what `againDoes` asks. It hides none that the rest of the search would tell. The broker can
also take the `Ack`, and then a new job can come and be late each time in the same way; and there too a client that may send counts as something to come, though each of its messages can be late. So a proof without a deadlock does not say that such a message is ever handled, for a redelivery as for any message. (A real broker sends the value that it has, so once the window has passed no redelivery is
taken any more: that is this run. With `dead_letter` it ends in the dead letter.)

**A contract timeout of the component** (`after D`) ends the component's part of the conversation, and the queues stay. The broker is not told: it keeps the message (`rd`, `nk`) and may send it again, a job that is on its way still comes, and what the component had sent still reaches the broker. On a port without a broker all of this is discarded (docs/spec.md, "Contract timeouts"). 9.3 has what the runtime does with its own queue.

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
  since the last one it took there. *Proof.* A message is taken only by a transition of `mv`, and a conversation starts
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
first (Lemma T). It also drops entries of the memo and used keys. That all of this together misses nothing and adds nothing is section 4.1 (Lemmas M1 to M3).

**The index of a take.** `E` may take every index of a queue where the order allows it. The search and `viz run` list fewer. With a `reorder`, on a broker's port, they list index 1 always, and an index `j ≥ 2` unless its text, marks included, is that of `j-1`: such a take leaves the same state, at the same cost and with the same event, as the one before it
(Lemma R1 of [reorder-takes.md](reorder-takes.md)). Under `order none` they list one index for each text (Lemma R3 there, and Lemma M4). Lemmas C, L, N, S and W move a take, or leave out steps before it, so its message may then stand at another index. It has some index there, and a listed one with the same text leads to the same state (under `order none`, to one that is alike).

**Lemma N (the last `Nack`).** Compare rule 6 with the rule in which the take of the last `Nack` is the dead letter itself.
(a) Every run of that rule is a run of this one: take the `Nack` and let the give-up follow at once; the events and the state after the two are the same.
(b) The runs that are new are those with other steps between the two: the broker has the refusal, and moves the message to its dead letters later.
(c) Nothing that is on its way in between can change what will come: all of it is stale. (d) The key stays taken until the dead
letter, as for any message that the broker keeps. ∎
*With rule 10.* A marked `Ack` could come between the last `Nack` and the dead letter, on a port with `order none`. The run in which it comes just before that `Nack` has the same events and the same state after the two: the `Nack` is stale there (at the index that section 2 gives it), and what (c) calls stale is so already. So the mark may go with the last `Nack`, and (a) to (d) stand as they are.

**Lemma L (when a late `Ack` can come).** Rule 10 leaves out the late `Ack` that comes while the message waits, or while only answers of it are on their way. No events are lost by that. *Proof.* Take the last step before the `Ack` comes in which the component was in the conversation or a delivery was on its way (there is one, since the message was delivered). After that step nothing of the message has happened but
that its answers were taken or lost, with no event. Let the `Ack` come just before that step; or, if it was itself sent in that step or later, let the broker take it from the queue in the place of ending its time. What was taken or lost after it is then stale, and is taken or lost as before. If that step is a delivery, it is a delivery of a stale job, with the same events. If a `reorder` was spent to pass the `Ack` it is
saved. Between the two moments the first run has a message that takes no place and sends nothing, so no other step asked for it, and the new run has at least the steps of the first. ∎
*The second part.* For every run of `E` there is one with the same events and the same end in which each late `Ack` that comes after all comes while the component is in the conversation or a delivery *of that same message* is on its way. Rule 10 asks for less: on a `dedup` port that is out of order, or has a `reorder` left, a copy of an *earlier* message of the key can still be on its way to the component while the new message only waits,
and the rule lets the late `Ack` of the new one come then. *Proof.* The same argument, with "a delivery of the message" in the place of "a delivery": take the last step before the `Ack` comes in which the component was in the conversation or that left a delivery of its message on its way, and let the `Ack` come just before that step, or let the broker take it from the queue. After that step nothing of the message has happened but that its answers were taken or lost.
The broker keeps the message until its `Ack`, so no new message of the key was sent. What else happened in the conversation is of earlier messages: their copies were delivered and answered by the record, with no handler and no event (one that a handler takes puts the component in the conversation), and their answers were ignored. All of these are stale, and read nothing of the message. Each time one `Ack` less comes so; do it for each. ∎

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

**Lemma S (`A` misses nothing).** It is for each port with `redeliver`, with `dead_letter`, `dup`, `loss` and `dedup` or without them, the record of a `dedup` being in the text of a kind (R3); on a port without `redeliver` nothing is forgotten. Let `E` reach `s`. Then `A` reaches a `t` that is `s` but for waiting messages forgotten under
R2 or R3, for the copies of such a message, and their recorded answers, that are still on their way (a `dedup` port; the leftovers of section 4.1), for names, for the word "refused" at messages that wait or are on their way to the component, and for the markers; for each message with a mark that is in `s` and forgotten whole in `t`, the port has its marker in `t`; and the monitors and goals of `t` are those of `s`, and its budgets are those of `s` or more. *Proof.* By
Lemma U, take a run of `E` in which no name serves two types. Then by induction on it, by the cases of a step of `E`.
- *A step that touches no forgotten message.* The guards of `E` read the waiting messages at three places: a new message of a key
  that the broker keeps; the bound of the conversations; the places of `max` (A1). The last two count the others alone, and the
  first only takes steps away from `E`. The one guard that `A` has and `E` has not is R7. If `E` sends a new message of a key `k` that is in `wk`, the
  message that `A` forgot is over in `E`, and `A` has the marked step, with the same choices of a `for each`. (In `t` too the name is then at a place of the key's
  type, so R7 offers it.) A key that is not in `wk` is as before. So `A` has the step, with the same event. A value that
  `E` finds only in a forgotten message is new to `A`. `E` then asks no `for each` choice for it, and does not watch it (a watched key is in the monitor, so
  named: R1); `A` asks, and has the branch "not watched". A take at an index that is not listed: section 2.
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
  on a `dedup` port: no queue counts them. One before a new message of the key delays that one in `E`, or is passed for a `reorder`, or freely with `order none`; `t` has nothing to pass. One that is passed, or lies beside the new message, does one thing more: it lets the late `Ack` of the new message come in `E` while that message only waits (rule 10), and `t` has no such step.
  By the second part of Lemma L such steps are taken out of the run first, so this induction is on a run without them (Lemma M3).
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

So `proved` holds for the properties, and `unreachable_goal` holds, once the memo, the bound and the answers taken first are added: Lemmas M1 and M3, and Theorem NB (section 4.1). That a goal is reached is Lemma X, or Lemma R.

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

**Lemma D (the `dedup` record in a kind).** It is for a port with `redeliver` and `dedup`; the part that leaves the record out, only for one with no `dup`. The text of a kind has the names of the answers on record and not their fields. That is all there is of them: the peer takes an answer by its name, taking it has no event, and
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
it is a run of `E`, up to names. (That `E` keeps its whole memo and all used keys is Lemma M2.) *Proof.* By induction, with this invariant: `E` is in a state that is `t` and some waiting messages more, and *each of them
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
- *Any other step* reads nothing of the messages that `t` does not have, but for the memo and the used keys, which are Lemma M2. ∎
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
That second search is `E` with Lemmas C and T alone, so what it finds is a run, and when it ends it has seen every run (C and T on one run: Lemma M3, with nothing forgotten). When the
states run out, the result is the plain state limit. By Lemma X a trace without a return needs no such search, on any port. With time a goal has no trace to try, so a goal that no state without a
return reached asks for the second search too. ∎ The number of states told after a second search is that of both. As the limit it
gives the same result, and one less does not. With `--workers` a violation that a worker meets on such a program is looked at
again by the main thread, which goes on past it as the serial search does.

**Lemma F (the search ends).** Named waiting messages are at most the opaque values that the variables, the monitors, the other
conversations and the queues hold. A kept message does not make another one named by its body, so there is no chain: if a body named a key, the message of that key would
be kept with its own body, and so on without a bound. `wk` has the key and no body, and names nothing, so it does not go on either. Every key in it is a name that the rest
of the state has, so on each port it is at most as long as the names of that rest, which are finitely many. Kinds are finitely many, each at most three times. A `dedup` record has the answers of one step, and at most one `Ack` more (rule 12). Counts are at most `N`, a mark has three values, and a port has one marker or none. So `A` has finitely
many states whenever the port is one that forgets (R1), the other conversations are bounded (Lemma C), the kept fields have finitely many values, and the program
without the broker has finitely many. ∎ An instant or a value of a timeline adds one value to a kind (R0), and its
clocks are of what does not wait. Not when a message may cross the last answers (J3), which is so wherever the component may send first and end the conversation alone.

**Lemma Q (the quiet state, and the deadlock).** `A` drops a due message whole when nobody sees its end (R2), so `A` can be quiet, or in a deadlock, where `E` still
has the give-up to come. Let `s` be the state of `E` at the end of a run, and `t` that of `A`. Let `s'` be `s` after the give-up
of every message that `A` dropped and whose end is still to come. Then `s'` is reached by steps of `E`; no property, goal, variable or budget differs between
`s` and `s'`; and `s'` is quiet, or a deadlock, if and only if `t` is. *Proof.* The give-up of a due message, and of one that waits after its last delivery, asks for no place
and no `dup`, and nothing of that message is on its way or matters. It reads no other conversation, no other port and no clock. So the give-up of one leaves the others possible, and
they can all happen at the instant of the last step. Its event is one that no monitor and no goal reads (R2). What `s'` has less
than `s` is those messages alone. `checkState` asks two things of a state: whether something is to come, and whether the component's side of a conversation has only a send left. A dropped message is in no conversation of the component and keeps no place, so both have the same answer in `s'` and in `t`, for the deadlock as for the obligation. (That a new message can always come, as an earlier form said of the deadlock, is false where every place is held.) ∎ (With `order none` a message that is due has no mark, by rule 6 and Lemma N. One that waits after its last delivery with a mark owes its dead letter as one without, and the run in which its `Ack` came instead is one of Lemma L.) So `viz check` adds these steps to the counterexample of an obligation and of a deadlock, and the user's own
`viz run` of the steps shown gives the violation. No other result needs them: a property, `queue_full`, a send outside the protocol and an error are of a step or of what the last step left, a goal that is reached is of its events, and one that no run reaches has no steps. (Calling such a state quiet would make the result of `viz run` depend on the
program's other properties.)

## 4. The conversations that do not wait

**Lemma C (the bound).** Let `D` be the sum of the `dup` budgets on the port. *The answers cross* when the peer may send a message
of its own in a state from which the component's answers alone lead to the end of the conversation or back to its start. If they
do not cross, then for every run of `E` there is one with the same events and the same end in which at most `max +
1 + D` conversations of the port do not wait (with the protocol of `Deliver`, `max + D`): at every moment, where the component cannot send in the initial state of the protocol; and right after each opening by the client, where it can, that is, where it *may speak first*. *Proof.* A *stretch* of a conversation goes from the step that opens it, or that ends its waiting, to the one
after which it waits again or is gone; both steps belong to it. It is *charged* if a `dup` is spent on it in that stretch, whether before or after the moment that one looks at. Each `dup` is of one stretch (a `resend` for a conversation that waits is the first step of the
new one), so at every moment at most `D` conversations are charged. Those are left as they are. A conversation `c` *holds a place* while the component is in it, or something is on its way to it. **The move:** as soon as `c` holds no place, all its answers still on their way are settled (taken, lost, or
their time ended), in the order in which the first run settles them. Those that it never settles are taken last. An answer that was settled before that moment stays where it is.
1. *It is allowed there.* An answer `x` that is moved is in its queue. What the first run settled before `x` is settled before it in the new one too, and nothing that was sent after `x` is before it, so no more messages are before `x` than in the first run: a take that needed no `reorder` needs none. A loss needs a `loss`, or that `x` is late (rule 9), which no step
   after its sending changes but the end of its message. (Whether a send is left does not matter here: a lost `x` leaves the message waiting, or at its end.) The budgets are for the whole port, and the total is the same. A port has at most one budget of each kind, so a step that moves spends the same one as before, or none. It is none in two cases: a take that passed a stale answer for a `reorder` needs none where that answer was moved to an earlier moment (nothing else changes: one `reorder` is left over); and *One `loss` less*, below. The index of a take: section 2.
2. *The steps passed over ask nothing of these answers.* While `c` holds a place nothing moves, so no step of the component in `c`, and no arrival, is passed over. This is what a redelivery needs that the broker sent while the component had the message, and that is still on its way when the component answers: it can be rejected, or answered by the record, or
   lost, or the component handles it, holds it, and answers in a later step. Each of these comes before the move, and with `order none` or for a `reorder` the broker can take the later answer first: `x` is stale from then on, and this order is kept. After the move `c` holds no place, and with no `dup` the broker sends nothing again while an answer of `c` is on its way (rule 2),
   and no new message of its key while it keeps this one. So one step can be passed over that puts something on its way to `c`: a new message, once the broker is done with the last one. All that is moved over it is stale by then, or is what made the broker done, and that stays before it. The new message asks nothing of the queue of these answers, and `c` holds a place again, until the next move.
   The peer sends nothing else there: that is the hypothesis.
3. *The step moved* has no event (rule 6), changes `c` and one budget alone, takes no time, and disables nothing after it: it frees room.
4. *A late `Ack` that comes after all* (rule 10) while an answer `x` of `c` that is moved is still on its way, sent before that `Ack` or after it: by the argument of Lemma L let it come before the step after which `c` holds no place; or, where its time ended only after that step, or that end is moved to there, let the broker take it from the queue in the place of ending its time. (That needs no `reorder`: a time ends only for the first of the queue, or with `order none`, rule 9. An `Ack` that was lost for a `loss` leaves no mark, so it does not come after all.) `x` is then stale, as it was when the `Ack` came. So no step of rule 10 is passed over that needs the mark which taking `x` ends. A late `Ack` that comes later than `x` is taken, with `order none` or for a `reorder`, comes later in the new run too, and the mark is there
   at least as early.

*One `loss` less.* On a port in order, a late `x` behind a stale answer can be lost only for a `loss`, and the message then has no mark: rule 9 ends the time of the first of the queue alone. In the new run the stale answer was taken before, so `x` is the first, and its time ends for nothing. The new run has the same events, one `loss` more to spend, and a mark on the message `J` that the broker keeps.
A mark only adds steps, so the rest of the run is still possible. But `checkState` reads it ("Is anything to come?"): the end of the first run can be a deadlock where that of the new one is none. That deadlock is found on another run: let the broker take `x`. Each later delivery of `J` that the component handled is then one of a new message of the client with the fields of `J`, which the client may send there, since
both sides are at the same place of the protocol; its count is lower, so it is not given up sooner; a delivery that was rejected, or answered by the record, is left out. If `J` waits at the end, the client sends a message that it may send at that place, and the `loss` that was saved loses it: it waits without a mark, as `J` did. (It need not be a message like `J`: where `J` is a `More` and the protocol goes on with a `Job`, it is a `Job`. A message that waits without a mark is nothing that is to come, whichever it is.) If the client may not send, nothing is to come there either. In both the component still owes its answer.
Several steps of a run can be so. Each of them saves one `loss`, of the budget that it spent before, and one is needed for each message that still waits at the end. So there are enough, also where ports share a budget: `test/broker-gates.ts` plays the two runs with two ports, for a `loss 2` of both and for a `loss 1` of each (`savedTwice`).

One event can depend on `x` staying: `queue_full`, when a later answer of `c` finds the queue full. It ends the run, so it is of
one conversation: the `+ 1`. With `Deliver` the `Ack` and the `Nack` end the component's part and are not counted against the
queue, so there is none. In the run so made a conversation that does not wait holds a place, or is charged, or is
that one. (From the step after which `c` holds no place to the last of its settlings `c` does not wait yet. No other step comes between, so it counts there for the place that it just left.) The client opens a conversation, and the broker sends into one that the component is not in, only while fewer than `max` places are held (rule 3), or for a `dup`,
which charges it. Where the component cannot speak first nothing else takes a place, so at most `max` conversations that are not charged hold one, at every moment. Where it can, it opens conversations itself, up to `max` that it is in, beside those with a message on its way: more than the bound can then be in progress. But the client opens only while fewer than `max` places are held,
those of the component's openings counted, so right after its opening the bound stands. ∎

**The bound is asked where it stands.** The search asks it in two places: when the client opens a conversation, and when a message that the search forgot comes back (R2 to R4). On a port whose component may speak first no message is forgotten (R1), so there the client's opening alone is limited. The component's own openings are never limited, and neither is a `resend` for a
message that the state has: it needs no place, and can be the seventh in progress where the bound is six (`speaksFirst` in `test/broker-gates.ts`). So no step is missing: where the component's openings leave more in progress than the bound, all `max` places are held, and `E` lets the client open none either. `checkState` asks the same (`mayOpen`), also in a state that
no moved run has: a conversation that does not wait and holds no place has an answer on its way, which is to come, so where the bound alone stops an opening the answer of `checkState` is the same. Lemma S then maps the run to one of `A`, in which at most those conversations do not wait (Lemma M3).

Where the answers cross there is no bound, and the search may not end (J3). `viz run` has no bound. A port without a broker keeps
its `max + 1`, where the runtime itself puts off an opening.

**Lemma T (some answers first).** On a port with the protocol of `Deliver`, in order, with no `dup` left and no time: when the
component is out of `c`, nothing is on its way to it and one answer `x` is on its way, the search takes "the broker takes `x`"
alone; with a `loss` left and `x` not stale, that and "`x` is lost"; with `x` late, that and "its time ends" (rule 9); and with a `reorder` left and a mark on the message, also "the broker takes `x` past the marked `Ack`", which spends it: these alone. *Proof.* By steps 1 to 3 of Lemma C whatever
happens to `x` may happen now, and these are all that can. (A port has at most one budget of each kind, so a loss or a `reorder` that is moved spends the one it spent before, or none: "One `loss` less" in Lemma C.) A run in which `x` stays for ever is a prefix of one in which it is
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
*Proof.* (The index of a take: section 2.) Take the first late `Ack` that rule 9 loses, of a job `J` of key `k`. In the new run the broker takes it, so `J` is over there, and the client may send under `k` again. What the first run does with `J` after that is changed as follows; the rest stays.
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


### 4.1 The search as a whole

Lemma S speaks of a run of `E` and of what `A` forgets, Lemmas C and T of runs of `E` alone. The search does all of it at once, and it also drops entries of the memo of the pure externals and used keys, leaves out takes
(section 2), and stores one state for each canonical form. This section puts them together. "Without a cut" is: no run of a handler asks for a 13th external result. Lemmas N1, N2 and N3 are those of
[search-forms.md](search-forms.md): a one-to-one renaming commutes with the step; lists without an order may stand in any (with the rule R-agg there, for an aggregate that calls an external that a property names); a dropped entry of the memo changes nothing that can be reached.

**The memo and the used keys.** After each step `A` drops an entry of the memo when an opaque or ordered argument of it is *absent*: nowhere in the state but in the used keys, `wk` and the memo itself. When a message is
forgotten the test is made once more, so its key and body are gone by then. A used key goes by the same test. `none` and arguments of finite types drop nothing.

**Lemma M1 (Lemma S with the memo).** Without a cut, Lemma S stands for `E` with its whole memo and its whole list of used keys, when "`t` is `s` but for" is read with two clauses more: each memo entry of `t` is one of `s`, and
each used key of `t` is one of `s`, by the names that relate the two states.
*Proof.* Those names are one to one on the values that `t` has, and an entry of `t` has only such values. The clauses hold at the start.
- *A call of a handler.* `s` and `t` run the same handler with the same values. If `t` answers from its memo, `s` has that entry, and the answer is the same. If `t` does not, the answer is free there: take the branch with the
  answer that `s` has or gets. The entry that `t` adds is then one of `s`.
- *Which values the memo and the used keys have* is read by the choices of a `for each` and by `new`. For a value that `s` has only there, or in a forgotten message, `t` offers one choice more, and its answer "not watched" is
  the step of `s`. What is new for `s` is new for `t`; `new` asks it of the state before the step.
- *A message comes back.* It may have a new name in `t` for a value that `s` had all the time. That value was absent in `t`, or its name would have been offered, so no entry and no used key of `t` has the old name.
- *An entry or a used key is dropped in `t`:* the clauses ask nothing then.
- *A used key* is read by one guard: a key that closed opens no other conversation, and gets no further message of the client. `t` has fewer of them, so it has each such step that `s` has. `checkState` reads the same guard. The key of a
  conversation of `t` is present, so it is a used key in `t` exactly when in `s`; and for a new conversation a new key does, in both. (`key fresh` and a broker are never on one port: `type.rr_port_side`.) ∎

**Lemma M2 (Lemma X with the memo).** Without a cut, a trace of `A` without a return is a run of `E` with its whole memo and its whole list of used keys, up to names.
*Proof.* Add to the invariant of Lemma X: *each memo entry, and each used key, that `E` has and `t` has not has a value that no name of `t` stands for.* As there, a name that comes into `t` anew stands in `E` for a value that `E` never had
(an ordered one in the same gap: there is room in every gap).
- *An entry is dropped:* one of its values is absent from `t`, which is the invariant. A value that no name of `t` stands for stays so: what comes into `t` is new to `E` or was in `t`, and nothing takes a value from a forgotten message, since nothing returns.
- *The choices of a `for each`, and `new`,* ask whether a value is in the state (`new`: in the state before the step). One that is in `t` is in `E`, and one that comes into `t` anew is new to `E`. So the choices are the same.
- *A call.* Its arguments are values of `t`, or are made in the step and new to `E`. So an entry of `E` that answers it is one of `t`, and `E` and `t` answer alike or are both free.
- *A new conversation on a port with `key fresh`:* its key is a value of `t`, so it is a used key of `E` exactly when of `t`. ∎

With a return Lemma R stands as it is: what is reported is what `viz run`, with its whole memo, gives. An answer of the trace that is not the one that `E` remembers refuses that choice of the message, and if none fits the second search decides. That
search keeps every waiting message, so its values are present, and by Lemma N3 it may drop the entries that it drops.

**What the search leaves on its way.** On a `dedup` port the record can answer a redelivery of a message that `A` has forgotten whole; no handler runs, and `t` stays (Lemma S). `s` then has on its way copies of that message, or their recorded answers, that `t` has not. Call
them *leftovers*. While the broker has that message, the key is one that `t` has forgotten too, and nothing of it is read in `t`. When it is over, a new message of the key may come, and `t` gets a conversation in which `s` has the leftovers as well. By then all of them are stale. So this is part of the relation of
Lemma S: *a conversation of `t` is that of `s` without its leftovers*; and a message waits in `t` when in `s` it would without them. What reads a leftover in `s`:

| What reads it | What it does |
|---|---|
| the room of a queue, `queue_full` | nothing: a copy is not counted, and a recorded answer is a copy |
| a redelivery, the give-up, the places of `max` | `s` pays a `dup`, or waits for a place, where `t` does not. So `s` has fewer of these steps, and `t` has as much left of each budget, or more |
| the order of a queue; the end of the time of a late `Ack` (rule 9); rule 11 | in `s` a leftover may have to go first, or a `reorder` is spent to pass it. In `t` the message behind it is as far in front or further. A stale answer is ignored before rule 11 is asked |
| its delivery, its take, its loss, its copy | no event and no handler. The record answers, the broker ignores it, and `t` stays |
| the checks on a state at rest | nothing: with a leftover on its way `s` is not at rest |
| **a late `Ack` (rule 10)** | **`s` may have it because a leftover is on its way to the component, while in `t` the message waits.** The key is then free in `s` and not in `t` |

The last row is why Lemma L has its second part, and why that part comes first below. A run of 13 steps has it, with `reorder 1` and with `order none`: the search follows that run and has no step for its last one (`test/broker-lemmas.ts`).

**Lemma M3 (C, T and S on one run).** Let a run of `E` have an end: a violation in its last step, a last state in which `checkState` finds a failure, or a goal that is reached. Then `A`, with its bound and with Lemma T, has a run with the same events, but for the give-ups that nobody sees, and the same kind of end.
*Proof.* (For a state at rest "the same end" is up to the give-ups of Lemma Q.)
*First* apply the second part of Lemma L. In the run `ρ` so made each late `Ack` that comes after all comes while the component is in the conversation or a delivery of that same message is on its way.
*Then* apply Lemma C, for one port after the other. On each port where the answers do not cross at most `room` conversations do not wait: at every moment, or, where the component may speak first, right after each opening by the client. (For the second port it only settles answers earlier, which leaves no more conversations on the first.) `ρ` keeps what Lemma L gave it: Lemma C
moves takes, losses and ends of time of answers, and a late `Ack` only to a moment before the step after which `c` holds no place, so while the component is in `c` or something is on its way to it; or it makes it a take from the queue, which is no step of rule 10 (its point 4).
*Now* build the run of `A` along `ρ`, and change `ρ` on the way. Let `s` be the state of `E` and `t` that of `A`, related by Lemma S, with the clauses of M1 and with leftovers. In each round one of these happens.
1. *Lemma T lists nothing in `t`.* Take the next step of `ρ`. Lemma S names the step of `A` for it, or lets `t` stay. The bound does not take that step away. It is asked for an opening by the client, and for the return of a forgotten message, which no port has whose component may speak first (R1). The conversations of `t` that do not wait are such conversations of `s`, and after such a step there are at most `room` in `s`, so `t` had fewer before.
2. *Lemma T lists steps in `t`,* of the port `p`. No `dup` is left there in `t`, so none in `s`. The conversations of the listed steps do not wait, so `s` has them too, and they are the same but for leftovers. (The word "refused" can differ only at a message that waits or is on its way to the component.) Take among their answers the
   one, `x` in `c`, that is settled first in the rest of `ρ`: taken, lost, or its time ended; or any one if none is. If leftovers stand before `x` in its queue, the broker takes them now, in their turn. They are stale, so nothing else changes and `t` stays; where `ρ` settles them later, that step goes.
   - *`x` is settled later in `ρ`.* Move that step to now. (Where it was a loss of a late `x` behind a stale answer, it costs none now and leaves a mark: "One `loss` less" in Lemma C says why the end is still found.) Between the two moments nothing touches `c` or needs `x`, which is the proof of Lemma T; and no late `Ack` of `c` comes between them, since by the first part it would need a delivery of its message, and with no `dup` left the broker sends none while `x` is on its way, or `x` is stale and its take
     changes no mark. The step is one that Lemma T lists in `t`, which has as many `loss` and `reorder` left as `s`, or more; or it is the loss of a stale `x`, and then "the broker takes `x`" does the same and spends nothing.
   - *`x` is not settled in `ρ`.* Add "the broker takes `x`" now. The rest of `ρ` stays possible, by the same argument, and has the same end: a state with `x` on its way is not at rest, so the end was in the last step or in a read that has no value, and no such end asks for `x`. (`queue_full` does not count an answer that ends the
     component's part on a port with the protocol of `Deliver`; `too_many_conversations` counts the conversations that the component is in.)

   In both cases the bound still holds in the changed `ρ`: a settled answer leaves `c` waiting or gone, so at each moment no more conversations do not wait than before.

Each round makes one step of `ρ`, which gets longer only by the takes added, at most one for each answer sent. So it ends, with the end of `ρ`. ∎

The choice in 2 is by what `t` lists and not by what `s` would. The two can differ: `t` may have a `dup` left that `s` spent on a message that `t` forgot, and Lemma T then looks at another port in `t` than in `s`. A proof that first gives `ρ` the form of Lemma T and then maps it by Lemma S would fail there.

*The last message of a conversation.* With no `dup` left `A` also drops the last message that is kept for a copy. It is read by `resend` alone, which needs a `dup`; by the choice of a message id, which is a name; and by the rule that keeps a `dedup` record, which keeps it also for the message at the broker and for a copy on its way. So nothing is lost.

**The takes left out under `order none`.** Say that two states are *alike* when they are equal but for the order of the messages in the queues of ports with `order none`, in each conversation and each direction, and for the names of message ids. Lemma R3 of [reorder-takes.md](reorder-takes.md) says that alike states offer alike actions with
alike results. It reads the rules of the spec without a broker. A port with a broker is one that the component provides, so a copy is not discarded unread, Lemma R5 is not about it, and a message has an id only with `dedup`, on the way to the component; and so has an `Ack` of rule 12, which Lemma K2 is about. A `reorder` never covers a port with `order none` (`type.reorder_on_order_none`).

**Lemma M4.** Lemma R3 stands for a port with a broker. *Proof.* By what each rule of section 1 reads of a queue.

| Rule | What it reads of a queue | Its place? |
|---|---|---|
| 1, a new message | the number of originals, against the contract's `queue` | no |
| 2, a redelivery | whether both queues are empty, else a `dup` | no |
| 3, the places of `max` | whether the queue to the component is empty | no |
| 4 and 6, the `Ack` and the last `Nack` | the message taken; *every* message left becomes stale, and none has its mark any more | no |
| 5, a `Nack` | the message taken | no |
| 7, the dead letter | as rule 2; every message left becomes stale | no |
| 8, a stale message | its own mark, which goes to the conversation when it is a job | no |
| 9, the time of a late `Ack` ends | the message's own mark. In order it has to be the first; under `order none` any index will do, and it is listed for each | no |
| 10, the late `Ack` comes | the marks of the kept message, whether the component is in the conversation, whether the queue to it is empty | no |
| 11, refused, or passed for a `reorder` | the first place, but only on a port in order | not under `order none` |

- *A copy that is taken before its original* (only with `dedup`) is taken as the message, and the original becomes the copy. The two have one text but for the mark of a copy: one id has one body; a message to the component is no late `Ack`; and all of them become stale in one step, after which nothing more is sent of that message but copies of the
  last message, which is stale too. So taking either gives the same message and leaves the same messages.
- *The answers.* Two answers of one name in a queue may differ by their marks (a copy, stale, late). All three are in the text, so one index is listed for each.
- *What a handler sends* goes to the end of a queue, and its mark is read from the conversation, the kept message and the message that the step delivers. `queue_full` counts originals.
- *A timeout of the contract* takes the component out of the conversation and leaves both queues as they are. *The checks on a state* ask whether a queue is empty, and count originals. ∎

**Lemma M5 (alike states, and what is forgotten).** States that are alike before `A` forgets are alike after. *Proof.* A message waits only when both queues of its conversation are empty, so the same ones wait in both. A key is named or not, and a value present or absent, by the *set* of the values in the state. The text of a kind has no queue: it has
the names of the answers on record, in the order in which one step sent them, and the late `Ack` of rule 12 after them. The list of conversations keeps its order, since only messages inside a conversation have moved, and which of several of one kind stay is decided by that list. A `dedup` record stays by a set of ids. ∎

**Corollary (M3 with the takes left out).** Lemma M3 stands for `A` with the list of takes of section 2. *Proof.* With a `reorder`, and where only a text beside its equal is left out, the listed take leaves the same state (Lemma R1). Under `order none` relate `s` and `t` by the relation of M3 *up to alike*: no clause of it reads a place there. A step of `ρ` that takes a
message at some index has in `t` one that takes a message of the same text, at the index that is listed; by M4 the results are alike, and by M5 they are after forgetting.
- *Lemma L, second part,* takes an `Ack` from its queue, at whatever index it is. No `reorder` is asked for under `order none`. The relation has leftovers there as in order, and only rule 10 reads them.
- *Lemma C.* The conversations that do not wait are the same in alike states, so the bound says the same. The step that it moves settles an answer that is in its queue, at whatever index.
- *Lemma T* looks only at ports in order. Its steps change nothing in the queues of the others, so in alike states it lists the same ones.
- *Lemma Q and the end:* the checks on a state are alike by M4. ∎

From `A` to `E` nothing is needed: a take that `A` lists is one that `E` lists. (One cost and no fault: an original that became a copy has its keys in another order than a copy that `dup` made, so the step function, which compares texts, may list two takes that are one. The stored form writes the keys in one order, so no state is stored twice for it.)

**What only the search has: kinds, names, lists.**

**Lemma M6 (one text, one message).** Let two conversations of a port wait without a key and have one text of a kind. Then they are equal but for message ids, and no step tells them apart. *Proof.* The text has the peer's side, the message's name, its fields, its mark, its count, whether a last message is kept, and the names of the answers on record. It leaves out:
- the component's side, the clock of a timeout and both queues: the component is out of the conversation and nothing is on its way, so they are the same in both;
- *the last message:* it is the one that the broker keeps, since a new one is sent only when the broker keeps none; so its fields are those of the text. It is stale exactly when the last `Nack` was taken, that is, when the count is above `N`;
- *the word "refused"* and the opaque and ordered fields: taken out before the text is made; *the fields of the answers on record:* made "none" (Lemma D: nothing reads them);
- *the ids:* only compared, within one conversation and its record. ∎

So it does not matter which of several alike stay, which of them returns, or in what order they are listed. (Which of them stay does decide the order of the records that are left: Lemma M8, and [item3-proof.md](item3-proof.md), section 6.)

**Lemma M7 (names).** Lemma N1 holds for the search's list of actions and for what it forgets, up to which new name is taken. *Proof.* R1 to R7 and Lemma T ask one of three things of a name: whether it is in some part of the state; whether it equals a key or a watched value; whether it is new. A renaming keeps the three. R7 asks for the type of a place too, which a
renaming keeps. The kinds are sorted and counted by a text with no opaque and no ordered value. The marker of R2 is one bit for a port. Lemma T reads whether queues are empty, marks and budgets. Of the new names a return takes the first for the key; its fields then take any name, that one and other new ones included, so each pattern of equal and different names is
there once. ∎

**Lemma M8 (lists).** Lemma N2 holds for the list of the conversations of a port, for `wk` and for the list of the `dedup` records. *Proof.* A conversation is found by its key, and one without a key by Lemma M6; `wk` is asked for membership; a record is found by port, key and id. Lemma T lists every conversation that it may, and not the first. ∎

**Theorem NB (the whole search; serial, without `--accelerate`, no limit, no cut).** Let the search of a program with a broker port and without time end. (No limit: none of `--max-states`, and none of the runs of one step, whose result is `inconclusive` with the code `limit.step_runs`.)
1. If it says `proved`, no run of `E` has a failure, and each goal is reached by a run of `E`.
2. If it reports a failure, a run of `E` has a failure of that kind and property, and the steps given are such a run.
3. If it says that a goal is not reached, no run of `E` reaches it, and no run of `E` has a failure.

*Proof.* *It says something of the whole search, and there was no second one* (1 and 3). Then every failure that was met had a run, or there was none: with one that had no run the second search follows before a proof, or an unreached goal, is given. Let `E` have a run to a failure. By Lemma M3 with its corollary, and by M6 to M8 for one stored state for each
canonical form, `A` has a run with the same end, or, for a check on a state at rest, an end that Lemma Q relates. The search would have met it, and has met none. That a goal is reached is Lemma X with M2, or Lemma R. That one is not is Lemma M3 again.
*It reports a failure in the first search* (2). Earlier failures may have had no run; this one has: without a return Lemmas X and M2 give it, and Lemma Q the give-ups at its end; with a return `viz run` gave it. Nothing is said of the earlier ones, and nothing has to be.
*A second search runs.* It starts when a failure or a goal has no run, at the end or after 20 such failures. After the first failure without a run in a state the other failing steps of that state are passed over; nothing is concluded from that, since the second search follows. It forgets no waiting message, so it is `E` with the bound of Lemma C, the order of Lemma T and
the takes left out: Lemma M3 with the identity in the place of Lemma S. No trace of it has a return, so what it reports is a run. ∎

For `--brokers native` the theorem is in item3-proof.md, section 6. The theorem does not say at which level the failure is found (Lemma T takes answers early), and says nothing where the search does not end (J3). What it leaves out is J11.

**What must be looked at again** when it changes: `take`, `timeEnds`, `lateComes`, `passesLate`, the line of rule 11, `gone`, whatever marks one message of a queue and not all (M4); `kindText` (M6); `unwatched`, `hasKey`, `settleFirst` (M7, M8); what a delivery that the record answers leaves on its way (M3).

### 4.2 The `Ack` of a later step in the record

Let `E°` be the step function without rule 12, and `E` the one with it. `J` is a message that the component took, `x` its late `Ack`, `σ` the step that sent `x`, and `y` each `Ack` that the record gives again.

**Lemma K1 (what is new in a step).** Rule 12 changes three things, and no other: the record of `J` in the step `σ`; the id that `x` has while `J` is at the broker; and `y`, which is a copy, not late, sent by the step that takes a delivery. So `y` is what a record of a first step that sent `Ack` gives: the lemmas have such answers already.
*Proof.* By the lines of the step function: `sendConv` changes the record, for a message with the mark `l` and no other; `deliver` gives what the record has, whatever it is; `gone` takes the ids off. ∎

**Safety.** *The broker takes an `Ack` of `J` only if the component sent one for `J`.* The record of `J` gets an `Ack` in a step in which the component sends one, while the broker keeps `J` and the component is in the conversation of `J` (`gu` is not there). It is read by deliveries of `J` alone, by its id. And what the record says again is taken by a broker that keeps `J`, or is stale. ∎
*No handler runs for a delivery that was answered from the record before,* since the record is made and dropped as before. ∎

**Lemma K2 (one answer in one queue).** Let `x` and some `y` be on their way together. Whichever the broker takes first, the state after it is the same but for what is stale. *Proof.* All are an `Ack`, of one message, so rule 4 applies to each at any place of the protocol: the broker is done with `J`, all the rest is stale, and has no id and no mark any more. If a `y` comes first it is the message, and `x` is the copy: that says who takes room in the queue, and
an answer that was taken takes none. If `x` is lost, or its time ends, each `y` stays a copy. ∎ (Without the id, `x` would take room for ever after a `y` that overtook it: 21 of 6,000 random programs were `queue_full` by that in a first form of the rule.)

**The lemmas, one by one.** Each has to stand for a record that changes after it was made, and for a `y` beside `x`.

| Lemma | Why it stands |
|---|---|
| F (the search ends) | the record has at most one `Ack` more, with its fields made "none" as those of the others; the ids are compared, and there is one for `J` |
| N (the last `Nack`) | after it all is stale, `y` too |
| L (when a late `Ack` can come) | the `Ack` that is moved was sent before the moment that it moves to, so its record is made. The broker is done with `J` earlier: what the component sends for `J` after that is stale and changes no record. Deliveries of `J` that are left are stale, and so is what a record answers to them, however many answers these are |
| S (`A` misses nothing) | in `σ` the component is in the conversation of `J`, so `J` does not wait and `t` has it, with its record: the same step. If `J` waits later, its kind has the names on record, the `Ack` too (R3). If `t` forgot it whole (R2), a delivery is answered in `s` with no event and `t` stays; "is acknowledged" is in that case already. The leftovers of 4.1 are copies and answers of a record: `y` is one |
| D (the record in a kind) | its step 4 makes all other sends of `J` right after the delivery that is handled, so before `σ`: they are answered with nothing, for no `loss`. The late `Ack` is taken, or its time ends for free, as there |
| C, T (the bound; some answers first) | a `y` is moved or taken as an answer of a record that has an `Ack`. Without a `dup` a `y` stands beside `x` only when the redelivery was sent before `x`. Lemma T asks for nothing on its way to the component and for one answer alone, so it lists nothing in `c` while the redelivery is on its way or both answers are there, and what it says of `x` holds for the one that is left. In Lemma C both ends move to just after the delivery that made `y`, in the order of the run, since until it arrives it holds the place (rule 3). Whichever of the two the broker takes first is the answer (Lemma K2) |
| X, R, Q, U, M1, M2 | they read no record, or read it as a part of a message that both sides have |
| M4, M5 (alike states) | Lemma K2 for a take of `x` or `y`. The late `Ack` is the last of the record in both states, wherever the messages stand in the queue |
| M6, M7, M8 | the names on record are in the text; the ids are only compared, now in both queues of a conversation, and both are empty while it waits; the record keeps its place in the list |
| W (without `dead_letter`) | Lemma K3 first, then W as it is |
| Theorem NB; item3-proof.md, section 6 (`--brokers native`) | layer B takes the ids of both queues and of the records as names, whatever messages they are of, and the messages of a record one by one. Layer C, which is not built, is for ports where a component only replies in the step that takes a message (its condition c3), so rule 12 is never used there |

The BDD engine (E4) takes no program with a keyed form, so none with a broker's port; the explicit search (E2) is the one that this section is about.

**Lemma K3 (what the results can lose or gain).** Say that a contract is *plain* when the component sends nothing but `Ack` and `Nack` in it, sends nothing after one of them until the client's next message, and has the `Ack` in each state in which it owes an answer, always to the same state. (`Deliver` is plain.) On a port with such a contract the runs of `E` and of `E°` have the same sequences of events, at the same instants, with the same budgets left or more; and an obligation is open at the end of one where it is at the end of the other.
*Proof.* Such a component sends one answer for `J`. If that is `x`, the record of `J` is empty until `σ`, and nothing else is ever sent for `J`.
- *From `E` to `E°`.* Take the first `y` that the broker takes while it keeps its message `J`. (If there is none, each `y` is lost or stale: leave them out.) At that moment `x` was lost, or its time ended, or it is still on its way. Let the broker take `x` there instead: in the place of the loss or of the end of its time, or in the place of `y`, where `x` is at least as far in front as `y`. What may stand before `x` in its queue is stale, and is taken first. The peer's side is the same after both, by the condition on the contract.
  The deliveries of `J` between the two moments are left out: each was lost, or answered from the record, with no event. The broker kept `J` in between, so no new message of the key came and no dead letter. From the take of `y` on both runs have the same state but for what is stale, and the first has no less on its way. Do the same for the next such message.
- *From `E°` to `E`.* A delivery of `J` after `σ` is answered with nothing in `E°`, and would be with `y` in `E`. Move all of them, with the redeliveries that they are of, to just before `σ`, after what is still on its way in the conversation there. The component is in the conversation, so they need no place; they are answered with nothing; and they have no event and take no time. The count `nk` after `σ` is what it was in the end. So the rest is possible as it was: the end of the time of `x`, and the dead letter after the `N`-th delivery.
  Where the late `Ack` came after all (rule 10), let the broker take `x` from the queue in the place of ending its time, as in Lemma L.
- *The end.* In both the component is in the same state, and each client may send what it may send in the other. ∎

*What does change on such a port:* a deadlock can be gone. Where the broker ended the time of `x`, and the component would reject `J` or the record answer it with nothing, `E°` has a broker that refuses the `Ack` for ever. In `E` the next delivery brings `y`, and that it comes in time is A11, as for a component that answers in its first step. So a program that was a `deadlock` can be `proved`, and names `answer_in_time`. No other verdict changes. The number of states does, a counterexample can take other steps, and A11 is listed for more ports.

*On another contract a result can change in the other way too.* The broker can take `y` at another place of the protocol than the one where it would have taken `x`, after messages that the component sent behind `x`. With `W ! Part -> V`, `V ! Part -> U`, `V ! Ack -> H`, `H ! Part -> G`, `U ! Ack -> F`, and a client's message `More` from `F` alone: a component that sends `Part` in one later step, and `Ack` and `Part` in another, had `never jobs?More` proved. Now the broker can miss the `Ack`, take the second `Part`, and get the `Ack` at `U`. It is then at `F`, and its client sends `More`.
That run is real: such a broker did get these three messages in this order. No proof rests on Lemma K3; the search looks at the runs of `E` themselves.

*Checked.* The step function against the model of `test/broker-model.ts`, which has rule 12 from its text: 960 random setups with `dedup` and an answer in a later step, 549 of them compared whole, in none another sequence of events or another deadlock; the rest stopped at a limit. The step function with the rule against the one without it: the same setups, 590 compared whole, in none another sequence of events; and 12,000 random programs of a component `per` key on 3,249 shapes of a contract, plain or not, which says a part of its answers in one later step or in two: no other verdict, kind, property or counterexample.

### 4.3 The contracts on which something is proved

The step function has the client's side of a conversation as one place, `ev`. It does not follow it whole: the place goes back to the start when the broker gives the message up, and when nothing of the
conversation is left; and what a component sends in a conversation that it opened itself is stale, so the client does not see it. On a contract where these differ from what the client may do, a run is
missing, in `E` as in `A`. Say that a contract is *closed* when (1) the client sends in the initial state alone, (2) the component never sends there, and (3) each `Ack` leads to the
initial state or to an end. An *end* is a state that nothing leaves: no transition, and no timeout of either side (`isFinal`). `viz check` answers `proved` only when each port with a broker has a closed contract (`clientGoesOn` in `src/check/explore.ts`); else a search without a failure is `inconclusive`.

**Lemma P (the client's side on a closed contract).** In every state of `E` between two steps, in each conversation of such a port for which the broker keeps no message:
(a) the client is at the start; (b) everything that is on its way is stale, the last message sent too, and so is the conversation that the component is in, if it is in one.
*Proof.* By induction. A conversation that opens has nothing on its way, and is at the start. By (2) no component opens one, so the client's message does, and the broker keeps that. Take a step of a conversation without a kept message.
- *The client sends.* The broker keeps that message from then on. (By (a) and (1) it sends from the start.)
- *An answer is taken or lost, a copy is made, or a copy is delivered.* What is taken is stale and does nothing (rule 8); a copy of a stale message is stale; and a component that takes a stale message is in a stale conversation, in which each answer is stale. The place of the client does not move.
- *A step of the component* sends in a conversation that it is in, by (2), so its answers are stale. *A timeout* ends the component's side alone.

Take a step after which the broker keeps no message any more. All that is on its way is made stale in that step, and the component's conversation too: that is (b). There are three such steps. The take of an `Ack`, late or not (rules 4 and 10): where the client's place has that
`Ack`, it leads to the start or to an end by (3), and an end is the start of the next conversation: the step function puts the place back there, where nothing leaves the state (`tidy`). Where only a timeout leaves it, it does not, and (a) would be false; so such a state is no end in (3). Where the client's place has no `Ack`, the client goes back to the start. And the dead letter (rule 7), after which it is at the start. ∎

**Corollary.** While the broker keeps a message, the client sends nothing (rule 1). While it keeps none, the client may send what the contract has in the initial state, whatever is on its way. So what it may send is a function of whether a message is kept, and of the places of
`max`, and no take, loss or end of time of a stale answer changes it. A conversation with stale answers alone, and none at all, let it send the same.

*What stands with it, as written.*
- *Lemma C, point 2:* "the new message asks nothing of the queue of these answers" is the corollary. By (2) the component opens nothing, so the client's message is the only thing that is put on its way. *Point 4:* moving the late `Ack` can change the place at which the broker takes it. On a closed contract an `Ack` leads from each place to the start, so
  the state after it is the same. On another contract point 4 is false as written: with `W ! Part -> P`, `P ! Ack -> V`, `V ? More -> E` and `order none`, the `Ack` taken at `W` leaves no `More`.
- *Lemma L* changes the moment at which an `Ack` is taken, and the client's place after it is the same by (3).
- *Lemma T* is for `Deliver`, which is closed. *Lemma M3* uses L, C and T as they stand.
- *Answers before the `Ack` that are neither `Ack` nor `Nack`* need no condition. Such an answer moves the client's place while the broker keeps the message, when the client sends nothing.
- *The contract's timeouts* need no condition but the one in the word *end*. Each leads to an end (`type.timeout_not_final`), so none leads to the start. It is not a send of either side for (1) and (2): the runtime of the side that receives the message makes it. By the state that it leaves:
  - *the state after an `Ack`:* it is no end, so (3) is broken. This case was missing: "no transition" was read as "an end", with the timeout left out, and a wrong `proved` came through. With `W ! Ack -> V`, `V after 1s ? Late -> E`
    and `dead_letter 1` the model has the client at `V` until the component's time is over. A client that has its `Ack` waits for nobody: its next job comes while the component is at `V`, is refused there, and is given up. A timeout of the client (`V after 1s ! Gone -> E`) is the same, and there the component never leaves `V`;
  - *a state before the `Ack`:* the broker keeps the message. The component's side ends, what it sent stays on its way, and the client's place does not move. The `Ack`, if there is one, leads where it led before;
  - *the state after a `Nack`,* where it is not the start: the broker keeps the message, or gave it up, and then the client is at the start by rule 7. The component is still in that state until its time is over, so a next job can come there and be refused. That run is in the model;
  - *the start:* it does not come due. On a port with a broker a conversation that is back at the start is over (`tidy`, and the runtime by the same step function), so no time runs there. Without a broker it does come, so this is a run that a broker takes away.

*What each condition is for.* Without (1): `W ! Nack -> N`, `N ? Yes -> W`, with `dead_letter`: the client may send `Yes` after the message was given up, and the model has it at the start; and `R ! Hi -> S`, `S ? Yes -> W`: the model has no `Yes`. Without (2) alone, with `R ? Job -> A`, `R ! Part -> A`, `A ! Ack -> E`, `A ! Nack -> R`:
a run that a component can meet without a broker is missing with one, where an answer finds the queue full. No program is known that (1) and (3) let through and that is `proved` wrongly; that does not show that there is none.
With it Lemma P has no case of a conversation that the component opens, and neither has point 2 of Lemma C, whose text leaves that case out. Without (3): `W ! Ack -> V`, `V ! Fin -> E`: a client that does not wait for `Fin` sends the next message
while the component is at `V`, where it is refused; the model lets it wait. `test/broker-closed.ts` has these three programs and the one with the timeout, each `proved` by the search alone, the missing run of (2), and small contracts by enumeration: what a component can meet there without a broker, it can meet with one.

*What the two checks cover.* (a) In that enumeration (`test/broker-adds.ts`) no missing run can show a client that goes on where the model's client waits: without a broker the model's client waits at the same place, so the run is missing in both. Only the check of Lemma P sees that, in each state met with a broker
(`unlike`); a scene and a mutation hold it there. Leaving the timeouts out of both was why the program above was not found. (b) `test/broker-lemma-c.ts` makes the moves of Lemma C, and a step that the first run has and the new one has not is a failure. It looks at every run of every port with one key, `max 1`, `queue 1` and one send in a step, for
the 116 closed contracts that it lists: all with up to three transitions, and those with four that have a `Nack` and one timeout. More keys, a larger `max`, a longer queue and two sends in a step are samples, and some of them stop at a limit of states.
There Lemma C rests on its argument: a step that is moved changes one conversation and one budget, so the other keys and their places are as they were; and the length of the queue says only when a `queue_full` comes, which ends the run and is of one conversation. By hand `--wide` runs all that; `npm test` runs one port of every fourth contract, 29, of which 19 have a timeout.

*What a proof on a closed contract says of a client that breaks its contract:* nothing, as on any port.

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
| the same result | 30 (29) | 263 (262) |
| proved, and a violation now | 7 | 21 |
| proved, and `inconclusive` now | 0 | 22 (19) |
| a violation, and proved now (a `queue_full`, or a property) | 1 | 7 (10) |
| a violation, and another one now | 3 | 31 |
| a violation, and `inconclusive` now | 1 | 39 (35) |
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

(10) Rule 12 (the `Ack` of a later step in the record), against the version before it. A port without `redeliver` or without `dedup` has the same result, to the number of states and each step of a counterexample.
Of the 46 + 457 programs above, in both modes, one has another number of states (261, now 296; it stops at the same `queue_full`). The 12,859 programs of `test/broker-small.ts` have no `dedup`, and none changes; nor does one of the examples or of the conformance cases.
Of the programs of `test/broker-ledger-programs.ts` one is `proved` that was a deadlock ("the same, of a job with a record"), and one deadlock is found after more states; a shorter one was written for it ("rule 12: a client is answered once the next message of the key came"). On 12,000 random programs written for the rule (a `dedup` port, and an answer in one later step or in two) no verdict, kind, property or counterexample is another one, none stops at `queue_full` that did not, and those `proved` have 1.5 times the states together, 3.6 times at the most.
The other way, from `proved` to a violation, is one program written for it ("rule 12: the Ack comes behind a message that was sent after it", section 4.2).
A11 is listed where a component answers in a later step on such a port, which it was not. *The other form of the rule* takes the time of a repeated `Ack` to end as that of the late one does. It lists A11 as before; but a broker that refuses the repeat each time is in the search then, so the programs above that were a deadlock stay one. It was tried on the same programs, and has no other verdict that differs.

## 6. What the proof assumes of the adapter and of the broker

`viz check` lists these with `proved`, in `assumes`: they are for whoever writes the adapter between the broker and the component, and A12 for whoever runs the broker.
- **A1, `broker_places`.** The adapter takes from the broker no more messages than the port has places for. Else a message could
  be refused for want of a place, and the broker would count a delivery that the component never saw.
- **A5, `one_state_per_key`.** Every delivery of a message meets the state that the deliveries before it left: with several
  instances of the component, they share the state of a key, or a key always goes to the same one.
- **A6, `dead_letter_reported`** (with `dead_letter`). The adapter reports each message that the broker gave up. The event
  `p~DeadLetter` is that report, so it can come later than the last `Nack`, and the runtime learns of it in no other way.
  It can come later than an `Ack` too: the broker gives the message up, the component, which does not know, sends its `Ack`, and then the report comes. 9.4 says what a proof
  covers of such a run.
- **A7, `one_request_per_key`.** While a request of a key has no answer, the adapter sends nothing else of that key, and no request that it gave up arrives later. In a run of the model a copy, or a message out of its order, comes only where the program
  declares it, and by this duty the runtime tells a retry from a new enqueue (9.6).
- **A8, `answer_to_its_delivery`.** The adapter applies each answer to exactly the delivery that it names, by the broker's receipt of that delivery, and to no other when the broker does not have that one any more. In the model an answer to a message that is over is stale, and changes nothing (rule 8); at a real broker it could
  end the next message of the key. It says `unknown` only where the broker does not have the message any more. A receipt that is no longer good, of a message that the broker still holds, is a refusal (`lost`, 410): `unknown` for it would cost the job, since the sends that come after it are then taken for late ones and do not run.
- **A9, `one_id_per_message`.** Where the messages have ids, no two of them have the same one. The runtime knows by the id which message a delivery, an answer and a report are of. The broker of the model needs no ids.
- **A10, `enqueue_identity`.** Where the broker gives each enqueue an identity of its own, the adapter hands it over with each delivery and each report. The runtime then never takes one enqueue for another (9.6). In the model there is nothing to confuse: a message that is sent again is a new one.
- **A11, `answer_in_time`.** An `Ack` sent in the step that takes a delivery reaches the broker before that delivery's time ends. The time counts from the broker's send: the hand-over, deferrals, the step, its commit, the
  wait behind an earlier message of its queue that has not settled, the transport, retries and restarts are all in it. The answer to one delivery does not end the time of another: the adapter names the delivery in each answer, and a broker does not take an answer that names an earlier one as the answer to the last.
  With `dead_letter`, if it is false, a message that was done is given up, and a dead letter comes that the proof excludes.
  With `redeliver` alone, or before the last delivery, two more things can happen that a proof excludes: the broker takes the `Ack` while the component has the message again, and the next message of the key comes (as in rule 10); or it refuses the `Ack` each time, and the client's next message never comes (a deadlock). `loss any` covers the second, and not the first: an `Ack` that is lost is not taken afterwards.
  This is so for each delivery, not only the last: an `Ack` sent with `nk < N` that
  comes too late leaves the message at the broker, which sends it again. A component that refuses it then has a dead letter after its `Ack` (`Ack`, then `Nack`, with `dead_letter 2`), and `never p~DeadLetter` is proved of it.
  The runtime tells the breach for an `Ack` of any delivery: at the dead letter, and at the first delivery that comes after such an `Ack`, also with `redeliver` alone, where the delivery has a count (9.4 has what is told in each case, and what is not). A `Nack` of the same delivery excuses the dead letter only at the last delivery or a later one, since only such a one gives the message up.
  It is listed for a port where a handler of one of its messages can send `Ack` there; and with `dedup`, where any handler of the component can, since the step that takes a later delivery sends that `Ack` again (rule 12)
  (of a component that is not of the language nothing is known, so it is listed), with any budget of `loss` and `dup`. It was first listed with `dead_letter` alone, and not with `loss any`; four programs whose proof rests on it, and did not say so, are in `test/broker-ledger-programs.ts` ("answer_in_time: ...").
  With a budget of `loss` a dead letter, or a send after such an `Ack`, may be the work of that budget. So it spends one `loss`, and the runtime names the assumption where none is left (4.8 of item2-proof.md, "The `Ack` that is not heard of").
- **A12, `kept_until_answered`.** The broker keeps a message that it delivered until it takes the `Ack`, or has made its last delivery with `dead_letter`. It does not remove one before: for its age, for want of space, by a purge or, without
  `dead_letter`, after a number of deliveries. This is rule 1 of the ledger, which sends no other message of the key before. If no other message of the key follows, the run is one of the model all the same, of a broker that does not send the message again. If one follows, it is not:
  a worker that refused job a then has job b, and a property that is proved can fail there (`test/assumes.ts` has the program and the run). `loss` does not cover it: with any budget the message that was lost stays at the broker, which sends no other of its key.
  The runtime tells it, where it is told of it or sees the next message of the key: `message_dropped`, `message_replaced` (9.4, 9.5).

A7 to A10 are the duties of 9.7, which the runtime cannot see kept, or not each time. They change no verdict: the model is the same, and `assumes` says what a proof already rested on.

That the broker keeps to its declaration is the assumption of docs/spec.md's table.

## 7. Open items

- **J13, a message whose window has passed comes again for ever, and a goal can rest on a value that changed.** A program: a component refuses a job for two hours and then sends `Again`; the job has a field `time[0s..1h]`, and the goal is `reach bell!Again`.
  It is `proved`, and in the runtime each delivery after the first hour is rejected, whatever the value was. No property that is `proved` is false for it: the broker that keeps the value has one of the runs of the search.
  Solutions: (a) a warning of `viz check` for a port with `redeliver` and no `dead_letter` whose message has a window (no verdict changes); (b) a goal is looked for again in a search where a value once outside its window stays outside, and
  is `inconclusive` if only the other search reaches it; (c) a waiting message keeps its value: exact, but each one needs a clock, which Lemma I leaves out. Done: (a), `warning.window_redelivered`, and docs/spec.md, "Brokers", tells the user. Next: (b).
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
- **J8, six changes of `src/run/step.ts` that no gate sees** (section 8; `BROKER_ACCEPTED` in `test/differential/sweep-accepted.ts` has their names, as "not held"). Each takes an action from the search, so if the
  action is needed a proof could miss a run; if it is not, the code can be simpler. No wrong result is known of any. For each family, what settles it:
  - *A late copy of a message forgotten whole* (4: the conditions of `resend` in `backs`). A proof: Lemma S by order, J7 (a): the same events come from a new message, or from one sent again. Then these steps can go,
    and the search has fewer states. A program: a run of `viz run` that ends on such a copy and that `follow` does not find; none in 800 random programs with a `dup`.
  - *Lemma T not with time* (1: `this.timed` in `settleFirst`). A proof: taking an answer reads and starts no clock, and no state is quiet, or late for a `respond … within`, only because the answer is still on its way.
    Then the condition goes. A program: with time, a violation that is reached only while an answer waits.
  - *A name that only places of another type have* (1: `wk` in `unwatched`). A proof: Lemma U for a return, that such a key and a new one give the same runs up to the names. A program: two opaque types, and a rule that
    compares a returned key with a name of the other type; the types refuse to compare them, so a proof is the more likely.
  Recommended: J7 (a) first, since it settles four and makes the search smaller; then the two of one change.
  (Where the answers cross, the search has no bound: that is now held by a test of the bound itself, `bounds` in `test/broker-gates.ts`, for each contract of a small family. Whether a program needs it is open
  with J3: 474 random programs of such contracts give the same with the bound and without, where both end.)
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
dead letter that only the broker sees (F9'-6, A6); an `Ack` whose delivery's time had ended before the broker took it (J9, rules 9 to 11).

**Closed by the runtime's part: F9'-5, a redelivery over HTTP that has the id of a request on record.** The adapters answered it from what they had answered first, so after a `Nack` that the broker took the handler did not run, no reply was
sent, and the job was never worked on again while the record was there. By 9.8 a send of the broker goes to the step, whatever the record has. The case of that time (a worker that answers `Nack`, and the same `Job` again) sends two `Nack`s now, with `serveHttp` and with `serveDurable`: named by `Message-Id`, by `Idempotency-Key` or by both, with and without a
count, with and without `dedup`. An earlier text of this item said that an adapter has to give each delivery an id of its own until then. **That is wrong now:** the id is the message's own, the same at each delivery (A9, 9.7), and another one at each delivery makes each of them a new message.

- **J12, no proof where the client's side goes on** (4.3). A search without a failure is `inconclusive` on a contract that is not closed. Solutions, which go together: (a) follow the client's side whole: keep its place when the broker gives the message up, let it see what the component
  sends first, and keep the place where only stale answers are left, with Lemma C read again for it; (b) say in the model when a client may begin a new conversation of a key while the component is still in the last one, and name as an assumption what is then asked of the producer; (c) a way to write in the contract that
  the producer waits. Each brings programs back to `proved`.
**Closed after the approval: J5, a forgotten key that is still in the state** (J6 has what is left). A message A waits and is forgotten, and the body of another waiting message
has A's key. The search offered that key as the one of a new message, which the broker of `E` does not send while it has A. A goal that only such a step
reaches was `proved`, and a property that only such a step breaks ended in the internal error "viz run does not reproduce the counterexample". A `proved` of a
property was not affected (Lemma S). R6 keeps the key alone, and by R7 a message with it is a return, on a port without `dead_letter` too: the broker does send
A again there. The programs are in `test/broker-ledger-programs.ts` ("a key that only a body names" and those after it). Such a goal is now `inconclusive`
where the second search does not end, which is so when jobs can be refused without a limit.

- **J11, what Theorem NB leaves out** (section 4.1). (1) *Time, dates and timelines.* Lemmas S, X and Q are proved with them, and M1 to M8 not. A goal that only a return reaches asks for the second search there. Solution: to add the clocks to the relation of M3 (Lemma I: no waiting message holds one) and to the renaming of M7. (2) *`--workers`.* Solution: to prove that the
  parallel search has the output of the serial one, which `test/parallel.ts` and the gate of the workers in `test/broker-ledger.ts` check. (3) *`--accelerate`.* A port with a broker is then searched with item 7's skips, whose theorem does not speak of messages that are forgotten. Solution: the relation of M3 at the state where a period closes. Recommended: (1) first, since the programs with a
  broker and time are many; then (2). For each of the three the gates of section 8 are what there is, and none has shown a failure.

## 8. Gates and mutations

- `test/broker-lemmas.ts` holds section 4.1 to the step function. *M4, M5:* states of random walks on ports with `order none`, each beside the same state with its queues in another order; and one run by hand to a stale answer beside a fresh one while the late `Ack` may come, which no walk met. *M7, M8:* states beside the same state with other names and with the search's lists in another order. In both the
  outcomes of every step are the same. *M3:* on small programs, every state and violation that `viz run` can show, up to a limit, is one that the search shows; and the run of 13 steps that has a late `Ack` where the search has none (Lemma L, second part). With four mutations.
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
  on setups with more keys, bodies that name keys, `order none`, `reorder` and copies; of the messages alike that wait, as many come back as there are, and no more (R3), and each return leaves the others as they were, with their ids and their `dedup` records, and has a record and an id of its own; each dead letter as the runtime takes it (`letter`) against the
  step of the search; the runs of rules 9 to 12 (`ANSWERS` in `test/broker-gates.ts`), each with the answers that may be lost after it and the late `Ack`s that may still come; what comes back of the jobs that wait, with the mark and without it (`MARKS`); runs with what each step says of its message, which the texts of `viz run` read, and what is left on its way, each listed action made as a step (`WORDS`);
  what the search notes of the messages it forgot, and how many alike it keeps (`NOTES`); and 143 mutations of the rules R0 to R7 and 9 to 12 and of Lemmas C, N, Q, R, T and X. By default it runs every case that was the first to catch a mutant in the sweep below; `--long` has more random programs of the
  same kinds, and the few checks that take seconds and catch none alone.
- `test/brokers.ts` has the types, the properties and the counterexamples of a broker port, against the reference search.
  `test/brokers-native.ts` and `test/brokers-orbit.ts` have the native mode.

Lemma C is played as it is written (`settled`): random runs of the broker of the proof, with `dup`, and each run again with the answers settled where the lemma settles them. Each step must be possible, with the same events and the same end, within the bound, that of the client's openings where the component may speak first; and three other readings must fail, that settle before a redelivery
arrives, charge a conversation only from the step that spends the `dup`, or ask the bound at every moment where the component may speak first. "One `loss` less" has all states of small programs against the search (`saved`).
The verdicts of random programs do not tell the bound from one less; the programs with a bell do, and these runs. One mutation has no
effect that a program can show, and is not in the list: that the dead letter of a due message costs a `dup` when something stale
is on its way (that message may always come first).

**To run whole before the pull request**, by a push of the commit to a branch `sweep/NAME` (.github/workflows/sweep.yml), or by hand on a machine that is free for them: `test/differential/sweep-rules.ts` and `test/differential/sweep-broker.ts`. Both write the same mutants of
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

**Status: written (second version), with one part open: the records of the resting conversations in durable mode (9.3, and B5 in 9.12).**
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
| the broker's identity of this one enqueue | `enqueued` | `Enqueue-Id` | a duty where the broker has one (A10). It differs when an operator sends an old message again |
| the broker's receipt of this one delivery | `receipt` | `Delivery-Receipt` | a duty (A8). The runtime does not read it: it keeps it with the answer and gives it back. One that a header cannot carry as it is (over 8,192 characters, a control character, one beyond Latin-1, a space at an end) is refused, 400: its `Ack` would never reach the broker. An adapter with such a receipt writes it in base64 |

**An answer** (`Ack`, `Nack`) names the delivery that it answers. `output` gets `answers: { id, enqueued, delivery, receipt, stale }`, and the POST
has the headers `Answers-Id`, `Answers-Enqueue`, `Answers-Delivery`, `Answers-Receipt` and `Answers-Stale`. The runtime writes them in the step that sends
the answer, in the same commit, so an answer that is sent again after a restart has the same ones. `stale` says that the message was
over when the answer was made; one that becomes stale on its way is told by the id alone.

The adapter applies an answer to exactly that delivery, never to "the message that I hold of this key", and gives back what the broker said:

| What the broker said | `runtime.settle` | HTTP answer | What the runtime learns |
|---|---|---|---|
| it took it | `taken` | 200 | L5 |
| it does not have that message any more (an expired receipt of one that it still has is the next row) | `unknown` (new) | 200 with `{"outcome":"unknown"}` | the message is over at the broker, but not how: L5 |
| it still has the message and refuses the answer (an expired receipt) | `lost` | 410 | the answer changed nothing. The broker sends the message again, or gives it up |

**`lost` has one meaning:** the broker did not take the answer, and no try of it will be taken. So a host never settles as `lost` an answer that a try may have delivered: one whose try ran out of time or whose connection broke is sent again, until the broker says one of the three. (The HTTP adapters keep to that by themselves: after such a try only
an answer of the peer ends the message. The word is the host's in `runtime.settle` and `settleMessage`.) If a host does it all the same, and the broker had taken the `Ack`, the runtime takes the message for one that is still there: with its last delivery behind it, the next message of the key makes a dead letter of a job that was
done (shown). On a port with neither `loss` nor `dup` the breach `ack_refused` came before it; with a `loss` nothing tells the host.

Shown: with `dead_letter 1` and a slow worker, `j1` is reported, `j2` of the key is turned down, and the `Ack` that follows says
`{"id":"j1","delivery":1,"stale":true}`. An adapter that went by the key alone acknowledged `j2`, which was lost.

### 9.3 What is kept, for how long, and what it costs

On a port with `redeliver`, for each conversation:

| What | Where | Bound |
|---|---|---|
| `rd`, `nk`, the stale marks `g` and `gu` | the state, as the model's | one message for each key whose end the runtime has not learned: the broker holds it, or the host has not settled its answer or not reported it |
| `kept`: the id and the enqueue of `rd`, one bit, that an answer to the last delivery has settled, the runtime's own number of the message, a hash of its key, name and fields, the marks of 9.4 (`late`; the first delivery that had its `Ack` in its step; a `Nack` of the last delivery that was refused, by its own id), after a `Nack` before the last that settled as `unknown` the `Ack`s that can be the reason and the greatest count that came since and did not run (9.4, L5), and, where L3 can use them, the states of the contract that the broker can be in | a new field of the instance, `broker` | one for each `rd`; at most the states of the contract, and the `Ack`s on their way |
| what an answer on its way answers, and one bit: a later answer showed that the broker still had the message after it (9.4, L5) | with the answer | the queues of the contract, and the `Ack`s that a contract timeout took off and the host has not settled |
| `done`: ids that ended by an `Ack` that settled as taken | `broker` | 256 for each port of an instance, the oldest goes |
| `dead`: ids that ended in another way, each with how (`dead`, `presumed`, `replaced`, `dropped`), its last count, the last count that came after the end, the marks, the hash, and for `presumed` whether another message of its key came since, and until then the states for L3, and the message's fields: with those states, and where `new` has to differ from them (a host's own `fresh`, on a port with `dead_letter`: item5-proof.md, 4.3) | `broker` | 256 of its own, so no number of `Ack`s pushes out a dead letter |
| what was on its way when the step of the last delivery ended (`kept.upto`), and by queue what the broker has passed by what it sent or reported since (`past`; 9.4, "The room"): ids | `broker`. A store written before has neither, and counts as before | the messages on their way; one that settles goes |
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
| the host settled an `Ack` as `lost` though the broker took it, which 9.2 forbids | the next message of its key, as a dead letter that is false (9.2); else the operator |
| an answer settled as `lost`, and the broker, which has the message, does not send it again yet | as in the first row |
| a contract timeout took the `Ack` off before it settled | the later settlement of that `Ack`: its name stays with `kept`, and it leaves the state's queue too (below) |
| an `Ack` settled as `unknown`, and a `Nack` of the last delivery before it has not settled (with no order: any answer) | the settlement of that one (L5) |
| a `Nack` before the last settled as `unknown`, and an `Ack` that can be the reason has not settled | the settlement of that `Ack`, the report, or the next message of the key. Until then a further delivery does not run (L5) |
| the broker removed it: age, space, a purge | a report with that reason (9.5), the next message of its key, or the operator |
| the report never came | the next message of its key; else the operator |

*The state's queue after a contract timeout.* The model of a broker's port keeps the component's messages in its queue at a timeout, since they can still
reach the broker. The runtime took them out of flight and left them in the state. A message to send is read from the state's queue at the
place that the ids in flight say, so the next one went out as the old one: a worker that refused a job, timed out, and acknowledged the next delivery had a second
`Nack` sent for it (`f9-runtime.ts`, "9.3: what a contract timeout takes off"). The fault came with the model that keeps the conversation at a timeout, so no release has it. Now they leave the state's queue with
their ids: the state from which the model's broker took them, which is a run of the model for all but the `Ack` of the message that is kept. That one stays with `kept` until it settles,
and the state has at most fewer messages on their way than the model's, so no send finds less room. Two tests check after each move that the state's queue and the ids in flight are the same messages in the same
order: `peer-worlds.ts`, in every world of the runtime itself, and `f9-runtime.ts`, in process and stored, after a dead letter, a late report and a restart from the store too.

The operator's way is the report itself, with the reason `purged`. A list of the kept messages, with their age and count, is not there yet (B2 in 9.12).

**The cost.** Today each step copies all conversations: with 50 kept messages a job took 5.4 ms, with 200 it took 16.0 and with 600 it took 41.1
(shown). So a conversation *at rest* (the component's part is over, nothing on its way, only `rd` and `nk` left) is stored apart,
by key (`rest` of the ledger), and is put back into the state when an input for its key comes. *Tested, not proved:* a step on key `k` has the same result with and without the resting conversations
of other keys. The reasons: they hold no place (A1), have no timer, and no handler can read them. (One thing reads them: a value of `new` from the host's own `fresh` is looked for in them, and refused as in the model's state, which has them: item5-proof.md, 4.3.) A handler can send on one, and where the contract lets the component open a conversation that send is a step on it: the conversation that
opens has the message that the broker holds. So on such a port no conversation is at rest. On any other port that send is outside the protocol, with the resting conversation or without it. `test/durable-l0.ts` compares them on both sides at each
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
component, or a queue shared out over several entities, divides it. The solutions are B5 in 9.12.

With an `Ack` settled as taken and nothing on its way, all of the conversation goes: 300 jobs with a key each, all with `Ack`, leave none.
An instance of a `per` component stays, as today (open item B4).

### 9.4 The rules, argued and tested

That the runtime follows the model is **argued here and tested, and not proved**: the theorem at the end of this section is an argument by cases over the rules, and no machine has checked it. "What it rests on", after it, has the tests, and the runs that it does not cover.

A message comes with the id `w` and the count `d`. "The same message" as `rd`: the same id, and the same enqueue where both have one.
Without an id (allowed with `redeliver` alone): the same name and fields. An instant and a value of a timeline are compared as they are on the wire, where a redelivery has the ones that the message had (9.6).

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
| an `Ack` for it that the broker may have is not settled, and the broker may have given it up (the port has `dead_letter N`, and `nk = N`, or a `loss`, or a `dup` and no order: see "A hole" below) | both ends are possible. The new message waits: `deferred` (503), nothing stored. It is taken once the `Ack` settles, or the report comes |
| an `Ack` for it that the broker may have is not settled, and the port has no `dead_letter`, or `nk < N` and none of the two | the broker cannot have given it up: it ended as `presumed`, and the `Ack` is taken off as today, with its try ended. Then L1 |
| no `Ack` that the broker may have, or only ones settled as `lost`; the sends that did not come (`N` less the last count) fit the `loss` that is left (with a `dup` and no order: the `dup` too) | it was given up, and those sends are taken off `loss` (with a `dup` and no order: at the report). The event `p~DeadLetter` is made now, *before* the new message, marked `inferred`; a report that comes later is `told`. Then L1 (9.11, point 2) |
| it ended as `presumed` by its own `Ack`, settled as `unknown`, and a broker that took that `Ack` can have sent nothing since, while one at the start can send the new message (below) | it was given up. As in the row before this one: the event first, marked `inferred`, and a report that comes later is `told` |
| no `Ack` that the broker may have, or only ones settled as `lost`; they do not fit, or no `dead_letter` | the broker removed it, or holds two messages of one key. No event; a breach that names the key, the old id, `nk`, `N` and what was not settled. It ended as `replaced`, then L1. On a port with `dedup` it is the same message when it comes again (9.6) |

  *Sent, or handed.* The component sends an `Ack` when its step is made, and the transport hands the messages of a queue one after another, so an `Ack` can wait behind a message that has not settled. The broker does not have such an `Ack`, and nothing that it does is an answer to it. An earlier text of the runtime took it for sent in all of these rules: with the step
  `More(0)`, `More(1)`, `Ack` and `More(0)` on its way, the next message of the key settled the other two as taken, they were never handed, and nothing said so (shown, also over HTTP, and without `dead_letter`). Which of the two each rule goes by:

  | Rule | Goes by | Why |
  |---|---|---|
  | L3, the first and the second row, `presumed`, and what the second takes off the queue | handed | only an `Ack` that the broker may have can have ended the message there |
  | L3, the third and the fifth row | an `Ack` that nobody was handed counts as none | the broker ended the message by itself. The breach says that the component had made its `Ack`, and that it was not handed over yet: it waits, or no connection was made |
  | L3, the fourth row | handed | it needs an `Ack` that settled |
  | L5 | handed | an answer settles only by an attempt. The rule still waits for one that was not handed, since it will be |
  | what the peer's side takes off a queue (the lazy receipt, durable-l0.md section 3) | handed | nobody can have taken what nobody was handed. A peer whose message shows it all the same broke its contract; what was handed is taken off then, as before, and the rest stays |
  | the notice `dead_letter_after_ack` | handed | it follows from `presumed` |
  | the breach `answer_in_time` | sent | the time of A11 counts from the broker's send to the moment when the broker has the `Ack`, whatever lies between |
  | the place of the event in the trace, and rule 9 of the model | sent | in the model the `Ack` is on its way from the step on |

  Against the model: there an `Ack` is on its way as soon as the step made it, so a queue that waits is a run in which it travels for a long time. A next message that comes meanwhile is from a broker that ended the old one before it took the `Ack`: the dead letter of the third row, with that `Ack` lost by rule 9, or, for an `Ack` of the step that took the delivery, a run that A11 excludes, which is told as `answer_in_time`.
  Where the sends do not fit there is no such run, and `message_replaced` says so. What waits stays on the queue and is handed, stale as every answer to a message that is over. The mark says what the runtime holds of the message, and no more: the adapter applies the answer by its receipt all the same, and a broker that still has that delivery, as a log has, takes it.
  On a port with `dedup` a message that ended as `replaced` can come again and be answered from its record (9.6). The broker holds it then, so an answer that the component still makes to it names that delivery, and is not stale, unless the other message has come again too: with A, B, A, B before the `Ack` of A, A is over once more, and its `Ack` names the last delivery of A and is stale.
  *Handed* means that some attempt may have reached the peer. One function answers that for every rule above (`Handed` in `src/runtime/left.ts`), and it says no only where the runtime knows it:

  | The message | Handed |
  |---|---|
  | waits behind another one of its queue | no (Q9: in durable mode the next unit is handed once the first is settled; `serveHttp` begins its request in its turn) |
  | is the first, and no attempt of it was made | no |
  | is the first, and each attempt made no connection (`unsent`) | no. It counted as handed before: the broker gave `j` up, the next message took the `Ack` off the queue, nobody ever had it, and the report said that it had been sent (shown) |
  | an attempt of it is on its way, had no word, or had an answer that does not settle it | yes |
  | was the first when the run before stopped | yes: what that run did is not known |
  | in process, where the host has all of them from the step | yes, each |

  Where it is "yes" the runtime does not know that the broker has the message, so what it tells says that the `Ack` was made, and may have reached the broker. `test/broker-units.ts` has the next message at each point of a queue that waits, with a mutation for each of these conditions.

  In the second row the `Ack` that is taken off is the first one of the old message, with what was sent before it; a later one, to a redelivery, stays until it settles. Where an earlier `Ack` of that message left the queue without a word of its own (a later answer settled, or a contract timeout took it off), none is taken off: that one can be the one that
  the broker took. (An `Ack` behind it was taken off then, though the broker had not taken it: shown by `peer-worlds.ts`, on the port `broker`, by four contracts made by chance, which it now plays each time.) The
  peer's side cannot show this alone, since the start of a conversation has places with an earlier `Ack` still to come. So the ledger says it, and only where it knows it: on an
  ordered port without `loss` or `dup`, with an id on both messages, where the new one was never over, and where neither came first with a count above 1. (Such a one can be a late redelivery of a message that ended more than 256 messages ago, which the ledger has forgotten: it does not show
  that the broker took the `Ack` of the one that is held; and where it is the one that is held, it ran again, and the broker had sent the next one before that. So the ledger keeps the mark `late` with the message. `peer-worlds.ts` has both, with the bound at 0.) Without an id it may be a redelivery that left before the `Ack` came; and
  after a timeout of the broker's side, one of a message that is over can come after the next message. Two wider versions were tried, and `peer-worlds.ts` refused both:
  - *no message is on its way when a conversation starts*, for any ordered port of a broker without budgets. Refused on `broker, no ids` with `S0 ? A0 -> S1, S1 ! X0 -> S0`: the redelivery of A0 leaves, the `Ack` is taken
    and settles, and the redelivery comes. It opens a conversation, and its broker sent it from S1;
  - *the row for each new id, one that was over too.* Refused on `broker` with `S0 ? A0 -> S1, S1 ! X0 -> S2, S1 ! X1 -> S2, S2 ? A0 -> S1` and a timeout of the broker in S2: after the timeout the next message comes before the
    redelivery of the old one, which is then taken for one sent again (9.6) and would take off the `Ack` of the next message.

  And only on a port without `dedup`. With it the broker may be a log, for which docs/spec.md asks that port: it holds several messages of a key, and sends the next one before it has the `Ack` of the last. There no message of the broker shows a receipt at all, and the transport settles each answer (durable-l0.md, L0-F25).

  Where a condition is not met, the `Ack` stays on its way until its transport settles it, or until a later message shows its receipt by the peer's side. That can cost room, or a refusal of the component's next send, never a receipt that is not there.

  *The fourth row* (B13 of 9.12, approved by the owner). `unknown` says that the message is over at the broker, by its `Ack` or since its time was over. The next message can tell which: with `W ! Ack -> F, F ! More -> H`, a broker that took the `Ack` is in `F` and sends nothing until a `More` comes, and one that gave the message up is at the start and sends a `Job`.
  So the ledger follows the states that the broker can be in: from each state in which it can have sent the message, by what the component has sent since. The dead letter is made only if all of this holds, and in any other case the message stays `presumed`, with the notice `dead_letter_after_ack` at its report:
  - the queue is in order and has neither `loss` nor `dup`, and the contract has no timeout of the broker's side;
  - when the message came, nothing that the component had sent there was on its way, nor an answer that a contract timeout had taken off;
  - it came first with its first send, had an id, and was never over before; and the new message is such a one too;
  - all that settled since settled as `taken`, but its `Ack`, whose `unknown` ended it. The conversation did not end, by a contract timeout or in a final state, and the message did not come again after that `Ack` was sent;
  - the broker can send nothing at all in any state that it can be in with the `Ack` taken, whatever it took of what the component sent after it; and the start sends the new message;
  - the sends that did not come fit the `loss` that is left, which is none here;
  - its `Ack` was not sent in the step that took a delivery of it. There a proof has no dead letter (`answer_in_time`, below), and the message may have been purged, which breaks no assumption. So its report says what it was: a dead letter is the breach `answer_in_time`, and a purge is `ignored`.

  The event is then in every run of the model that has these messages. `test/broker-answers.ts` compares that with the model itself: for twelve contracts and ports, every history of one message, its answers, more messages and sends whose step is made or fails, and a next one within its bounds, against all the runs of the step function; and it has a history for each condition above, with a mutation that leaves it out. A dead letter in a history that no run has is a failure, but in two cases, which it counts: the broker sends what its contract does not have at the start, so it breaks the contract; and a send was lost that the `loss` of the port does not allow, which the runtime cannot know yet, where each broker that loses more gave the message up.
  An earlier text of the test took the second kind of broker only on a port with `loss`, so its longer run called a dead letter false that is true: with `dead_letter 2`, `j1` comes twice, with a `Nack` and then an `Ack`; `j2` comes once, and its step fails; the `Ack` settles as `unknown`, and `j3` comes. Here the second send of `j2` was lost, and each broker that can do this had given `j1` up. The default run has this history.

  *Why "nothing at all", and not "not the new message".* The first form asked only for the second. With `W ! Ack -> F, F ? Fin -> E` a broker that took the `Ack` sends `Fin`. If each send of it makes no step (the step fails, breaks a property, or is deferred), the broker gives `Fin` up, is at the start again, and sends a `Job`:
  the runtime then made a dead letter of a job that was done, and named `answer_in_time` (shown, on all hosts). The runtime stores nothing of a delivery that made no step, so it cannot tell the two. So the row is for contracts in which the broker waits for the component after the `Ack`; on the others the report has its notice, as before the row.

  *The same question for every row: which deliveries that made no step can lie between the two messages?*

  | Row | What can lie between them | What it changes |
  |---|---|---|
  | the first, the new one waits | any | nothing is inferred |
  | the second, `presumed` with `nk < N` | further sends of the old message whose step failed. The broker can have given it up after them, while the runtime has the lower count | no event is made. If it was given up, its report comes after the next message and has the notice `dead_letter_after_ack`: a dead letter that is told late, and none that is false |
  | the third, given up by a last `Nack` or with no `Ack` | the last sends of the old message; and other messages, once the broker is at the start | the event is right in both. The sends of the old one are counted against `loss`, and past it there is the breach `message_replaced` and no event (with a `dup` and no order, those that were lost for certain: "A hole" below). One in between that was given up too is told by its own report (B8) |
  | the fourth | a message that the broker sends once it took the `Ack` | the condition above |
  | the fifth, `replaced` | any | no event, and the breach says that the message is gone |

  `test/broker-answers.ts` has such deliveries, and up to two messages more, in its histories.

  *A message that was purged or expired,* with the next message before its report, looks as one that was given up, in the third row and in the fourth. The event is then one that the model has at that place, so no property that is proved can be broken by it (9.11, "The alternatives to point 2"). But the word is wrong: the message was removed, and not given up. That is B15 in 9.12.

  The third row does not ask whether the component still works on the old message. If it does, the contract rejects the new one, as in the
  model (rule 7), and that one waits as the new `rd`: it comes again, or is given up without having been received.
- **L4, a message that is over.** *In `done`:* the broker took its `Ack`. With a `dup` budget it is delivered with the stale mark, as the
  model does. Without one, no step is made: the answer is 200 `ignored`, reason `acknowledged`, on which the adapter
  acknowledges that delivery at the broker. On a port with `dedup` the peer's side moves by it, as for a message answered from its record (durable-l0.md, L0-F25). (The first version ran the job again, three times in the reader's program, with no breach.)
  *In `dead`:* see 9.6, a message sent again.

  *When such a send is a breach.* An earlier text said: when its count is greater than the last. That told a breach of a sound broker, in
  a walk of `durable-l0.ts` (`inline/broker-crossing-on`): send 1 is taken, its `Ack` is on its way, the broker's time is over and send 2 leaves, the
  broker takes the `Ack`, the runtime learns so, and send 2 arrives. *For an `Ack` of a later step the model has this run* (rules 9 and 10): the time of the delivery ends (`lose` of the `Ack`), rule 2 sends the message again, the broker takes the late `Ack`, and that send is stale. *For an `Ack` of the step that took the delivery* it has none without a `dup`, by A11.
  No step is made of send 2 in either, so the events are those of the run without it, which the model has. A broker has
  one such send and no more: the next one leaves only after the port's queue has no other send of the message, and a broker that took the `Ack` makes none.
  So with `D`, the count of the last delivery that came before the `Ack` settled, a send with the count `d` is a breach, `acknowledged_again`,
  when the `d - D - 1` sends between them are more than the `loss` that the port has left. They are not taken off that budget, since no step is made.
  A send whose step failed is one of them. It came, but the runtime keeps nothing of it, and it reached no step, so it needs the `loss` as one that did not come does. The text of the breach says both.
  Where a `Nack` before the last showed first that the broker does not have the message (L5), `D` is the count of the last delivery before that: the broker made no send after it either, so of the sends that come later one is the crossing one, and a further one is the breach.
  Not told, then:
  - *one false send:* a broker that took the `Ack` and sends the message once more, with the count `D + 1`, looks as the crossing one does. It is told at its next
    send, `D + 2`; if it makes none, never. With `loss L` it is told at `D + 2 + L` at the latest, and with `loss any` never;
  - *a count that stands still:* each send with the count `D + 1`, or with one that came before, is taken for that delivery handed over again, however often it comes;
  - *a send without a count,* on a port without `dead_letter`, and each one on a port with `dup`, whose network makes copies;
  - *more than one of these, for ever:* the budget is not charged, so with `loss L` each message can come once more after its `Ack` with any count up to `D + 1 + L`, and none is told. To charge it would tell a breach of a
    sound broker: the send that crossed the `Ack` may be the first one after `D`, and what looks like lost sends are then none that the runtime can count. Of the answers that settle as `lost`, two are counted (D-FT-10, 4.8 of
    item2-proof.md): an `Ack` of the step that took the delivery, and the `Nack` of the last delivery once the `Ack` of that same delivery is taken. The others spend nothing, nor does any on a port with `dup`: more of them than `L` can be lost with no word;
  - what comes when the message has left `done` (256 later ones, B1): it is taken for a new message, and a count above 1 for a hole.

  None of these runs the job again, but the last one and those of a port with `dup`: the answer is `ignored`, and the adapter acknowledges the send. So what is lost is the word to
  the host that its broker does not keep its rules, and no guarantee of the proof.
- **L5, a settlement** of an answer to delivery `a` of message `w`. If `w` is not `rd`, or the answer is stale, it changes nothing of what is done with a message; it can still show the breach `nack_refused` (below).
  The answers to one message say together what became of it; a `Nack` counts here only **with `a >= N`**. The rule has four parts:
  1. *One that settles as `taken` decides, at once.* An `Ack`: the message is over (the model's `gone`), in `done`. A `Nack`: only the dead letter is left; `nk = N + 1`, and what is on its way is stale, an `Ack` that a contract timeout took off included (else that one, settled as `unknown` later, ended the message as `presumed`, and its dead letter was missed: shown). So is what a copy of it sends, where the port's `dup` lets one run before the dead letter comes: rule 6 makes that copy stale. (Its `Ack` went out as an answer to it, and did the same as it settled as `unknown`: shown, on each host where that copy runs.) And so is a copy that runs once the last `Nack` settled as `unknown`, while an `Ack` before it has no word: one of the two ended the message. (With the first `Ack` refused and the copy's `unknown`, the message ended as `presumed`, and the next one showed no dead letter: shown, in process, where the words can come in that order.)
  2. *Else the first one that was not refused decides,* in the order in which they were sent, once each before it has settled. If the broker does not know a `Nack`, it has given the message up, as above. If it does not know an `Ack`, the message is over
     as `presumed`: mostly the broker took an earlier try of the same `Ack`. A report that still comes is believed, until another message of the key has come (9.5). Until it can decide, the ledger keeps that the `Ack` settled as `unknown`, and the next message of the key waits.
     *An `Ack` that the broker does not know waits only for a `Nack` of delivery `N`.* `unknown` says that the message is over at the broker: by an `Ack`, by a `Nack` of delivery `N` that it took, since the time after delivery `N` was over, or since the broker removed it for its age or for space. With no such `Nack` before the `Ack` (with no order: none at all) nothing that may still settle can say more than `presumed`, so the message is over at once: to wait
     would leave it open for a delivery that crossed the `Ack`s, and a done job would run again (shown, with `N = 3`: two `Ack`s, the second settles as `unknown` first, and then the third delivery comes). With such a `Nack` there the wait is safe: delivery `N` has come, so no further delivery of that enqueue can run while it lasts.
  3. *With `order none` or `reorder` any of them can have come first,* so this waits until all have settled. This holds unless there is no such `Nack`: then the first `Ack` that is not known gives `presumed` at once, by the condition of 2. Else, once all have settled, an `Ack` that is not known gives `presumed`, and only `Nack`s that are not known give the message up.
  4. *The settlement of another message says nothing of them,* also where it shows that the broker has passed them on the queue: the broker can have refused a `Nack` and then taken what came after it.

  The rule is **checked within bounds, not proved**: `test/broker-answers.ts` has every broker that keeps its own rules, each way it can treat the answers, each order of the settlements and each delivery between them, for up to three answers with `dead_letter 1` and two with `dead_letter 2`, in order and without, and one with `dead_letter 3` (with `--long`, up to four, three and three).
  In order that is 1,028 histories of 2,940 brokers and 514 of 1,637; without, 1,730 of 6,801 and 599 of 2,171. No dead letter is false, and none is missed that the settlements show, but in one rare case: with no order, where the component sends an `Ack` after an answer to the message had settled as `unknown`, the rule had ended it as `presumed` by then. With each
  of the four parts left out, and with the condition of 2 left out, the same test fails; and it drives the runtime through the same histories, on both kinds of queue. What stays open is a message whose `Ack` is not known and whose
  time was over before that `Ack` came: no settlement tells it from an `Ack` whose reply was lost, so its report decides, or the next message where L3 can tell, or after the next message is the notice `dead_letter_after_ack`.
  The texts before this one had three faults, each shown: an `Ack` that settled as `taken` before the refusal of the `Nack` before it, and any later message that did, spoke for that `Nack`, and the next message of the key made a dead letter of a job that had its `Ack`, with no breach and no notice; and an `Ack` that settled as
  `unknown` before the `Nack` before it was known to be taken ended the message as `presumed`, and its dead letter was missed.
  - `Nack` with `a < N` that settles as `taken`: nothing. The comparison is with the delivery that the answer names and not with `nk`: a second delivery
    may have come before the first `Nack` settled.
  - *`Nack` with `a < N` that settles as `unknown`* (approved by the owner): the broker does not have the message any more. It took an `Ack` of it, or it ended the message by itself, and nothing here says which, so the message stays held. A further delivery can only be one that left before that end.
    **It does not run while an `Ack` can be the reason:** the answer is 200 `ignored`, `acknowledged`, as after the end (L4). The ledger keeps the count of that send, and the next message (L3) and the report count from it, so it is not taken for a lost one. Where no `enqueued` tells the enqueues apart, the send can be one of a new enqueue, and the notice `message_not_run` says so, whatever the counts are (9.6).
    An `Ack` can be the reason if it had not settled when the `Nack` did and has not since; and, on an ordered queue, if it was sent before that `Nack` and after each answer that the broker refused and each `Nack` that it took, since the broker still had the message then. With no order any such `Ack` can be.
    **Where no `Ack` can be the reason the delivery runs, as before:** the broker had ended the message by itself, and that send is one of the model's sends before the end. With a `dup` budget nothing changes either: the delivery is a copy. Before this rule a job whose `Ack` was on its way ran again
    (shown, with `N = 3`: an `Ack` and a `Nack` of delivery 1, the `Nack` settles as `unknown`, delivery 2). `test/broker-answers.ts` has the rule against every broker of its bounds, both ways: no delivery runs where the message is over and may have had its `Ack`, and none is held back where no `Ack` can have ended it; with a mutation for each condition.
  - `lost`: nothing. The broker may send it again. On a port with neither `loss` nor `dup` a refused `Ack` *of the step that took the delivery* is a breach, `ack_refused`: the model's broker takes
    it. The `Ack` of a later step may come when the time of the delivery is over, and a sound broker refuses it then, so it is none. (It was one for each `Ack`: a sound broker was blamed, shown by a walk of `test/durable-l0.ts` on `inline/broker-crossing`.) A refused `Nack` alone is none: a sound broker refuses it when the time of the delivery is over, and what follows is what follows a `Nack`. But no run of the model has a `Nack` that is lost and an `Ack` of the same delivery that is taken after it. So if the broker takes the `Ack` of
    the same delivery, before or after that settlement, it is the breach `nack_refused`, on a port with neither `loss` nor `dup`, and **for the last delivery only**: with `a < N` the model has such a run, since the `Nack` leaves the message at the broker as a refusal does, which sends it again, and the `Ack` ends that one. As with `ack_refused`, it says that what happened is outside of what was proved, and not whose fault it is: the adapter can have given up sending the `Nack`, and a broker can refuse an expired receipt for the one and take it for the other. A retry of the delivery cannot cause it: it makes no step, so the delivery has one set of answers, with the one receipt. An `Ack` of a later delivery is none.
  - *A delivery that comes after the end* of a message that is `presumed` is `ignored`, and the ledger keeps its count, so its report does not take that send for a lost one (it told a breach of a sound broker: shown).
    With a `dup` it runs as a copy (9.6), and its count is kept in the same way, once its step is made. The sends between it and the last one that came before are counted against the `loss` then, as at each delivery. (The report took a send that ran as a copy for a lost one, with the breach `broker_sends_lost`: shown, on each host.) So it is where the copy finds no free place (A1) and makes no step: that send came too. (The same breach: shown, on each host.) And so it is where each enqueue has its name, over HTTP and in the durable runtime: the record answered such a send, and the ledger did not learn of it. (The same breach: shown, on the five hosts with a record.)
    A send past the ones that may be on their way is the breach `acknowledged_again` there too, beside the notice, and so it is for a message that is still held while an `Ack` can be why the broker does not have it.
  - The earlier messages of an ordered queue leave it with this one, in order. An earlier answer, `Ack` or `Nack`, ends nothing by that: it waits, with its name, for its own settlement, which can be that it was refused. The first text took it for taken, and the job
    whose `Ack` was refused after a later `Nack` had settled was not run again (shown). So a host settles each answer; one that it never settles keeps the message until its next delivery is answered, its report, or the next message of the key.
- **L6, the report** (9.5): the model's `redeliver` past `N`, which makes the event and ends the message.
- **A contract timeout** of the component leaves `rd` and `nk`, as in the model.
- **A hole:** a count greater than the last by more than one, or a first count above 1. The broker made sends that reached no step. Each is
  the model's `redeliver` and `lose`, and it spends the port's `loss` budget; past the budget it is a breach at that delivery (9.11, point 1).
  A message that was in `dead` starts from the count it comes with, and has no hole there.
  **With a `dup` and no order** (`order none`, or a `reorder`) **a later send that comes first does not show one.** For a `dup` the broker sends a message again, and gives it up, past a send that is on its way (rules 2 and 7), and the later send can come first. So one that has not come is not lost yet.
  The ledger keeps the counts that have not come. One that comes late is taken off them and runs as a copy, also where the record of a later send would answer its request.
  *When it was lost for certain.* From the moment the broker made the send `n`, `n` is on its way until it comes or is lost. While it is, something of the conversation is on its way, so the broker makes each later send of the message for one `dup` (rule 2), whichever of them comes first. With `m` the greatest count that came, `m - n` sends were made after `n`. So where `m - n` is more than the `dup` of the port, `n` was lost, or its step failed, which needs the `loss` as well (9.7).
  It spends the `loss` at that delivery, and past the `loss` it is the breach `broker_sends_lost` there, as in order. Nothing makes a later send cheaper while `n` is on its way: a `reorder` chooses which send comes next, and makes none; a send that is handed over again after its step failed (9.7), and a copy that the network made, have the count that they had; and a late `Ack` whose time ended leaves the other queue (rule 9), not this one.
  *It blames no sound broker, and it can miss a breach.* The `dup` is the budget of the whole port. What was spent of it on other messages, by the network, or on a send that did come late, is not taken off, so the rule can leave a lost send among those that may still come (B22 in 9.12). Such a one is told later, or at the report, and with no report it is not told.
  *Once.* A send that is counted as lost leaves the counts that are kept. So a later send, the report and a next version of the program find only those that are left. (But for one case, which is so in order too: the step of the delivery that showed them fails. The breach was told, and the count goes back with the step. So the next delivery tells those sends again, with its own. Nothing is lost by it: if no delivery comes any more, the word was given.)
  *The report counts those.* The adapter makes it only once each send has its answer or is given up for good (A7), so what has not come by then was lost. With no `dead_letter` there is no report: a send with no more than `dup` later ones can be on its way for ever, and is told to nobody.
  *How many are kept:* of the last `dup` counts below the greatest that came, those that are missing, as ranges. They go when the broker takes the `Ack`; else with the record of the message that ended (256 for each port), or with the instance.
  *At the next message of the key, with no `Ack` before it* (L3, third row), the broker gave the message up. It does so only with `nk = N` (rule 7), so it had made all its `N` sends: after a last `Nack`, as well as where the time of the last delivery ended with no answer, and with a `reorder` too. So `N` stands for the greatest count there, and a send `n` that did not come was lost where `N - n` is more than the `dup`.
  Where more were lost than the `loss` has, the broker did not give the message up: `message_replaced`. Else the event is made, and the report counts those that did not come, each once. (With no last `Nack`, and a send on its way, giving up costs a `dup` as well (rule 7), so there a send with `N - n` equal to the `dup` was lost too. The runtime does not use that: the report tells it.)
  After an `Ack` whose word is `unknown` the broker need not have made its `N` sends. So nothing is counted at that message, and a late send of the old one is judged by the greatest count that came.
  (The rule was that as many sends may be missing there as the `dup` has, beside the `loss`. That blames a sound broker. Take `dead_letter 3, dup 1`, no `loss`, `max 2` (with one place the sends on their way would keep it, rule 3) and a component that answers in a later step. Delivery 1 comes. The broker sends the message again, with nothing on its way (rule 2), and a third time past the second, for the `dup`. Only then does the component send its `Nack` of delivery 1, so no send had to pass it. The broker takes it: it has made its last send, so that `Nack` is the last one (rule 6), and giving up costs nothing (rule 7).
  The next message of the key comes before both. Two sends are missing for one `dup`, and the runtime said `message_replaced`: shown, on each host.)
  Only a report with the reason `limit` counts them there. A broker that purged the message, or let it expire, made no more sends, and the model's run has them still on their way.
  The ledger keeps which of the two counted the sends of a message that a next one showed, that next message or the report. So none is counted twice, and none is left out, when the next version of the program has another order or other faults, or an earlier version of the runtime wrote the ledger. Where the sends of the next version do not pass each other, a send that comes after the next message of the key still leaves those before it to the report. (They were told to nobody, and spent no `loss`: shown.)
  (A sound broker was told `broker_sends_lost` at a delivery, and `message_replaced` at a next message: shown, on each host. The model has both runs. A first form of this rule counted at each report after a next message, and a sound broker that had purged the message was told `broker_sends_lost`: shown too. And the rule that only the report counts them let a broker lose any number of sends with nothing told, where there is no `dead_letter`, or where the `Ack` was taken before a report: shown by the crossing of `test/broker-units.ts`.)
  **Each way out of a delivery with no step of its own, and whether the send is counted as one that came:**

  | The send | The answer | Counted |
  |---|---|---|
  | of the message that is held, with a count that came before | the first answer, or the record's | it was, at its first time |
  | of the message that is held, with a smaller count that did not come | no `dup`: the first answer. With `dup` it runs as a copy, or finds no place | yes. With no `dup` only an earlier version of the program can have left one |
  | of the message that is held, which an `Ack` may have ended (L5) | `ignored` | yes |
  | of a message whose `Ack` was taken | `ignored`, the record's answer, or a copy | no: no report counts its sends |
  | of one that is `presumed` | `ignored`; with `dup` a copy, or no place | yes. The record answers one that came before, and no other |
  | of one whose dead letter the next message showed, and whose report is still to count | no `dup`: `told` where each enqueue has its name, else as a new enqueue (9.6). With `dup` a copy, or no place (`refused`) | yes, but for a new enqueue, whose counts are its own. Also at a refusal: the broker gave the message up while this send was on its way, so it needs no `loss` |
  | of one that was reported, `replaced` or `dropped` | `told`, a copy, no place, or a new enqueue | no: no report counts them any more |
  | any, with no place and the breach `broker_places`; one that waits (`deferred`); one whose step fails or is refused for a violation; one of a unit that is refused whole | 429, 503, 500 | no: it did not come (9.7). The same send is handed over again, and counted then. One that is given up for good reached no step, and needs the `loss` |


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
- *A stale answer* moves the broker or not, from the moment it is stale and not only when it settles: both places are kept. So are they, on a port in order, for an answer that settles while one before it on the queue, which can have ended the message, has no word yet, and for each answer that settles with it (out of order: B11): the broker may have taken that one first, and then this one is stale. (It was kept as one that moved the broker for certain. Where the next message then showed that the broker had not moved,
  no place that was kept was the broker's, and a later message settled as taken that it never took: shown by `test/peer-worlds.ts`, whose list of worlds seen had two such worlds as one.)
- *The end by L5's last `Nack` or by L6* adds the place "at the start" to `cfg` and to `fol`, and what is on its way becomes stale. The place
  where the component's mirror stands is kept, since the component is told nothing.

The second was wrong in the first trial, and `honest-peers.ts` showed it as soon as its broker made reports (written seed 558, and seed 23):
an honest broker was told that no configuration held it. `PeerSide.rd.end` is read by no rule and goes.

**The room: what the broker shows that it has passed.** A step is refused as `queue_full` when its queue would hold more than the contract's `queue`. The model counts what is in its queue; the runtime has the answers whose settlement has not come too. The broker can have taken those long before, and what it sends next can show it. A program that is proved must not be refused then. So for each
input the runtime counts, for the queue that a step sends on, the *least* that some run of the model with this input can have passed of it. The checker went through that run too, so where it proved that no queue is full, the step has its room. The least of two queues need not come from one run, and it does not have to: the first send that finds no room is refused for its own queue alone. What is counted can be less than that least: the places that the runtime keeps for the broker (`fol` and `cfg` of durable-l0.md, 6.7) are those of every run of the model that agrees with what it has seen, and of others too. After a dead letter, for example, the place "at the start" is kept with the messages of before not passed, and no run has that together with what came since.
(So a program that is proved was refused with `queue_full`, in order and without a `dup`: shown.) By the rules of the table it is not more, so no step is taken that no run has room for. Therefore a count that is too small is not taken for a full queue: see "Where there is no room".
The table is for a port in order, without a `dup`. The set is kept in the ledger, by queue, in the commit that takes the input.

| What comes | Rule | What the broker has passed by then |
|---|---|---|
| the same message again (L2) | 2: nothing of the conversation is on its way when it is sent, after a `Nack` (5), with no answer at all, or after a late `Ack` whose time ended (9) | all that was on its way when the step of the delivery before ended. It may have been sent right then, so what a later step sent stays counted. The contract's place says it too for the first message of a key, and not after a dead letter, from where the broker may be at the start whatever it took |
| the next message, and somebody has an `Ack` of the one before | 4; 10 for a late one | that `Ack`, and in order all that is before it. What is behind it is stale and still in the queue |
| the report, or the next message with no such `Ack` (L3, L6) | 6 and 7 | the `Nack` of the last delivery, and in order what is before it; or, where that is less, all that was on its way when the step of the last delivery ended: given up with no answer to it, for which the queue was empty too (rule 2) |
| the report of a removal (`message_dropped`) | none | the same as for a dead letter. It is no run of the model, and what is told stays told |
| a settlement | 4, 5, 8 | what it takes off, and no more: nobody sent anything since. A stale answer (rule 8) is passed when it settles |
| an answer after a refused `Ack` | 11 | the refused `Ack` leaves the queue with it, as L5 has it |
| a new message, and nothing is kept (rules 1 and 3) | 1 | what the contract says that its sender took before, as on any port (durable-l0.md, 3) |

The answer to a delivery that nobody was handed (the address for answers is down) counts as passed too when the broker ends that delivery without it: the model has the same trace with a `Nack` that was taken, or with an empty queue. Past `queue + max(queue, 64)` messages the delivery is deferred, as on each port.

*Where an arrival shows nothing.* On other ports nothing that comes shows what the broker has passed. With a `dup` the broker sends a message again, or gives it up, past what is on its way (rules 2 and 7). Out of order, with a `reorder` budget or `order none`, any of the answers on their way can be the one that ended the message, a late send of an older message comes as a new one, and what comes says of none that it was passed. (The first `Ack` was counted as passed there, and what was on its way at the delivery before. So a step was taken with `queue` messages that the broker had not passed: shown.)
On these two kinds of port only a settlement shows it, and the contract's place, which counts by kinds as on every port out of order (L0-F23 of durable-l0.md).
Out of order and with `dedup`, no message settles anything (L0-F25), so the place alone would forget what a message showed. What each explanation of a broker that is no log has passed of a kind is counted then, in the same set. Which of a kind they were is not known: a settlement of another one of that kind takes one off the count.

*Where there is no room.* On each port with `redeliver`, in order or not, a step that finds no room is not refused while a message from before it is counted in that queue: it is `deferred` with the reason `receipt`, and nothing is changed. It is refused as `queue_full` only where nothing from before is counted, so its own sends alone are more than `queue`. Then the queue is full in every run of the model, whatever the runtime kept: no count that is too small can make a false `queue_full`.
The price: a queue that is full in fact is told later, and not at all where the settlements make room for the step when it comes again; this concerns only a program that `viz check` does not prove. For one that it proves, a step waits where it was refused before, and nowhere else.
This holds for each step that sends on the broker's queue, and not only for a delivery there: a message of another port, a request, a reply that the component waits for, a message in a unit (the unit is deferred whole), a delivery of another broker, a timer, one of a map's entry, a contract timeout. (Only the delivery waited, so the others were refused with `queue_full` in a proved program: shown.) Who sent the message sends it again; if a client gives it up, its side counts it as sent (L0-F11). A timer is still due. The runtime asks the host for it again at the next settlement on a broker's port, at the next step of the instance, and at a restart, and not before, so nothing turns in a circle; it fires late, and past its `timer lag` that is told as it always is. It waits until the host has it: where the settlement or the step that asks for it is not kept, or the host's `schedule` throws, the next settlement asks again, with `Runtime`, `DurableRuntime`, `serveHttp` and `serveDurable` alike. With `Runtime`, where one `schedule` of several in an entry throws, the next settlement asks for all that waited, also for those that the host took: a second firing of one is discarded, or waits again. (The durable runtime took it off its list before the commit. After an error between the two nobody had the timer, and only a restart brought it back: shown for an operator's settlement whose `log` throws.)
A step is deferred only while a message is on its way there. Each of those gets its settlement if the transport gets an answer, if `attempts` ends its tries, or if the operator gives the word (9.7), the first of the queue first: `settleMessage` refuses one that waits behind another. None of these has a bound in time by default (B3). In process the host has to call `settle`. One that finds no room with nothing on its way is refused. No full queue is hidden by it for good: a step that is taken later is one of a run in which the message was longer on its way.

*A broker that sends ahead.* Some brokers send a message again while the send before has not been taken yet. The model has no such run: rule 2 sends with nothing on its way. Read as sends of the model, the later one shows that what was sent before the step of the earlier one is passed, and the broker may still have it on its way. There, in order, a step can be taken with more than `queue` messages on their way in fact. Nothing is lost by it, and the state is that of a run of the model.
Such a broker sends past what is on its way with no `dup` for it (docs/spec.md, "Brokers"). So it does not keep the declaration, no proof covers what it does there, and nothing tells the host. Where the port declares a `dup`, it is covered. `test/peer-worlds.ts` has this broker. With a `dup` and out of order the law there is the plain one: no step is taken while `queue` messages are on their way that the broker has not passed.

*A step that is cut.* An error of the runtime itself (the stack or the memory was full, say) can come while the step is written, or after it and before its answer. The durable runtime kept in the store what the instance was then: a part of the step, or all of it without the messages that it sent, so the `Ack` of a job was never handed over (shown). It now keeps the instance as it was before the step, with what was observed, as for a unit that is refused whole, and the same message runs again. `test/broker-torn.ts` throws such an error at each internal call of a delivery and of a timer in turn.
`Runtime` alone, in process, does the same since B17 was closed. Each write to the instance first notes what it writes over (`src/runtime/undo.ts`; `test/ledger-source.ts` reads in the source that each field of a record of the ledger is noted before it is written, or the record is one that the step made), and an error before the step is done puts that back: the state, the queues, the ids seen, the records, the ledger, the sides of the peers, the timers, and the count of the message ids. What was observed stays. The step is done at one moment, right before the host is given anything that it made (`handsOver`): before it, all that the hand-over needs is made;
after it nothing is undone, and what the host's functions throw is told as before, with all the rest of the hand-over made, also where the runtime itself throws in one call of it. (A timer that the host was not asked for is asked for by the next step of the instance.)
A full stack may leave no room to put anything back, or to hand anything over. So each entry asks the engine for 64 KB of it once, before it writes anything, and an entry that does not find them throws and has done nothing. The component's step may then use all that there is, also its host functions: it returned or threw before the rest is done, and the rest runs from the entry's own depth, a few calls deep.
No check comes later: one at the moment of the hand-over failed with the step written and with too little left to undo it, and the `Ack` was lost (shown, with 17 to 18.5 KB left). The amount rests on the engine. The code that puts a step back has often never run, and V8 compiles a function when it is first called, which it refuses with less than 40 KB left. The least with which nothing was lost is 42 KB, on Node.js 20 and 24 (22 was not at hand where it was measured, and the test runs on the one that is there); the other 22 KB are a margin for the frames between.
An engine that took more than 64 KB for this could tear a step as before; `stackTorn` in `test/broker-torn.ts` would show it, with a stack that is full for real, in a new process for each depth. What a host function that is called in the hand-over (`schedule`, `output`) needs beyond that is not covered: its error is one of the host's, and the step stands. A dead letter that a delivery shows is a fact and a step of its own: it is made, though the delivery's own step is cut, and that is told as a notice. The same ids are given again, but for those before one that a done step of another instance has: the count of the ids is one for the whole runtime, and a getter of the host's options (`retention` and `fresh` are read while a step is written) can deliver to another instance and then throw (shown: an id was given twice, and the settlement of one message was taken for the other's, which stayed in flight). So the ids of a run may have gaps; nothing asks that they be consecutive, only that none is given twice.
An error in the code of the component is an answer, as before: the step is refused (`runtime_error`), which writes nothing. Who enters again after an entry that threw and did nothing is its caller: the sender of a message, or the host. Where that is `serveHttp`, nobody else would, so it makes a settlement that was cut, or that found too little of the stack, once more, in a turn of its own, and fires such a timer again after `retryDelay`, as where the clock could not be read. While the step is written that is so for every error, one of the host's `retention` getter included. Before anything is written it is so for one of the engine alone, a `RangeError` that no function of the host threw (shown: the timer was then lost, at each of 27 internal calls; `dueTorn` cuts each entry that `serveHttp` alone makes at each of its calls). Any other error there is told once, and the timer is not fired again: one of the host's, a `RangeError` too, and a `TypeError` or one that the runtime throws on purpose, which would come each time. An error of the engine in the component's own code is an answer, as said. `serveDurable` fires such a timer again too, by rule O of durable-proof.md 3.9 (shown: it was lost until the next restart; `owedTorn`). A breach that the cut attempt found is told once: it is in the attempt's list and in the ledger of the instance, or in neither (shown: a cut between the two told it twice; `toldTorn`). A settlement that is cut again (a getter of the host's `retention` that throws each time) is told on the standard error (then at every 32nd try more) and made again after `retryDelay`, until it is taken, or the host settled the message itself. `idle` waits for it. At `close` it is tried once more, and then given up: it is told so, and `onLost` is called if the message was lost. (Before, the second error was a rejection that nobody caught, which ended the process: shown.) An error that comes once the settlement is done, of a hook say, is told there too, and nothing is made again.
With no peer URL that settlement is made inside `output`, a few KB deeper than the step's own entry, so it can be refused where the step was not (shown, with 64.75 to 67.5 KB left: the message stayed in flight, and the rejection that nobody caught ended the process). The settlement is then made in a later turn, and until then the message is in flight, also for an entry that the host makes in the same turn. The other entries that `serveHttp` and `serveDurable` make start from a timer, a request or an answer of the network, with a stack of their own, but for one: with no peer URL the transport of `serveDurable` answers inside its own call, so the settlement is made in the entry that handed the message over, the case of the next paragraph (shown, with 67 and 68 KB left: `onUnknown`, then the unit is settled as lost and its queue is free). An entry that the host makes itself has the stack that the host leaves it. A host that settles from its own `output`, on `Runtime` alone, gets the error there, and settles again.
A `DurableRuntime` whose transport answers inside its own call has the same few KB (shown, with 68 and 69 KB left): the settlement is refused before its commit, as where the store throws, so the outcome is `unknown` (`onUnknown`), and at the next wake or step of the instance the message is handed again under the same id, a copy that counts as any other. `serveDurable` makes that wake itself, after `retryDelay`; a `DurableRuntime` alone does not, so its host calls `wake` (shown: without it nothing was handed again). Nothing is lost. An error that ends the process, as one of a heap with no memory does in Node.js, leaves nothing to put back. What it costs: about 1 to 5 % of a step (380 to 530 µs), with no part that grows with the ids seen; where one key among 1000 goes, the list of the keys, about 20 µs.

*A component `per` key.* All of this section holds for its port too, whose one conversation is that of the instance's key. Two parts did not: no step was deferred there, so a program that is proved was refused with `queue_full`, and the next message never showed a dead letter by the fourth row of L3 (the report then gave the notice
`dead_letter_after_ack`, and no event). The crossing of `test/broker-units.ts` had no such component. It has one in each group now, and such a run has to do and say what its twin on a keyed port does.

**Why this is right (an argument, not a proof).** Theorem L0 is extended by `rd`, `nk`, `g` and `gu`. The state after each input is that of a run of the model
which has made these actions before it.

*It supposes* what `assumes` lists (section 6), and two things more, which are open items:
- **HR1, the ledger's memory.** No send and no report of a message comes after 256 later messages of its port have ended the same way. Else it is taken for a message that never came: the job runs again, or its dead letter is told again, with a breach where the sends that are missing are more than the `loss` left.
  Where the deliveries have counts, no answer of another message is taken off by it (L3); without counts, which only a port without `dead_letter` allows, that is supposed too;
- **HR8, the order of a report.** The report of a message of which no send came is made before the next message of its key comes. Else its event is made while the broker holds the next one, where no run of the model has it: the host is told by the notice `dead_letter_out_of_order` (9.5). The notice comes also where the message that is held is the one *before*, whose `Ack` the broker took and whose word is late. The runtime cannot tell the two, so it says that another message has not ended for the runtime, and not that the broker holds a later one (it said that, and it was false: shown).

*One kind of run is not covered,* though it breaks none of these: **B13, what is left of it (9.12):** a next message that only a broker that gave the one before it up can have sent, on a port where L3 does not make the event: with `loss` or `dup`, with no order, with a timeout of the broker's side, or where what the component sent after the `Ack` may have moved the broker. The run of the model has a dead letter there, and the runtime has the notice `dead_letter_after_ack` when the report comes.

(A late `Ack` with a delivery left, and further deliveries after it, was a second kind. The model has those runs since rules 9 to 11.)

*What it rests on.* `test/broker-answers.ts`: L5 and the runtime against each broker, and L3's fourth row against each run of the model, within the bounds that it names. `test/f9-runtime.ts`: each row of this section on the hosts, and random walks of a broker of its own against the model's states. `test/durable-l0.ts`: each step of the runtime beside the step of the model, under the relations (a) and (b) below. `test/honest-peers.ts` and `test/peer-worlds.ts`: the peer's side, against honest brokers and every world of small contracts. `test/broker-units.ts` with `test/broker-cross.ts`: what a step sends, crossed with all that a broker, its adapter, an operator and the host do meanwhile (9.10); with `test/broker-room.ts`, each kind of step that finds no room, and with `test/broker-torn.ts`, a step that is cut. `test/broker-small.ts`: the room, for every contract of a small size and every order of what an honest broker does with up to three jobs, beside the model. A program with more places than the test's limit is not visited whole (it prints how many are). It has a component `per` key, one key, `dead_letter` always, and deliveries of the broker only: no `dup`, `loss`, `reorder` or `dedup`, no timer, no unit, and no message of another port. Each has mutations that must fail. None of them is a proof for all programs and all runs.


| Input | Actions of the model |
|---|---|
| L1 | `env_send`, `deliver`; for a hole, `env_send`, `lose`, then `redeliver`, and `lose` for each send but the last |
| L2 | `redeliver`, `deliver`; for each send of a hole `redeliver`, `lose`; a copy: `dup`'s |
| L2, while an `Ack` of a later step is on its way | `lose` of that `Ack` by rule 9, which marks the message; then `redeliver`, `deliver` |
| L3, `presumed` | `env_receive` of the `Ack`, then L1's. For one whose message came again after it: the late `Ack` is taken (`env_receive` with `late_ack: "taken"`, rule 10), then L1's |
| L3, inferred, by a last `Nack` or by the next message | L6's, the `Ack` that settled as `unknown` lost by rule 9, or stale; then L1's |
| L4 with `dup` | `deliver` of a copy that `dup` made before the end |
| L5 | `env_receive`; `lose` for one that is lost, which for an `Ack` of a later step costs no `loss` (rule 9). An `Ack` that settles as `taken` after its message came again: the late `Ack` is taken (rule 10). In order, what settles as `taken` after an `Ack` that the broker refused shows that this `Ack` comes no more (rule 11) |
| L6 | `env_receive` of the last `Nack` if it is on its way, or `lose` of it; then `redeliver` past `N` |

**A dead letter after an `Ack`.** The broker gives a message up while its `Ack` is on the way, or before the component sends it, and the report comes after. The trace is then `!Ack`, `~DeadLetter`. For an `Ack` of a later step than that of the delivery it is a run
of the model, by rule 9: `lose` of the `Ack`, then L6's. With sends left the model's broker sends the message again in between, and each send that did not come is a hole, as anywhere. For an `Ack` of the step that took a delivery it is one only with a `loss` or a `dup` left; else A11 says that it does not happen. When it does, the event is true, it is made once, and a property that it breaks is told as
every dead letter that breaks one.

*A smaller one, of the counts.* The model compares `nk` with `N` when it takes a `Nack`, and L5 the delivery that the `Nack` names. With `N = 2`, where delivery 2 was rejected by the contract while the answer to delivery 1 was still to come, the model's broker is at its last
`Nack` and the runtime waits for the report. The event and what follows it are the same, since no send is left; until then the runtime's `nk` is `N` where the model has `N + 1`.

**The breach `answer_in_time`.** The model's broker takes an `Ack` that is sent in the step of the last delivery before it gives the message up, so `never p~DeadLetter` can be proved of such a component, and a dead letter after that `Ack` is in no run of the model. So a proof assumes **`answer_in_time`**: an `Ack` sent in the step that takes a delivery reaches the broker before that delivery's time ends, counted from the
broker's send: hand-over, deferrals, step, commit, the wait behind an earlier message of its queue that has not settled, transport, retries and restarts. The runtime marks the message in the ledger when it sends such an `Ack`, of the last delivery or of one before it, in the commit of the step; the mark stays with the message when it comes again, when the `Ack` settles as `unknown` and when the next message of the key comes. The mark has the number of the first delivery whose step sent its `Ack`.

A11 excludes three things (section 6). What the runtime tells of each:

| What the broker does with an `Ack` of the step that took delivery `a` | What the runtime sees | What it tells |
|---|---|---|
| it gives the message up (with `dead_letter`) | the report, or the third row of L3 | the breach `answer_in_time`. After the next message no event is made, as for every such report, and the breach comes in the place of the notice |
| its time ends, and it sends the message again; then it takes the `Ack` while the component has the message again, and the next message of the key comes | the first delivery that comes after `a`, by its count | the breach `answer_in_time` at that delivery, with its count, and before the `Ack` settles: in no run of the model does the message come again after such an `Ack` |
| it refuses the `Ack` each time | each `Ack` settles as `lost`, and the message comes again | `ack_refused` at the settlement, and `answer_in_time` at the first delivery after it. What a proof excludes then is a client that waits for ever, and that is no event which could be told |

The second and the third are told with `redeliver` alone too, and once for a message: further deliveries say nothing new. A dead letter that follows is told by itself, since it is another thing that the proof excludes. *Not told:*
- *a delivery without a count,* which only a port without `dead_letter` allows: it looks as a retry of the request does. An adapter whose broker counts its sends gives the count (9.7);
- *a send that crossed the `Ack`* and comes after it settled: it makes no step (L4), so what happened is a run that the proof has. More of them are the breach `acknowledged_again`;
- *a message that the broker sends no more:* then nothing comes that could show it.

It is made only where nothing else explains the dead letter or the delivery:
- the port has no `dup` (the broker may give up past what is on its way), and no `loss` that is left. With a `loss` the `Ack` may be lost: each delivery, report or dead letter that shows it spends one, in its commit, and the breach is told where there is none. There each `Ack` in time counts, and not only the first of a message; its word `lost`, which would spend one too, spends nothing then; and its word `taken` after it is the breach, since a lost `Ack` is not taken (4.8 of item2-proof.md has the table, and why);
- no `Nack` of the same delivery explains it, sent before the `Ack`, or after it where the queue has no order; and only one of the last delivery does. (With `dead_letter 2` a `Nack` and an `Ack` of delivery 1, and then a `Nack` of delivery 2: the model takes that `Ack`, so the proof excludes the dead letter. The first form let the `Nack` of delivery 1 excuse it, and the broken property was told with no breach beside it: shown.)
- the id was not over before, or the enqueue is named, in the delivery and in the report. Else the report can be of the first enqueue.

An `Ack` that settled as `lost` is no exception: the broker refused it, since the time of the delivery was over (9.2). That refusal has its own breach (`ack_refused`) when it settles; the one of the assumption follows at the next delivery, or if the message is given up.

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
| of a message that never came | the same, with the report's fields | the event, and the id goes into `dead`. All its sends are a hole. If another message of the key has not ended for the runtime, the event can be out of its order: the notice `dead_letter_out_of_order`, stored with it and told (HR8) |
| repeated, or after an event that was inferred (`dead`) | 200 `ignored`, reason `told` | nothing, or the notice `dead_letter_again` (9.6) |
| of a message that ended as `presumed`, with no other message of its key since | 200 `dead_letter` | the event |
| of one that ended as `presumed`, after another message of its key | 200 `ignored`, reason `acknowledged` | no event, since no run of the model has it there. A sound broker can do this, so it is a stored notice, `dead_letter_after_ack`, with the message's fields. Where its other sends are more than the `loss` left there is the breach `broker_sends_lost` too, and those sends are taken off the `loss`: the broker did give it up |
| with the id of a message that has another key, name or fields | as one of a message that never came | a breach, `message_id_reused` |
| of a message that ended as `replaced` | the same | the event, and no second breach |
| false: the broker took the `Ack` (`done`) | 200 `ignored`, reason `acknowledged` | no event, and a breach |
| with the reason `expired`, `purged` or `rejected` | 200 `ended` | no event; the message is over. On which ports, and whether it is a breach: 9.11, point 3 |
| on a port without `dead_letter` and with the reason `limit`; of an unknown message name; without an id; with other fields than the message of that id | 400 | nothing |

**A report that violates a property** is stored all the same. The first version answered 500 and stored nothing: the broker's queue then
repeats the report for ever, and a key whose next message rests on it is blocked. So the event is made, the message is over, and the
answer is 200 `dead_letter` with `violated: [names]`; `onViolation` is told. Durable, the violation is stored in the same commit and told once that is made, again after a restart if the run stopped before it could note that it told it, so at least once, as a breach is, and with the same `id` each time; a host without `onViolation` gets a notice, and nothing is kept. In process and with `serveHttp` it is told once: by `onViolation`, else by `onNotice`, else on the standard error. (Those two told nothing without `onViolation`: shown.) *What is stored:* the state after the event, but
for the monitor of each violated property, which stays **as it was before the event**; the other monitors and the goals move. Shown, with
`always count(jobs~DeadLetter) bound 9 <= 1`: if the monitor moves, each later step of the instance is a violation, also the arrival
of an ordinary job, so the instance is dead; if it stays, the later jobs are taken, and a third dead letter is told as a new violation.
With `at_most` both give the same. What is given up: the account of that property leaves out the event that broke it, which its message has to
say. `observe` gives the first violated name only today, and has to give all. A delivery that violates a property is refused with 500, as today.
The same holds for the inferred event of L3: the violation is told, and the new message is judged by itself.

**An inferred event whose delivery throws.** The event belongs to the message before, and is kept whatever becomes of the new one. It reaches the caller in the answer to the delivery that showed it (`inferred`), also where that delivery is refused or rejected. Where the step of that delivery throws, at an external say, there is no such answer: the caller gets the error, unchanged, and the next try finds
nothing to infer. Where the step is refused for a violation the answer has the event, but that answer is not on record: a run that stops after the ledger's commit and before the answer left nobody told (shown). So in both cases the ledger's commit has the notice `dead_letter_inferred` with it, with the port, the key and the id of the message that was given up. It is told once, by `onNotice` or on the standard error; in the durable runtime at least once, also after a restart. Where the answer leaves the event out by rule, as an adapter with `authenticate` or `cors` does (its answers have no events), the commit has the same notice though the step was taken; without it that host would learn of the event nowhere. All hosts do the same, for both ways in which L3 infers. (Before, the event was told nowhere, and the broker's report was `ignored`, `told`: shown.)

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

- *With `enqueued`* there is no doubt. The same enqueue with a count that is not greater is a late request, answered as before; an enqueue that ended (given up, dropped, or with its `Ack`) does not come back, and is answered 200 `ignored`; another enqueue is new work. `done` and `dead` are read by id and enqueue. "There is no doubt" needs the name on both sides: on the request, and on what the ledger has. An adapter that starts to give `Enqueue-Id` on a store in use has messages there with no name, so for those its requests are as doubtful as before, and the notices below come. (One that ended as `replaced` may come back: the broker held
  two messages of a key, which it was told of. On a port with `dedup`: the next row but one.) A broker that has such an identity has to give it: A10.
- *Without it*, on a port without `dup`, an id that ended without an `Ack` (`dead`, `replaced`, `dropped`) and comes again **is a new message, at any count**: its first sends may have been lost. The duty of 9.7 makes that right: the adapter sends nothing of a key while a
  request of it has no answer, so no retry of an earlier request can still come. An id in `done` is a late copy (L4). It gets a number of its own among the ids of the port, one past the highest, and the `dedup` record under its old number goes with that number: the record of the
  enqueue that ended, or that of another message, never answers the new one. (The number was the count of the ids. With A and B seen, A given up and sent again got the number of B, and B's `Ack` as its answer: it never ran. With A alone it got its own old number, and the old `Nack`: shown, on each host.)
- *One that ended as `replaced`, on a port with `dedup`* (approved by the owner on 2026-12-28): when it comes again and has its record, **it is the same message, and is answered from the record** (`replayed`), unless both sides have an `enqueued` and they differ. Such a broker may be a log, which holds several messages of a key and reads its batch
  again: A, B, A, B. By the row above each came as a new one, so A ran again each time and B was rejected each time (shown), on a port whose `dedup` says that a message does not run twice. The record has what the step of the delivery answered:
  - an `Ack` or a `Nack` in it is sent again, for this delivery. So a job whose record is a `Nack` does not run again, as with each redelivery on a port with `dedup`;
  - a job that was taken and has no answer yet is answered with nothing. The answer that the component makes later names the delivery that came last;
  - an `Ack` that the component made in a later step is in the record too (rule 12), and is sent again. For the model the message is over when the next one of its key comes, so that `Ack` is stale there and goes into no record. The runtime puts it in, with `Answers-Stale` as before on the `Ack` itself, since this message can come again as the same one: only while its record is there and the ledger has it as `replaced`;
  - one with no record is new, as in the row above: it was rejected, so it never ran, or the record left with the retention. In the durable runtime the second is refused and told (Q10 of durable-proof.md). So is a new enqueue of a message that was given up, once the record of the old one has left.

  *What it costs:* without `enqueued`, a new enqueue of a replaced message gets the old answer, and does not run. An id has one record, that of its last enqueue: an earlier one that comes again after it is new.
- *After a message was given up and before its report* (its last `Nack` settled), a send with the last count `N` can be a late one, or a new enqueue whose earlier sends were lost; with `N = 1` each new enqueue looks so. Nothing that the runtime has tells them apart. It does not run, is answered as the first one was, and the
  notice `message_not_run` says so, each time that it comes. After the report it is new work, by the row above. So an operator moves a message back after its report, or the adapter gives `enqueued`. (It was answered for ever with no word before.) Before the last `Nack` has settled the same send is answered as a retry with no notice: B12 in 9.12.
- *Of a message that is held*, with the last count `D`, a send with a smaller count can be a new enqueue (the operator sent it again before its report), or a late request of an adapter that is gone. It is **answered as before**, it does not run, and the notice `message_not_run` is stored with that and told. The rule before this one took it for a new enqueue, by the
  duty of one request at a time. A process that died with a request on its way breaks that duty with nobody to blame, and the runtime then made a dead letter that the broker never gave (shown). Now none is made from such a send. What it costs is the operator's second run, until a send of it has a greater count than `D` or the first one is reported; the notice says so, and `enqueued` removes it.
  *The answer that is given again cannot end the new enqueue.* It is what the last delivery was answered, `received` or `rejected`, marked as replayed, on which an adapter does nothing at the broker. No `Ack` is made for that send, and the `Ack` that is on its way has the receipt of the delivery that it was made for. So by A8 the broker, which has the new enqueue under another receipt,
  answers `unknown`, and keeps it.
- *Of a message that is `presumed`*, with the last count `D`, a send with the count `n` is
  - `n < D`: a new message, since no retry and no redelivery has a smaller count;
  - `n >= D`: 200 `ignored`, `acknowledged`: it is a retry, or the send that crossed the `Ack`. It can also be a new enqueue of a message that was given up. The runtime cannot tell which, does not run it, and
    says so where the port has `dead_letter` and no `enqueued` tells: the notice `message_not_run`.
    *With `n = D` the record answers over HTTP and in the durable runtime, where it has the request* (9.8). It cannot be told apart there: a request with an id is always asked as one that may be a retry. The first answer is right for both. For a retry it is what happened. For a send of a new enqueue it is `received`, for which the adapter does nothing at the broker, so the
    broker sends the message again, which is answered by this row and, on a port with `dead_letter`, told, or gives it up, and its report makes the event; `acknowledged` would end the job there. Where the durable record has dropped the answer, the request is refused by Q10 of durable-proof.md, since nobody can say what was answered;
  - without a count, which only a port without `dead_letter` allows: 200 `ignored`, `acknowledged`, with no notice. Its broker gives nothing up, so there is no new enqueue of a message that is not done.
- *On a port with `dup`* the network can bring a copy at any time, and the duty does not help. A message in `dead` that comes again runs as a copy, with the stale mark (but, over HTTP and in the durable runtime, one that is `presumed` and comes with its last count: its record answers it, as above): no job is lost, no second event is made, and the notice `message_run_as_copy` says that if it was a new enqueue, its
  dead letter will not be told. A request that the adapter gave up waiting for, and that arrives after its retry was answered, is such a copy, and has to be counted in `dup`. `reorder` alone changes nothing here: the broker sends a message again only when no other send of it is on its way.
- *On a port with `dedup`* no copy runs, with a `dup` or without. So there a message that ended needs no record to be answered, and the ledger decides, as on a port with no `dup`: one in `done` is 200 `ignored`, `acknowledged`; one that is `presumed` is answered by its row above; an enqueue that ended, and that the broker names, is `ignored`, `told`. This
  holds where the record has gone too. With a `dup` the record answers first while it is there, and its `Ack` goes out again (over HTTP, and for a unit in the durable runtime, the answer on record comes before the step, and sends nothing: 9.8). With a `dup`, one that ended with no `Ack`, and whose enqueue nobody names, can be a copy or a new enqueue: once its record has gone it is not run, and is told (Q10 of durable-proof.md).
  (The record was asked first, and where it had gone the message was refused with Q10's breach and, over HTTP, 500 `runtime.recorded_not_run`. So the broker got no `acknowledged` and sent the message again and again: shown in both runtimes with `dup` and `dedup`, 70 messages after the `Ack`. The durable runtime did so with no `dup` too, and refused another message with the same id, and another enqueue that the broker names, which are to run.)

*A second report of a dead message* is a repeated one, or that of a new enqueue of which no send made a step. The answer is `told` and no event is made, since a second one could be false. Where it is not certain that the report is of the enqueue that ended, since the report or the entry in the ledger has no name, the notice `dead_letter_again` says so, each time. (It asked for the name in the report alone: a named report that met an entry with no name was `told` with no word, and the job of a new enqueue, whose step had failed, was lost: shown.) It does so too where the message had ended in another way (`dropped`), and for a report with another reason than `limit`. The first
report after a dead letter that was inferred gives none: it is the report of that one.

*No count speaks against a notice.* A send whose step failed came to the runtime and left nothing there, so to the ledger it looks like one that never came. A count of the sends that are missing can say that `loss` is spent, since both reached no step; it cannot say that a new enqueue is impossible. Earlier texts told the two notices above, and `dead_letter_after_ack`, only
where the missing sends fit the `loss` that was left. Shown, with `dead_letter 2` and no `loss`: `j` comes, its `Ack` and then its `Nack` are sent, the step of its second send fails, the broker gives it up, the `Nack` settles as `unknown`, and an operator sends `j` again before the report. The second enqueue does not run, and nothing was told. Now each of these is told:

| Place | Its count | Verdict |
|---|---|---|
| a new enqueue of a held message that the broker does not have any more (9.4, L5), and of a `presumed` one | the sends missing of both enqueues against `loss` | was wrong: no count now |
| a second report of a dead message | `N` sends against `loss` | was wrong: no count now, and told also where the message ended as `dropped` |
| a report of a `presumed` message after the next one of its key | the sends missing against `loss` | was wrong: the breach and the notice are both told now, and not only the breach |
| `broker_sends_lost`, at a delivery, a next message and a report | the sends that reached no step against `loss` | right: a failed step needs the `loss` too |
| `acknowledged_again` | the sends after the `Ack` against `loss` | right, for the same reason, and told in both readings: beside the notice where the message can be a new enqueue. Its text names the failed step |
| `message_replaced`; and the wait of a next message | the last count that made a step against `N` | right: the event follows with the report. The text says "made a step", and not "came" |
| a next message that shows a dead letter (L3, fourth row) | the sends missing against `loss` | right: past it no event is made, and the report tells |
| a smaller count, or one that stands still, against the last | none of the missing sends | right |

`test/broker-answers.ts` has every history within its bounds of a message that is given up and sent again before its report, with steps that fail: where no step is made of the second enqueue, an event or a notice says so.
*The price:* without `enqueued`, a sound broker's late send after an `Ack` that settled as `unknown`, a retry of its last request where no record answers it, and a repeated report each give a notice, each time. With `enqueued` there is none.
*Each notice is told, and none is remembered.* An earlier text told each once for a message or for an id, and kept its identity among the last 256. The next one with that identity can be of another job, and was then left out: `j` is given up and reported, the report comes twice (told), `j` is sent again, its step fails, and it is reported: nothing was told (shown, and four more such cases). No request is
certain to be the one that was told of: the broker's receipt does not say so, since a broker may give it again, as one does that numbers its deliveries anew on each connection. A notice too many costs a line. So a host that counts notices counts requests, and not messages. The breaches keep their identity (PO11): the kind, the port, the key, the id, and the count where they have one. The enqueue is not in it, so a breach of a second enqueue can have the identity of one that was told. **It is then told as a notice,** with the text of the breach and the words that it was told before under this name; for each kind, also where both enqueues have a name. (A second purge of one id, `message_dropped`, said nothing, and the job was gone: shown.) Where the caller has a notice of its own for the case (`dead_letter_after_ack` in the place of `answer_in_time`), that one is told.
The durable runtime stores a notice in a commit also where nothing else has changed.

*A report of a message whose `Ack` was taken* is `ignored`, `acknowledged`. (If the ledger has the very enqueue that the report names among those that ended without an `Ack`, it is a report of that one, and `told`: the `Ack` was another's.) Where it names the enqueue that had the `Ack`, the broker breaks its rules: the breach `acknowledged_dead`. Where it does not, it can be the report of an earlier enqueue, which was given up and which an
operator sent again before the report came (shown, with `N = 1`: the breach blamed a sound broker). So it is a notice of the same name.

*A removal is a breach, and not a notice:* a report with the reason `expired`, `purged` or `rejected` of a message that is held, or that never came, is `message_dropped` (9.11, point 3).

*A notice* is no breach, since a sound broker can be behind it. It is stored in the commit of the step, and told at least once, by `onNotice`, or on the standard error where the host has none. One at which `onNotice` throws or rejects is told: it is on the standard error with the error, and no later commit has it.

*A function of the host that throws.* A report and a settlement cannot be refused, so what is thrown once one is kept changes nothing of it. What a report asks of the host before that, the clock and the hook of a late response, it asks before any change of the ledger: when one throws, nothing is kept, and the same report again makes the event. (Else the ledger would say `dead` with no event made, and the report again would be `ignored`: the dead letter would be lost.)

*One id for two messages.* An id that comes with another key, name or fields than it had is the breach `message_id_reused`, and the message is taken as a new one. It was answered as a copy before, so a job was lost with no word.
From then on the ledger tells the two apart by what they are: `done` and `dead` are read by the port, the id, the enqueue and the content, and a message that comes back as itself is no reuse. So each of them has its own redeliveries, answers and report, and the breach is told once. The records of HTTP follow: a message that the ledger knows by what it is gets the answer of its own commit, or the step's where the record does not say what a message was, and no 409 since the id is on record for the other. (Before, each send and report of the first one counted as reused
too: two deaths made six events, and a retry ran the job again; shown.) Two messages of one id with the same key, name and fields are one message to the runtime.
*An instant and a value of a timeline are fields like the others,* and count as they are on the wire. The broker sends the text that it has, so a redelivery keeps them, while in the state they are relative to a clock that moves. The ledger left both out for that reason, and two messages that differ in nothing else were one: `Job(101)` with the id `j`, its `Ack` taken, and then `Job(105)` with the id `j` was `ignored`, `acknowledged`: a job was
lost with no word (shown). Now it runs, with the breach. Without ids the second one was taken for a redelivery of the first, so its `Ack` could be `stale`; it is another message now. An adapter that works such a value out anew for each delivery hands over other fields each time, and each delivery is then such a message: the job runs, and each one is told. So it hands them over as they came.
`f9-runtime.ts` has these cases for an instant and for a timeline, in process, stored, and with both hosts.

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
| A6 `dead_letter_reported` | reports each message given up | another message of the key comes with no report | L3. A report that never comes, of a key with no later message, cannot be seen (B2) |
| A10 `enqueue_identity` | hands it over with each delivery and report, where the broker has one | a message that is sent again looks like a late request | does not run it while the first one is held, and says so (9.6) |
| A9 `one_id_per_message`, and 9.11 point 1 | gives the id, a different one for each message, and the broker's count | none is given; or two messages have one id | 400, nothing is taken; `message_id_reused` where the key, the name or the fields differ, an instant or a value of a timeline too (9.6), else it cannot see it |
| A7 `one_request_per_key` | while a request of a key has no answer, sends nothing further of that key: no later delivery, no next message, no report. It hands over the same one until it is answered | an old request comes after its message was given up | takes it for a new enqueue: the job runs again, and can have a second dead letter |
| A8 `answer_to_its_delivery` | hands over the broker's receipt of each delivery (`receipt`, `Delivery-Receipt`), gets it back with the answer (`Answers-Receipt`), asks the broker for that delivery by it, and says `unknown` only where the broker does not have the message any more, and 410 where it has it and that receipt is good no more (9.2): `unknown` there would cost the job | an `Ack` that is sent again, since its reply was lost, acknowledges the next message of the key, which is lost | **cannot see it.** So the adapter's author checks it (below) |

*The check of A8*, for the adapter's author, against the real broker: put two messages of one key on the queue, let the first be delivered, and send its `Ack` twice, with the same `Answers-Id` and `Answers-Delivery`. The second time the adapter has to say `unknown`, and the second message
has to be there and to be delivered. The same for a `Nack`: let the first delivery of a message be answered with it, and while the second delivery is out, send the `Nack` of the first again. The second has to stay as it is, in its worker's hands and with its count:
the adapter says 410, since the broker still has the message. One that goes by the message's id gives the second delivery back, and its job runs twice at once. `f9-runtime.ts` has this check too, with an adapter of each kind.

*The check of A7*, one request of a key at a time: put a proxy between the adapter and the runtime that holds back the reply to one request for a while, and note each request of that key that comes before the reply. Do it with the broker's next delivery of the message ready at once, by a `Nack` that the runtime sends while the first
request is open. Nothing else of the key may come. `slowReply` in `test/conformance/adapter.ts` is such a proxy, and is run against an adapter that keeps the duty and one that does not.

*And with a message that is sent again:* let the first enqueue be delivered, let the broker give it up while the `Ack` is on its way, and put it on the queue again under its old id. The old `Ack` has to give `unknown`, and the second enqueue has to be there. An adapter that goes by the id and the count fails this: both enqueues have the same. `f9-runtime.ts` has the check, with an adapter
that goes by the receipt and one that does not.

*Which brokers have an identity of the enqueue, and which a receipt.* From memory, as the table below it is, and to be checked against each broker's documentation before it goes into the guide:

| Broker | Identity of the enqueue | Receipt of the delivery |
|---|---|---|
| SQS | the message's own id, where a move back to the queue gives a new one; else none | the receipt handle |
| RabbitMQ | none of its own: the publisher's message id stays | the delivery tag, with its channel |
| Service Bus | the sequence number | the lock token |
| NATS JetStream | the stream sequence, with the stream | the reply subject of the delivery |
| Pub/Sub | the message id, which a new publish does not keep | the ack id |
| Kafka | partition and offset | none for one message: an offset stands for all before it |

A process that hands over requests could also have a growing number, which the runtime would hold it to, so that a late request of a process that is gone is refused whatever it names: that fence is not a part of this, and is open as a choice.

By A8 an answer that is sent again does nothing, so on a port with `redeliver` the durable runtime does not count an `Ack` or a `Nack` as a `dup`; another message is counted, as on every port, unless the option `copies` says that the adapter ignores a message whose `Message-Id` it has taken. **Each message to the broker is a request of its own,**
also where one step sends several: an answer has the names of its delivery in the headers of its request. The next one goes only once the one before has settled. So a message that is no answer, and that is handed again after a crash or an attempt with no word while a later one of its step waits, reaches the broker before that one, where no run of the model has a copy
(rule 7 of the model puts it at the end; `reorder` would let the network do that, and is not the runtime's to spend; `order none` allows it). That is the breach *a copy out of place* (Theorem 1' of durable-proof.md). It says that the message *may* have been handed before: after a stop the next run cannot tell whether the attempt was made. An attempt that made no connection is none, so a broker that is down for a while gives no breach (3.5 there). Its text names the option `copies` first: `dup` on the port would be of the deliveries too, and with it `answer_in_time` is not named, and L3's fourth row infers nothing.
A component that only answers its broker sees none of this. `test/broker-units.ts` has it: a stop at every point of a run, and attempts with no word, on both stores, against the orders that the model itself can take.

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
- its count is among those that have not come (9.4, "A hole"), of `rd` or of a message that is `presumed`: it is a send of its own, and no retry; or
- `rd` is this message, it has no count (so the port has no `dead_letter`), and an answer to the last delivery has settled with none owed or on
  its way, or the delivery was rejected; or
- it is new by 9.6, or can be; but not where its message is `presumed` and its count is the last one, which is a retry or looks as one (9.6); or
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
| past the horizon `R` | - | an id whose entry has gone: run if the rule above says so; else, where no copy runs on the port (no `dup`, or a `dedup`) and its `Ack` was taken, `acknowledged`; else 500 `runtime.recorded_not_run` |

`takeCopies` counts no `dup` for a redelivery, as today.

A VIZ peer that stands for the broker may sign its requests (`Viz-Store` and the other fencing headers). A delivery then goes in as a unit of one message, with the
same names (9.2), and a report as a report. Two faults were found here by `test/openapi.ts` and `test/f9-runtime.ts` before the release: such a report ran as a delivery, so the job
ran again, and such a delivery came without its count. A signed delivery that makes no step (`ignored`, or no free place) is answered, and does not become the answer on record, as for one that is not signed. (It did, and was then the answer to each send with the first count, so a new enqueue got `ignored`, `acknowledged` with no word: shown. The same held for `receiveUnit` in process;
of a unit of several messages, one of which made no step, the record answers for the others.) On a port with `dead_letter` a unit (`POST /v0/{entity}/{port}`) is 404 over HTTP, with either adapter, since its messages have no place for the count.

**One name for two messages, and the two answers to it.** A client that gives one name to two requests breaks E3, and gets 409 `runtime.id_reuse`: nothing runs, and it can
name the second one otherwise. A broker cannot: it would send the second job again until `dead_letter`, or drop it at the 409, and the job is lost. So on a broker's port a message whose id the ledger has for another message goes
to the step, before the 409 is looked for (`sentAgain`, in both adapters and in the durable runtime), and it runs with the breach `message_id_reused` (9.6). A port has one of the two at a time:

| the second of two different requests | a port with no broker | a broker's port, `serveHttp` | a broker's port, `serveDurable` |
|---|---|---|---|
| named by `Message-Id`, or by both headers | 409 `runtime.id_reuse` | it runs, with `message_id_reused` | it runs, with `message_id_reused` |
| named by `Idempotency-Key` alone | 409 `runtime.id_reuse` | 409 `runtime.id_reuse`: the key is no id of a message there, so the ledger has none | the key is the message's id (Q8): it runs, with `message_id_reused` |

(On a port with `dedup` or a `dup` budget, `serveHttp` has no 409 for a `Message-Id` alone: its record, or the budget, answers it. Of an id that the ledger has forgotten, past its 256, the kept answers and
the response index still say 409.) The ledger compares a hash of the queue, the name and the fields, without the sender, of which a caller's ids are its own already. An instant and a timeline value are in it as the wire has them, and not as the state keeps them, relative
to its clock. The adapters compare `Runtime.asksOf`, the sender, the name and the fields. Both read the values as `Runtime.message` gives them, so a value in another form (`12.5`, `"12.50"`) is the same message to both. `test/f9-runtime.ts`
(`oneName`) has each cell of the last two columns, with `authenticate` and without, and a mutation for each guard.

**The messages that are taken off early.** L5 is in `settleIn`, before the adapter is told that the message is off. So an `Ack` that the
host settles by `runtime.settle`, also inside `output` before it is handed over, ends the message in the ledger and is sent no more. The
host has then said that the broker has it. L6 takes nothing off: a stale answer is still sent.

### 9.9 Upgrade

- **An instance** gets a number of its broker rules, `ledger: 1`, stored where a port has `redeliver` (`rules` is taken, by the zones).
  One without it is converted once, when it is read. Of the old `rd`: its id is the side's (`PeerSide.rd.id`). It is kept if the component
  has sent no `Ack` for it; one with the old mark of an `Ack` on its way (`d`) is kept as well, so the settlement ends it. `nk` becomes the
  least of `N` and the old `nk` plus one if an answer is owed, and 1 at least. That this is the count at the broker is **Lemma V (the count of an upgraded message)**: the old `nk` counted the `Nack`s taken, and a message that waits for its answer has had one delivery more. It is argued, not proved, for the contracts that section 1.2 leaves; a delivery that
  was lost before the upgrade is not in the count, so the runtime's number can be too small, never too great, and the next delivery says the right one. An answer on its way from before has no name; it is taken as one to the last delivery. A converted message has no
  hole at its next delivery: it starts from the count it comes with.
- **No second event.** Before the ledger the event was made in the step of the `N`-th `Nack`, and the message was then forgotten. Its report
  comes after the upgrade, and would be "of a message that never came". So a converted instance keeps the mark `from: 0`, and for a report
  whose id is neither `rd` nor in `dead` or `done`:
  - the response index has the id, in the same conversation: 200 `ignored`, `told`. The version before kept each message that was not over as `rd`, and what came later is in the ledger, so this one
    had its event or its `Ack`;
  - the index has no trace of it (it is past the horizon, or there is none, as in process): it cannot be known. No event; 200 `ignored`, reason
    `before_upgrade`, and a breach with the report's fields, so that a dead letter which was not told is seen by the host.

  A new instance has no mark. The host's word that the reports from before are through, which would take it away, has no call yet (B6 in 9.12).
- **The sides** change (9.4), so `SIDES` takes the next number, and `peerWiden` widens a stored one, as it did at the last change. An instance of a program
  with no broker's port is read as before: its sides of the number before are of the same rules.
- **A durable file** needs no new format: the fields are in the instance's data. A run writes them at the first commit of the instance. An older version
  would pass over the ledger, and then drop it at its next commit. So a payload with a ledger names it in `needs`, as `inst.broker` (item9-proof.md 3.14), and a version that
  does not know the name refuses the store at its start with `runtime.stored_needs`. Shown once with the runtime of the commit before this one; `test/durable-runtime.ts` has a mutation that leaves
  the name out.
- **A `dedup` record from before rule 12** has no `Ack` of a later step. It is read as it is, and needs no other format: a record is a list of messages with the ids that they went with, and the `Ack` is one more. An `Ack` that the component makes after the upgrade goes in. One that it made before is not known any more: such a message is answered as before, with nothing. An older version reads a record with the `Ack` as one of a first step that sent it, and sends it again.
- **Back to an older version:** it would take `nk` for something else. Not proved, so it needs the broker's queues empty.
  *And the queues to the broker.* A version from before B14 does not read the mark `alone`. If messages of one step wait on a queue to a broker when it takes over, it hands them as one unit. No message is lost, but the unit has a second name (the one of the whole step, without the number at its end), so a receiver that knows units by their names does not know a message that it had before; its answers go without
  the names of their deliveries, which that version does not give to units; and an operator who wrote down the name of a unit has to look it up again. So let these queues run empty first (argued from the code of the two versions, not run), as before a version that adds `redeliver` ("Brokers" in spec.md). *And forward again:* the mark is still in the entries that wait, and each goes alone again. The new run counts only the first of them as one that may have been handed,
  while the older version handed all of them: a copy of a later one is then not counted, and an `Ack` among them counts as one that the broker does not have, so the next message of the key is told as `message_replaced` or `answer_in_time`. No message is lost in this case either.
- **The ledgers of the commits before the release of 0.2** (without the content in the key, without the marks of L5 and L3) were never in a release: 0.1.0, 0.1.1 and 0.1.2 have no ledger and no durable runtime. So no store of a user has one, and nothing converts it. A store that such a commit wrote can give a false breach when it is read (shown, two of them): start with a new store.

### 9.10 Gates, mutations, and the red tests

- `test/f9-runtime.ts`, from the paused work: a broker written by itself, with ids, enqueues, counts, losses, late copies and **late settlements in
  every order**, against the set of the model's states. New: a report at each point of 9.5's table, and the store read again after each move.
  And the last move of a run made once, with a stop at each point of it and no request after it, on both stores: what its commit has to tell (a notice, a breach, a broken property) is told by the next run from the store. A retry would tell a notice a second time, and hide that the stored one was lost.
  Rule 12 has seven scripts there, two of them on an instance that was stored before the rule, and five mutations. The brokers of these walks, of `test/honest-peers.ts` and of `test/peer-worlds.ts` take an `Ack` that a record gives again as one that is in time (A11).
- `test/broker-answers.ts`: the answers to one message, every case within bounds: L5's rule against every broker, the runtime against that rule, `answer_in_time` against the checker, and L3's fourth row against every run of the model, with a history and a mutation for each of its conditions; and a message that is sent again before its report, which is told where it does not run.
- `test/broker-units.ts`: the units of what one step sends to a broker (B14): two jobs, a stop of the durable runtime at every point, and attempts with no word, on the memory store and the engine, against the orders that the model can take; the next message of a key at each point of a queue that waits; a long queue whose transport answers at once, and the same queue with an error thrown at each call that the runtime makes of its own while it hands it over, one run for each call, so on every machine the same (with a full stack at many depths beside it): it goes on at the next wake, and both places that mark the publisher have to be reached; a broker that is down, over HTTP; and a unit that goes alone, settled by the operator. With a mutation for each condition of Theorem 1', for the mark `alone`, and for each of the others. With `--long`, all programs on the engine too, a stop twice, and 1,000 messages over HTTP.
- `test/ledger-source.ts`, a part of `test/broker-units.ts`: two rules that each place of the ledger in the source has to keep, read with the types of the program. A field of a record that an earlier step left is written only after `saved` has the record, and a loss is taken off the budget only where its place hears how many are past it (4.8 of item2-proof.md).
- `test/broker-torn.ts`, a part of `test/broker-units.ts`: a step that an error of the runtime cuts (9.4). Stored: at each internal call of a delivery, a timer, a settlement and the operator's own. In process, on `per` and keyed components, and ports with a broker, request clauses, `dedup` and exchanges: an error at each internal call and at each use of a map, a set, an array or JSON until the step is done or undone, and a stack that is really full, at every second depth of the calls before it. Each time the instance is as it was, field by field and exported, and the same entry again gives the same answer, ids, messages and timers; or the step is done, whole, and the error has its answer. And `serveHttp`, with a settlement and a timer's step that are cut; and `serveDurable`, with each of its entries and each answer of its transport (durable-proof.md 3.9).
- `test/broker-cross.ts`, a part of `test/broker-units.ts`: what one step sends, **crossed** with all that can happen at each point of its sending. A case of the lists above is one that somebody thought of; reviews kept finding the one beside it. Here a contract has one to three messages of the component with an answer among them, in the step of the job or in a later one, with `dead_letter` 1 to 3 or none, a `dup` or a `loss`, with and without
  an order. Before each settlement can come: the next message of the key, the same one again, each with a step that is made or fails, the request once more, the end at the broker, its report, once or twice, a purge, an operator's new enqueue, a stop with a new run, the end of the delivery's time, a broker that has again what it ended; and the answer can be late, without a word, taken with no word, or of an attempt that made no connection. The broker is one of its own and keeps the truth: what came to it, and how each message ended.
  No output is written down. Five laws judge each run: (a) each message that a step made comes to the broker, or the host is told of it; (b) each job has a step, its event, or a word; (c) nothing is told that the broker's truth denies, and no dead letter is made that the broker did not give; (d) once the broker answers, nothing is left, and the next job of the key has its step; (e) where the broker and its adapter kept to their duties, no breach is told and the events are those of a run of the model, for which every action is tried on the step function (and not the list that the search takes them from); and more lost sends than the `loss` allows
  are told, each once, at the first send or report that shows for certain that it was lost, and at no earlier one. Where sends pass each other that is the second later send for the one `dup` of these ports (9.4, "A hole"), counted from what this broker sent and lost, and not from what the runtime keeps. What a failed step told is left out of that sum, since its count went back. The sends of this broker come one at a time, each before the next is made, so the law sees no breach that is false because a send was still on its way: the scripts on holes of `test/f9-runtime.ts` have those, and its walks of sends that pass each other. Not judged by (e): a run after a removal, which the model does not have, and one with the notice `dead_letter_after_ack` or `dead_letter_out_of_order` (B13 and HR8 of 9.4). Each single move on the contracts of one message is played; so is an attempt that made no connection, or had no word, then a stop, and then the next message, the same one or the report; and 500 runs with up to three moves are drawn, four on each contract (the time goes into the program of each); and the contracts of one or two messages with a `queue` of 1 and of 2, those that `viz check` proves, with an answer that is late or has no word before the next message, the same one, or the report ("The room" of 9.4): none of them may be refused; with `--long` those of two messages, and 60,000 drawn, by a seed that can be given. Twenty-six faults that were found one by one before, or by this test, are its mutations, each with the run that finds it.
  It found three when it was new: an `Ack` whose attempts made no connection counted as handed (9.4, "Sent, or handed"); the notice `dead_letter_out_of_order` said that the broker holds a later message where it holds none; and the sends that a report after the next message shows as missing were not taken off the `loss`, so later ones past the budget were not told.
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
| `durable-l0.ts`: `broker-crossing`, `broker-crossing-on` | L4 (a stale answer is on its way there; its rule: B11 in 9.12) | green | green |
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
mutations, `peer-worlds.ts` (2,384 contracts), the conformance suites in process, over HTTP, with the adapter and with the examples, and `honest-peers.ts` with keyed programs that have
`dead_letter`. `f9-runtime.ts` runs each script on 7 hosts: in process, stored after each step, and over both adapters, with and without `authenticate`, one of them started again after each move. A mutation is run on every host until one finds it. It has besides:
random walks of a sound broker, its adapter and the component, each at its own pace, with replies lost, an operator who sends messages again, before their report or after it, and late requests of an adapter that is gone. They must give no false event, and no breach but `answer_in_time`, which has to be told where it is due and nowhere else. 300 more are of a broker on a port with a `dup` and no order, whose sends pass each other. Half of them keep the budgets of the port and the others go past them. Each keeps a list of what the broker sent and, by the rules of 9.4 ("A hole") and not from the ledger, an account of what the host has to be told at each move, with its numbers. They find both faults that this case had: a lost send that nobody is told of, and a sound broker that is told `message_replaced`. The broker of the walks tells enqueues of one id apart by the receipt alone; the same walks with an adapter that goes by the id and the count must go wrong;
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

- **Proved by hand:** what `viz check` says of a program is true of the model of the broker. Left out: programs with time, `--workers`, `--accelerate` (J11), and one shortcut of the search with `dedup` and `dup` (J10).
- **Argued and tested, not proved:** that the running program does only what that model allows (B16), and that a message kept from before an upgrade has the right count (Lemma V).
- **Assumed:** the duties of the broker's adapter and of the broker (A1, A5 to A12, section 6), that no more than 256 later messages end before a late send or report (HR1), that a report comes before the next message of its key (HR8), and that the broker behaves as declared.

**After the approval below, on the same day, the owner approved six changes,** each from a program that showed a fault: what a send of a `presumed` message is, and the duty of one request of a key at a time (9.6, 9.7); a message whose last sends were lost is given up when the next one comes (L3); a report of a
message whose `Ack` was sent, after the next message, is a notice and no event (9.5); an answer that is sent again is not counted as a `dup` (9.7); and one id for two messages is a breach (9.6). Two more came from the walks with an operator: a held message that comes again with a smaller count is a new one, and a second report that can be of a new enqueue is a notice (9.6). Point 5 below is to be read with 9.6.

**Then three rules, approved by the owner,** each from a program that showed a fault: the identity of the enqueue is a duty where the broker has one, and without it a held message that comes with a smaller count is answered as before, with a notice (9.6; this takes the place of "a held message that comes again with a smaller count is a new one" above); a receipt for each delivery (A8, 9.7); and the assumption `answer_in_time` (9.4).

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
   always tell it from a late copy. *Recommended:* it is taken as new work, so in rare cases a job runs twice. *Corrected after the approval:* the text said "and none is lost", which is false without the broker's identity of the enqueue. The operator's second run does not take place
   - when the `Ack` of the first one was sent and is known only as `presumed`, and the message comes with a count that is not smaller than the last one (9.6: the notice `message_not_run`);
   - when it is moved back before its report and comes with a count that is not greater than the last one (9.6: the same notice; none in one case: B12).

   In each the job had run before, or was given up before; what is lost is the second enqueue. With `Enqueue-Id` neither arises. (A third case, an old `Ack` that the broker takes for the new enqueue, is closed by the receipt: A8.)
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

- **B1, more than 256 ended messages** of one kind before a repeated report or a late send: a second event, or a second run of the job (HR1 in 9.4). That such a send also took off the `Ack` of the message that is held is closed, at the cost of one mark in the ledger (L3); it is open only for a port whose adapter gives no counts.
  Such a late send can also tell `broker_sends_lost`, since what came of its message before is forgotten: on a port in order, and now with a `dup` and no order too. Five sends of `j` come and have their `Nack`, the seventh comes before the sixth and has its `Ack`, 300 messages of the port end, and the sixth comes: four sends are told of as lost, and with 255 messages none (shown, in process). It is the same breach of HR1 that runs the job again.
  *Way to close it:* where the ledger has forgotten an end, the first send that comes of a message that it does not know tells nothing, and a later one or the report does. *Costs:* after its first 256 messages each port has forgotten one. So with no `dead_letter` a message whose first sends were lost, and that is done by the one that came, would be told of no more. *Not done for that.*
  Solutions: (a) a horizon that the host sets; (b) `dedup`, whose ids are kept. Recommended: (a), with 256 as it stands.
- **B2, a report that never comes,** of a key with no later message. Solutions: (a) a call, in process and over HTTP, that lists the messages kept, with their
  age and count, the oldest first, and marks those with `nk > N`; (b) a time after which it is a breach. Recommended: (a); a time would be a new rule.
- **B3, a waiting message (L3) whose predecessor's `Ack` never settles,** since the peer is down and `attempts` has no bound. Solutions: (a) the status
  shows it, and the operator settles the `Ack`; (b) a bound on the wait, after which the old one ends as `presumed`. Recommended: (a); (b) can
  put an event after the next message.
- **B4, the instances of a `per` component** are not removed when their work is over, with a broker or without. Solutions: (a) a call that
  removes an instance which is at its start with nothing kept; (b) the store's retention. Recommended: (a), as an item of its own.
- **B5, the time of a durable step grows with the messages that wait at the broker** (9.3 has the measurements, what the number grows with, and what bounds it). Only time
  depends on it. Solutions: (a) a record of its own for each resting conversation, written in the commit that makes it rest or takes it back, and read when an input for its key comes: a step
  then costs the same whatever waits; it changes what a commit of the store writes, so it needs its own proof that a run which stops between two records leaves neither half; (b) the
  payload is read once for each entry and not for each part of it, about a third of the time. Recommended: (a), as the next step after this one, with `scripts/bench-kept.ts` to show the gain.
- **B6, the mark of an upgraded instance** (`from`, 9.9) stays, so each report of a message that the instance does not know is `before_upgrade`, with a breach, also long after the upgrade.
  Solutions: (a) an option of the runtime with which the host says that the reports from before are through; (b) the mark goes by itself after a time that the host sets. Recommended: (a).
- **B8, a report that comes after the next message, of a message that never came** (HR8 in 9.4). All the sends of `j` are lost, `j2` of the key comes, and then `j` is reported. The event is made at once, while the broker holds `j2`, and no run of the model has it there. *Built for 0.2 (approved by the owner):* the host is told that it is out of order, by the notice `dead_letter_out_of_order`.
  *Left for 1.0:* the report is accepted, 200, and stored in the same commit, and its event is made when `j2` is over at the broker and before the next message of the key is taken. Checked on paper:
  - *It is a run.* Where `j2` is over nothing of the key is held, so `env_send` of `j`, its `N` sends each lost, and `redeliver` past `N` can follow: the actions of 9.5's row "of a message that never came". They spend `N` of `loss`, and past it
    the breach is that row's. The conversation that has just ended frees the place that `env_send` may need.
  - *Order.* The event comes after all of `j2` and before the message that follows, as in that run. That `j` was in truth sent before `j2` is seen by no property: no send of `j` was received.
  - *Time.* The event has the time at which it is made. The model bounds neither the time between sends nor that before the end, and those sends can all fall in one instant, so a run with the event at that time exists.
  - *What it needs.* The waiting reports are part of the stored state, in the order they came, and `inferred` can hold more than one event: `j3` can show that `j2` was given up, and then the order is `j2`, `j`, `j3`. A report that is repeated while
    it waits is `told`. If `j2` is never over, the report waits as long, as the message in B3 does: the status has to show it.
  - *What it costs.* A list in the ledger, so a name in `needs`; the event leaves the answer to the report, which has to say `waiting` (a kind of answer that no host knows today), and comes with the answer that ends `j2`, or with `j3`.
- **B9 and B9b, closed by the duty A8.** An operator sends `j` again without `Enqueue-Id`, while an answer about its first enqueue is on its way. That answer names `j` and a delivery, and the new enqueue can have both. A broker that goes by them (a) takes the old `Ack` for the new enqueue, which is over and did not run, and neither the runtime nor the adapter can see it;
  (b) takes the late `Nack` for the last one of the new enqueue, and the runtime, which holds that it was given up, makes a dead letter that the broker never gave when the next message of the key comes. With the receipt of the one delivery the old answer is `unknown`. The walks of `f9-runtime.ts` have this broker: it knows no enqueue from another but by the receipt; and the same walks with an
  adapter that goes by the id and the count go wrong, which the test asks for.
- **B10, two messages of a key without ids and with the same fields,** instants and values of timelines as they are on the wire included. The second one is a redelivery of the first by 9.4, and nothing tells them apart. If the first one's `Ack` settles after the second came, the answer to the second is `stale`, and the broker sends that one again: it runs twice, and none is lost. Solutions: (a) ids, which
  every broker of 9.7 has; (b) an id required with `redeliver` alone too. Recommended: (a), with (b) for 1.0.
- **B11, the rule of the stale answer, out of order.** On an ordered queue the rule of 9.4 (both places are kept from the moment an answer is stale) is needed. An earlier text said that no test needs it, and recommended to take it away. The witness is a contract that never returns to its start, so that the place "at the start" does not
  cover what the rule adds: `STALE` in `peer-worlds.ts`, with its mutation, where without the rule a message settles as taken that the broker never took. The model of the broker in that test had the same fault, and let a message sent under a message that is over move the broker. *Open is the same line on a queue out of order:* there a side has no log
  (L0-F23 of durable-l0.md), and the place "at the start" takes from the others what the broker may still have to take. With an empty list there nothing was found to change. Solutions: (a) a contract that fails without the line, looked for among those that never return to their start; (b) a lemma that each kind that the broker may send again stays in `u`,
  so that a place of the start stays with all that was sent. Recommended: (a) first, since it found the ordered one.
- **B12, a message that is moved back while its last answer has not settled.** The runtime does not know yet that the broker gave it up, so the send with the last count is a retry to it: the first answer, and no notice. The new enqueue does not run at that send. Solutions: (a) `enqueued`; (b) the operator moves a message after its report; (c) the
  notice also here, at the price of one for each retry of a request, which is common. Recommended: (a), and (b) where the broker has none.
- **B13, a next message that shows how the one before it ended.** The broker gives `j0` up, a later step sends its `Ack`, which settles as `unknown`, and `j1` comes before the report. *Built (approved by the owner):* where the contract does not let the broker send `j1` after that `Ack`, and lets it at the start, the dead letter of `j0` is made before `j1` is handled, under the conditions of 9.4, L3. `j1` is then judged by itself: the component's
  part is where its `Ack` took it, so `j1` is rejected, as the model rejects it, and comes again. *Narrowed after a false dead letter was shown:* the broker must have nothing to send after that `Ack`, since another message can have come and made no step. *Left:* where a condition does not hold there is no event, and the report gives the notice `dead_letter_after_ack`. On some of these ports a run of the model would show it all the same: with a `loss` (the `Ack` lost costs one, so the state has to say which is spent), a `dup`, no order, or where a later message of the component can have moved
  the broker only if the broker took it, which it did not. A contract that is at its start again after an `Ack` can never show it. Solutions: (a) the same rule for one of these ports at a time, each against all runs of the model in `test/broker-answers.ts`, which counts the cases that are left; (b) B8's stored report, which gives an event its place whenever it comes. Recommended: (b), for 1.0.
- **B14, two answers of one step went to a broker without their names: closed (approved by the owner).** `serveDurable` handed what one step sends on a queue over as one unit, one `POST /v0/{entity}/{port}` with none of the `Answers-*` headers (shown), so the adapter could not apply them by the receipt. On a port with `redeliver` each message is now a unit of its own (9.7), as in process and with `serveHttp`.
  What goes alone is written with the entry in the commit that makes it, so the units are the same in every run, also where a version adds or drops `redeliver`. What it costs: one request and one commit for each message, where a step had one of each. Each of these commits reads and checks the state record, which lists all that waits in the instance, so a step of `n` messages costs in the order of `n` squared: measured on the memory store, 0.3 s for 50 messages, 4 s for 300 and about 200 s for 2,000. For the few messages with which a worker answers this is nothing; a component that sends its broker hundreds in one step should send them in several, or in one message that has a list.
  *Open:* a commit of the settlement that reads only what it changes, which needs a state record that does not list all that waits, or a check that goes on from the one before. The other cost is the breach *a copy out of place* for a component that sends its broker another message than its answers, whose adapter does not ignore a repeated `Message-Id`.
- **B15, a message that was purged or expired, and the next one of its key before the report: decided.** The third and the fourth row of L3 took it for one that was given up (shown for both: the answer is on its way, a purge, `unknown`, the next message, and then the report `purged`, which is `ignored`). The adapter reports a removal with its reason (9.5), but no duty says that it does so before the next message comes.
  *Decided:* the fourth row makes no event where the `Ack` was sent in the step that took a delivery. A proof excludes the dead letter there, so the runtime named `answer_in_time`, a breach, of a broker that did no more than remove a message. The report now says what it was. The third row stays as 9.11 has it.
  *Left:* in the third row, and in the fourth with an `Ack` of a later step, a message that was removed gets the event `p~DeadLetter` if the next message of its key comes before its report. The model has a run with that event at that place, so no property that is proved is broken by it; but a host that counts dead letters counts one that was a purge, and the report `purged` that comes later corrects nothing (`ignored`, `told`).
  *What would close it:* a declaration of the host, or of the adapter, for a broker that announces removals before it sends the next message of the key; then the runtime can wait for it. As a duty of every adapter it was not taken: a broker that tells nobody of a removal leaves the adapter only the way to hold every key back at the last send, which 9.11 refused for the dead letter.
- **B7, a unit over HTTP on a port with `dead_letter`** is 404. Solutions: (a) each message of a unit gets the members `delivery`, `enqueued` and `receipt`, which `receiveUnit` of both runtimes takes already in process;
  (b) one request for each delivery, as now. Recommended: (a), when a broker's adapter that hands over groups is written.
- **B16, the step of the ledger is argued and tested, and not proved.** Theorem L0, and with it Theorems 1 and 1' of durable-proof.md, rest for a port with `redeliver` on 9.4.
  *What is missing:* an invariant that ties what the runtime keeps (`rd`, `nk`, the marks, `kept`, `done`, `dead`, the answers on their way) to a state of the model's broker, and for each input of the table in 9.4 the proof that the actions named there are enabled and lead to that invariant again. Three parts are not in lemma F of durable-l0.md: the run is chosen by what an answer says later (`unknown`); two relations are no equalities ((a) and (b) in 9.4); and a report or a settlement moves the state with no step of the component.
  *How:* (1) write the ledger as a machine of its own, a page of rules, with the broker's side of the model; (2) prove the invariant by cases over its inputs, with the run chosen at the end of the execution, as lemma F does; (3) tie the code to the machine by a test that runs both on each input. Solutions for (2): (a) by hand, with a reviewer; (b) by a search of all pairs of the machine and the model for small `N`, queues and contracts, and a lemma that a larger one shows nothing new. Recommended: (b)'s search first, since each fault so far was found by a program, then (a).
  *What covers it until then:* the tests that 9.4 names under "What it rests on", with their mutations, under the assumptions of section 6, and HR1 and HR8 of 9.4, and within the bounds that each test states.
- **B17, a step that an error of the runtime cut, in process: closed (solution approved by the owner).** `Runtime` has the instance in memory alone, and went on with the part of the step that was written: a message that it sent was handed to nobody, a timer was armed no more, or every later entry on the instance threw. (Shown: one error was thrown at 407 of the internal calls of a delivery, and 59 of them left such an instance; for a timer, 11 of 65.)
  *Built:* the parts that a step writes are kept as they were, and put back (9.4, "A step that is cut"). Not built: a copy of the instance for each step, and an instance that refuses its entries after such an error, which would be a new result for a host.
- **B18, on a port with `dedup` an `Ack` of a later step that the broker refused was not made again: closed by rule 12 (approved by the owner on 2026-12-28).** The `dedup` record had what the step of the delivery sent. The broker refused the `Ack` of a later step (the time of the delivery was over), sent the message again, and it was `replayed` with nothing, each time: without `dead_letter` the job came again without end, though it ran.
  Random runs of a log that refuses an `Ack` of an earlier delivery in 7 of 10 cases: 64 of 800 ended with a job that is never acknowledged, and none does now (in process; with the durable runtime for a part of them, 63 of 800 and none). The other solutions were a notice for the operator, and `dead_letter N`, which gives up a job that ran.
- **B19, a copy by `dup` of a job that is over, and a host's own `fresh`.** With `redeliver` and `dup` on a port, a copy of a job can come after its end, and the model's network has it until then. The runtime keeps the id and a hash of such a job, and not its fields. So it does not see that a value of the host's `fresh`
  is one of them, and the handler of the copy finds a field equal to the value that it took for new: a program that is proved never to send `Bad` sends it (shown). It needs a host that gives a value that a peer sent before, against its duty (docs/spec.md, "Generating code and running it"); with the default it is the chance of a clash (NV, item5-proof.md, 4.3).
  Solutions: (a) on a port with both faults, and where the host gives its own `fresh`, keep with each job that is over a hash of its key and of each of its opaque fields, as long as its id is kept (at most 512 for each port of an instance), and look for the new value there too; (b) the duty stays the host's, and is named in the ledger of assumptions, as it is now.
  Recommended: (a). The check is then complete for the jobs that end from then on. It costs about 25 bytes for each hash in the payload, which each commit writes whole (B5), and nothing with the default.
  *The same of a job whose `Ack` the broker does not know, where its record has no fields.* They are on record where the host gives its own `fresh` and the port has `dead_letter`. They are not with the default, as nothing looks for them: 256 such jobs, each with a field of 1,000 characters, made the payload 305 kB in place of 41 kB. So a host that goes from the default
  to its own source finds records without them, and so does one whose records are from an older version, or from a program without `dead_letter` on the port. Of these the key is looked for, and a field is not, until the next message of the key, the dead letter, or 256 later records of the port (shown). Solutions: (a) a hash of each opaque field on record with every source; (b) the duty stays the host's, as above.
  Recommended: (b). It takes a change of the host or of the program and a value that breaks the duty, and it ends by itself; (a) has every host pay for it, with the default too.
- **B20, a program that takes over a state, with another `dup`, `loss`, limit or order of a port.** The rules of 9.4 and 9.5 read these from the program that runs. The sends that are still open were made under the program before it, so a sound broker can be told a breach. Shown, on the hosts that can go on with another program; `%` is the change:

  | The port before, and after | What happens | What a sound broker is told |
  |---|---|---|
  | no order, `dead_letter 4, dup 3`; then `dup 1` | `j#1:nack taken % j#4:nack taken j#2:nack` | `broker_sends_lost` at the fourth send, and the second and the third still come |
  | no order, `dead_letter 3, dup 2`; then in order with no `dup` | `j#1:nack taken % j#3:nack taken j#2:nack` | the same, at the third send. With an `Ack` that settled as `unknown` before the change it is `acknowledged_again`, and with an order and the `dup` it is `broker_sends_lost` |
  | `dead_letter 3, loss 1`; then no `loss` | `j#1:nack taken % j#3:nack` | `broker_sends_lost`, for the send that was lost before the change |
  | `dead_letter 2`; then `dead_letter 3` | `j#1:nack taken j#2:nack taken % !j` | `broker_sends_lost` at the report, for a third send that was never made |

  *Who can meet it.* `serveDurable` refuses a folder to a program with other contracts, and the faults and the order are in them (`runtime.store_other_program`, also with `replaces`). So it takes a host that keeps the state itself (`exportInstance`, `importInstance`), or `replaces` from a store that another version of vizlang wrote, where the contracts cannot be compared. docs/spec.md ("Brokers") asks for an empty queue before such a change.
  *Solution:* the ledger keeps, for each port with a broker, the `dup`, the `loss`, the order and the `N` under which the sends that are still open were made. It is written when the instance is made and when another program takes it over. Each rule of 9.4 and 9.5 that reads one of the four reads, for a message that the earlier program had, what allows the broker more of the two; and the earlier values go once the ledger has no message of theirs. To prove: a run of the two programs, one after the other, is then a run of the model with the greater budgets.
  A number kept with the counts that are missing is not enough: in the first row none is missing yet at the change. Keeping the `dup` alone would close the first two rows for a message that is held, and nothing else.
  Recommended: the solution as it stands, with the first release in which a folder goes on under other contracts, which needs it.
- **B21, two enqueues of one id, on a port with `dup` and no order.** A late send of the older enqueue comes while the component has the newer one. It runs as a copy, which the contract rejects there, and that answer takes the place of the newer one's on record. So over HTTP a repeat of the newer one's request is answered with it, 409 `rejected`, though its own step was made: `j#1:later@e1 go unknown j#1:later@e2 j#2:nack@e1 j#1:later@e2`, with `dead_letter 2, dup 2` (shown). In process such a repeat runs as a copy and is rejected too. A broker takes that answer for no `Ack`, and sends the message again or gives it up, so no message is lost and no breach is told.
  Solutions: (a) one answer on record for each enqueue of an id, by the broker's name of it; (b) a late send of an enqueue that is over puts no answer on record, and a repeat of that request runs as a copy again, which spends one `dup` more. Recommended: (a).
- **B22, the `dup` of a port over its messages.** The rule for a lost send (9.4, "A hole") gives each message the whole `dup` of the port. With `dup 1`, and for each of two keys a first send that is missing behind a second one, one of the two was lost: the broker had one `dup`. Nothing tells it before a report, and with no `dead_letter` nothing does.
  Solution: the ledger counts, for each port, the `dup` that was spent for certain, and the rule takes it off. A later send that came before an earlier one which also came is such a one, and so is a copy of a count that had come. To prove: each of these is another `dup` of the run, whichever run it was; and for the sends that are missing, that the least `dup` over all messages is the sum of what each needs. It costs one number for each port. Recommended: this, with the proof of B16, whose invariant has the budgets in it.
- **B24, a timer or a contract's timeout in whose step `fresh` or an external throws.** The step ends, and nothing of it stays. A message comes again from its sender; a timer has none. `serveHttp` and `serveDurable` tell the host, and do not fire it again in that run (shown for the two, on both), as docs/spec.md says of an error of a function of the host ("Time");
  `serveDurable` fires it at its next start, or when it arms the timers of the instance after another error (durable-proof.md, 3.9, (6)). No proof is false by it: that a timer fires within its `lag` is an assumption, and a later step tells the breach. But what the timer had to do stays undone. A host that calls `fire` or `timeout` itself can call it again with the same generation, and the step is then taken (shown).
  Closed for a value of `fresh` that the instance holds (`runtime.new_not_fresh`): both adapters make the step again after `retryDelay`, with its generation (the same place, and `test/new-values.ts`).
  *Solution for the rest:* both adapters try such a step again in the same way, for as long as the host's function throws. It is a decision of its own, since each try asks the externals of the handler again, those before the one that throws too, and one that is down may be so for hours. (The next value of `fresh` is as a rule another one, so there the second try is the last.) A step that is refused for its own violation is not tried again: it would be refused without end. For that the runtime has to say of a refused step which of the two it is. Recommended: this, for both adapters.

## 10. For 0.4: the limits of a queue

The owner wants the queue of 0.4 to have limits that each queue sets, also for consumers that do not use VIZ: the longest time a
message is kept (max TTL), the most space, with the choice between refusing the new message and removing the oldest, the most
deliveries, and the time to wait for an `Ack`. The model already covers the last two, and a queue that refuses: the broker *may*
redeliver and need not, so any time to wait for an `Ack` gives runs the model has (one that crosses the `Ack` at the cost of a
`dup`), and the most deliveries is `dead_letter N`; a queue that is full and refuses the new message is `Publish`'s `Rejected` at
the producer, and to the consumer a message that was never sent, which no peer of the model has to send. A message that is removed
after a delivery and before its `Ack`, for its age or for space, is covered at the consumer only where no later message of its key
follows: it is a broker that does not redeliver. With a later one it is not (this section said that it is, until 2026-12-30): by rule 1 of the
ledger the broker keeps the message until its `Ack` or its last delivery, and sends no other of the key before. A worker that
refused job a and then has job b sees a run that the model does not have, and a property can be proved and fail there; the runtime
tells it as a breach, `message_dropped` or `message_replaced`, and a proof lists it as what it assumes (A12, section 6). A native queue therefore keeps a message that was delivered once, or needs a rule for this too.
A message removed or expired *before its first delivery* needs a rule as well. The consumer's safety does not need it, for the same reason as above, but no property can
speak of it: the producer had `Accepted`, and the message never comes, which between the two is a loss that no `loss` budget
declares. It needs an event of the broker (`~Expired` for the time, and one of the same kind for the space, with the message's
fields), a declaration on the queue that allows it, and Q1 ("no loss after confirm") stated with that exception, so that a program
that counts on every message has to refuse such a queue or handle the event. For a consumer outside VIZ the same limits are the
queue's own configuration: the queue's proof (N1, N5) covers what the queue does, and not what that consumer does with a
redelivery.
