# F9': the ledger of a broker

The proof note of the semantics of every broker port (docs/spec.md, "Brokers"; docs/design/item3-proof.md: decision Q8 (b), items OI-1
and OI-8). F9 is the semantics of 0.1. **Status: the rules of the checker and of `viz run`, approved by the owner on 2026-12-25** with the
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
in.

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

**What the network does is not in the ledger.** A copy that `dup` makes is no send, so it does not count. `loss` can lose a job or
an answer; the broker keeps the message and sends it again. A `dedup` record answers each redelivery with what was answered
before; the broker counts that delivery as any other, so a message that always fails ends in the dead letters.

**`dead_letter` needs `redeliver`** (`type.dead_letter_needs_redeliver`). Without it the broker sends a message once and has no occasion to give it up.

### 1.1 What the rules mean for a property

- *`never p~DeadLetter`* needs that some delivery of the `N` is answered with an `Ack` that arrives, in time. A worker that
  answers in a later step, or a port where `loss` or `dup` can use up the deliveries, does not have it.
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
dead letters of a port are **seen** when a property or a goal has `p~DeadLetter` without a key.

- **R1.** A waiting message with a named key is kept as it is. There is no bound.
- **R2.** Its key is not named and the dead letters of its port are not seen: the message goes from the state whole. It comes back
  as a new message with any number of sends from 2 to `N`; number 1 is a new send (`env_send`).
- **R3.** Its key is not named and the dead letters are seen: what stays is its **kind**: the state of the protocol, the message's
  name, the fields that are neither opaque nor ordered, `nk`, whether a last message is kept for a copy, and the replies of its
  `dedup` record. Of the messages of one kind at most three stay; the third says "three or more".
- **R4.** It comes back with a key that is new, or is in the state, is not watched by a `for each`, and has no conversation on the
  port. Its opaque and ordered fields take any value. From the third of a kind on it comes back with the third staying, and
  without.
- **R5.** A violation, or a goal, that was reached through a return is given only when a run of `E` gives it (Lemma R).

Why R2 has the numbers from 2 on: a message that is refused once more and dies unseen leaves its key free for another message with
*another body*, which the component can tell. With number 1 alone the broker would still keep the old one.

**Lemma S (`A` misses nothing).** Let `E` reach `s`. Then `A` reaches a `t` that is `s` but for waiting messages forgotten under
R2 or R3 and for names; and the monitors and goals of `t` are those of `s`, and its budgets are those of `s` or more. *Proof.* By
induction on the run, by the cases of a step of `E`.
- *A step that touches no forgotten message.* The guards of `E` read the waiting messages at three places: a new message of a key
  that the broker keeps; the bound of the conversations; the places of `max` (A1). The last two count the others alone, and the
  first only takes steps away from `E`. So `A` has the step, with the same event. A value that `E` finds only in a forgotten
  message is new to `A`. `E` then asks no `for each` choice for it, and does not watch it (a watched key is in the monitor, so
  named: R1); `A` asks, and has the branch "not watched".
- *A redelivery, or a copy by `dup`, of a forgotten message.* If its key is in `t`, R4 offers it: it is not watched, and has no
  other conversation on the port. Else the new key is offered, and names do not count (symmetry of opaque values). The fields: R4
  offers any, or the kind has them. The count: the kind has it (R3), or every number is offered (R2). `E` spends a `dup` for a
  copy, and `A` under R2 may spend none: hence "or more". Several alike: from the third on both answers to "is there another" are
  offered.
- *A give-up of a forgotten message.* R3: as before, with the same event. R2: no monitor and no goal moves, since the key is not
  watched and nobody says the event without a key; `t` has not the message, so `t` stays.
- *A redelivery that the `dedup` record answers.* R3: the record comes back with the message. R2: no handler runs and there is no
  event; after the replies the message waits again, is given up, or is acknowledged, and `t` has each.
- *A message becomes one that is forgotten.* `t` forgets it too, by the rules, which read nothing but `t`. ∎

So `proved` holds, and `unreachable_goal` holds.

**Lemma X (without `dead_letter`, `A` adds nothing).** Give each value that is new in a run of `A` a name that `E` never had. The
return of a message is in `E` then a new message, and the ones that `E` still keeps are never sent again: nobody obliges the
broker, and an unbounded wait is no violation. ∎ With `dead_letter`, `A` can add runs: "three or more" may be three, a return may
take the key of something that came later or fields that were not its own, and under R2 a message may come with a number that no
send gave it. So:

**Lemma R (what is reported is real).** For a trace with a return, the checker looks for the message that comes back among those
sent before on that port with the same name, latest first (under R2 also a new message); it makes the two names one in the whole
trace and runs it with `viz run`, which is `E`. The violation is reported only when `E` gives the same one, and the steps reported
are those of `E`. When no choice gives a run, the search goes on past it, at most 20 times. At its end, if there was such a
violation, or a goal that only such a state reached, **the search runs again and forgets nothing**, with the states that are left.
That second search is `E` with Lemmas C and T alone, so what it finds is a run, and when it ends it has seen every run. When the
states run out, the result is the plain state limit. With time a goal has no trace to try, so a goal that no state without a
return reached asks for the second search too. ∎ The number of states told after a second search is that of both. As the limit it
gives the same result, and one less does not. With `--workers` a violation that a worker meets on such a program is looked at
again by the main thread, which goes on past it as the serial search does.

**Lemma F (the search ends).** Named waiting messages are at most the opaque values that the variables, the monitors, the other
conversations and the queues hold. Kinds are finitely many, each at most three times. Counts are at most `N`. So `A` has finitely
many states whenever the other conversations are bounded (Lemma C), the kept fields have finitely many values, and the program
without the broker has finitely many. ∎ Not when a field is an instant or a value of a timeline (J2), nor when a message may cross
the last answers (J3).

**Lemma Q (the quiet state).** `A` drops a due message whole when nobody sees its end (R2), so `A` can be quiet where `E` still
has the give-up to come. Let `s` be the state of `E` at the end of a run, and `t` that of `A`. Let `s'` be `s` after the give-up
of every message that `A` dropped and whose end is still to come. Then `s'` is reached by steps of `E`; no property, goal, variable or budget differs between
`s` and `s'`; and `s'` is quiet if and only if `t` is. *Proof.* The give-up of a due message, and of one that waits after its last delivery, asks for no place
and no `dup`, and nothing of that message is on its way or matters. It reads no other conversation, no other port and no clock. So the give-up of one leaves the others possible, and
they can all happen at the instant of the last step. Its event is one that no monitor and no goal reads (R2). What `s'` has less
than `s` is those messages alone. ∎ So `viz check` adds these steps to the counterexample of an obligation, and the user's own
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
1. *It is allowed there.* A take needs `x` in its queue, and perhaps a `reorder`; a loss needs a `loss`. The budgets are for the
   whole port, and the total is the same.
2. *The steps passed over do not touch `c`.* There is no other delivery without a `dup` while `x` is there, and no new message of
   its key while the broker has this one. When the entry is gone already (`x` stale) a new message of the key may be passed over,
   which asks nothing of the queue of `x`. (It may also have come before `x` was sent, while the component was still in `c`: it is then on its way in `c`, and
   uses the place that the component leaves.) The peer sends nothing else there: that is the hypothesis.
3. *The step moved* has no event (rule 6), changes `c` and one budget alone, takes no time, and disables nothing after it: it frees room.

One event can depend on `x` staying: `queue_full`, when a later answer of `c` finds the queue full. It ends the run, so it is of
one conversation: the `+ 1`. With `Deliver` the `Ack` and the `Nack` end the component's part and are not counted against the
queue, so there is none. In the run so made a conversation that does not wait has a place of `max` (rule 3), or is charged, or is
that one. ∎ Lemma S then maps the run to one of `A`, which has the same conversations that do not wait.

Where the answers cross there is no bound, and the search may not end (J3). `viz run` has no bound. A port without a broker keeps
its `max + 1`, where the runtime itself puts off an opening.

**Lemma T (some answers first).** On a port with the protocol of `Deliver`, in order, with no `dup` left and no time: when the
component is out of `c`, nothing is on its way to it and one answer `x` is on its way, the search takes "the broker takes `x`"
alone; with a `loss` left and `x` not stale, that and "`x` is lost", those two alone. *Proof.* By steps 1 to 3 of Lemma C whatever
happens to `x` may happen now, and these are all that can. A run in which `x` stays for ever is a prefix of one in which it is
taken. Each such step leaves one answer less on its way, so no cycle has them alone. ∎ Without the loss it would be unsound. When
several conversations are so, the search offers this for each of them: a choice by their order would tell apart two states that
layer B holds for one.

A counterexample of a program with a broker port can therefore be longer than the shortest one: it may have these steps earlier
than a shortest one has them, and one that a second search finds is the first of that search.

## 5. The results that change

The owner approved a table of results on 2026-12-25. Four corrections after it turn more results: they are in the part "After the approval", and wait for the
owner. Compared with 0.2 before the ledger, which has the rules of 0.1. Programs without a broker port do not change, by a byte, but for correction 4.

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
| the same result | 30 (29) | 267 |
| proved, and a violation now | 7 | 22 |
| proved, and `inconclusive` now | 0 | 17 (14) |
| a violation, and proved now (a `queue_full`, or a property) | 1 | 8 (11) |
| a violation, and another one now | 3 | 31 |
| a violation, and `inconclusive` now | 1 | 34 (29) |
| `inconclusive`, and a result now | 4 (5) | 39 (44) |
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

With `dead_letter 2` a component per key that never answers is a deadlock as before. Of the 46 programs none turns. Of the 457, 27 turn (26 in the
native mode): 16 of them, in either mode, are a deadlock now, by (3), and more run out of their 4,000 states, since the search has more to look at.

## 6. What the proof assumes of the adapter

`viz check` lists these with `proved`, in `assumes`: they are for whoever writes the adapter between the broker and the component.
- **A1, `broker_places`.** The adapter takes from the broker no more messages than the port has places for. Else a message could
  be refused for want of a place, and the broker would count a delivery that the component never saw.
- **A5, `one_state_per_key`.** Every delivery of a message meets the state that the deliveries before it left: with several
  instances of the component, they share the state of a key, or a key always goes to the same one.
- **A6, `dead_letter_reported`** (with `dead_letter`). The adapter reports each message that the broker gave up. The event
  `p~DeadLetter` is that report, so it can come later than the last `Nack`, and the runtime learns of it in no other way.

That the broker keeps to its declaration is the assumption of docs/spec.md's table.

## 7. Open items

- **J1, the time of a second search.** It keeps every waiting message, so its states grow, and the limit of states does not bound
  its time by itself. Solutions: (a) a limit of the waiting messages that raises itself, with the result `inconclusive` past it;
  (b) a faster canonical form for many alike. Recommended: (b), then (a).
- **J2, a message with an instant or a value of a timeline** (a field of type `time` or of a `timeline`), or with a key that is
  not opaque, is kept whole. A delivery outside its window is rejected and gets no answer, so on a port with `redeliver` such a
  message waits without end, and new ones join it: the search spends its states, also for a worker that always sends `Ack`, which
  0.1 proved. Solutions: (a) forget whole a waiting message whose instant is past for good, when its dead letter is not seen: no
  later delivery can be accepted; (b) keep the difference to the clock as part of the kind. Recommended: (a). It is a new rule of
  what the search forgets, so it needs its own proof.
- **J3, answers that a message of the broker may cross** (Lemma C's hypothesis). There is no bound of the conversations, and the
  search may not end. 0.1 cut such runs without a word. Solutions: (a) treat a conversation whose component's part is over, with
  an answer on its way, as a kind, as R3 does the waiting ones; (b) stop at the bound and say so, with a code of its own.
  Recommended: (a). The native mode pays more for it than the reference: each state has more conversations (6 after 2,600 states of
  `generateReplies(410016)`, 8 after 9,600, 11 after 36,000), and it looks for the least of their orders in each. That program takes 0.6 s in the reference and
  11 s in the native mode for 8,000 states. With (a) the number of conversations has a bound, and so has that cost.
- **J4, layer C of item 3** (docs/design/item3-proof.md, section 7) was proved for the rules of F9 and is not built. Its proof has
  to be made again on the ledger before it is.
- **J5, a forgotten key that another waiting message has in its body. A wrong result.** A message A waits, and nothing names its key; a message B
  waits too, is kept (R1), and has A's key as a value of its body. The search forgets A, and the value is still in the state, so it is offered as the key of a new
  message, which the broker of `E` does not send while it has A. Lemma X does not hold there: its proof takes the value for a new one. The trace has no return
  in it, so Lemma R does not look at it either. Seen: a goal that only such a step reaches is `proved` (on 0.1 it was `unreachable_goal`), and a property that only
  such a step breaks ends in an internal error, "viz run does not reproduce the counterexample". A property that is `proved` is not affected: Lemma S holds. The
  program needs a body field of an opaque type; with the type of the key it shows the wrong goal, and with another type the internal error, since the search
  offers one list of names to all the opaque types. The memo of a pure external may hold such a value too. Solutions: (a) keep the key alone of a forgotten message
  while the state has its name: a list with a bound, since the names in a state have one. A new message may take the key only as a return, which Lemma R looks at,
  and without `dead_letter` not at all; (b) treat every new message with such a key as a return: no new part of the state, but more second searches, which may
  be `inconclusive`; (c) keep A whole: exact, but the bodies may name each other in a chain, and Lemma F fails. Recommended: (a). Lemmas S, X, R and F have to be
  proved again for it.
- **F9'-5, a redelivery over HTTP that has the id of a request on record.** The adapters tell a client's retry by its
  `Idempotency-Key` (in durable mode, by its `Message-Id` too), and answer it from what they answered first. A redelivery has both
  ids of the message, so it is answered from the record after a `Nack` that the broker took: the handler does not run, no reply is
  sent, and the job is never worked on again while the record is there. Seen on a worker that answers `Nack`, the same `Job` sent
  twice, 400 ms apart: `serveHttp` with `Idempotency-Key`, and `serveDurable` with any of the two headers, with and without
  `dedup`, answer "received" twice and send one `Nack`; `serveHttp` with `Message-Id` alone sends two. The gap is older than F9'.
  No step differs from the model's; what is lost is progress. Section 9 has the rule that closes it. Until then a broker behind
  these adapters has to give each delivery an id of its own, which on a port with `dedup` runs the handler again.
- **F9'-12, two mutations of `test/honest-peers.ts` that no walk shows now.** Both are of the runtime's side of a peer
  (durable-l0.md, L0-F8), and the test runs them as `open`: it fails when a walk shows one again. *W1* (a bounded side forgets a
  redelivery too early) was shown on a port with `loss`, where the runtime no longer ends the redeliveries at the `Ack`: the
  runtime's rules of a settlement (section 9) bring it back. *W3* (the runs start again before they take the last message) was
  shown by a client that sends another message before the answer to its first one, which section 1.2 refuses; a closed
  conversation of a contract without a broker, and one that a timeout ends, were tried and do not show it. Solutions: (a) a check
  of `peerRestart` alone, on states made by hand; (b) prove that the two orders give the same on every contract that is left, and
  take the simpler one. Recommended: (a), with the runtime's part.

**Closed by the ledger:** a contract that takes a second message before the answer (F9'-8, section 1.2); the `N`-th delivery with
no reply (F9'-1, rule 7); an old copy of an `Ack` taken for the next message's (F9'-2, rule 8); the bound of the kept
conversations (F9'-3, section 3); a redelivery that crosses an `Ack` (F9'-4, rule 2); a component blamed for an answer after the
give-up (F9'-9, rule 7); another body after a `Nack` (F9'-10, rule 1); another message after a refused one (F9'-11, rule 3); a
dead letter that only the broker sees (F9'-6, A6).

## 8. Gates and mutations

- `test/f9-prime.ts`: a run for each rule of section 1, step by step; the table of section 5; and 17 mutations of the rules in
  `src/run/step.ts`, each of which fails a run that it names.
- `test/broker-model.ts` is a second model of the broker, written apart: it gives each message a number, and an answer has the
  number of its message. `test/broker-ledger.ts` compares the sequences of events of both on random programs of six contracts, and the
  states that each calls a deadlock: the model has its own statement of what is still to come.
- `test/broker-ledger.ts` also has: a program for each case of sections 3 and 4 (`test/broker-ledger-programs.ts`), in both modes,
  with each counterexample replayed by `viz run` as the user has it; the number of states told; the output with workers; random
  programs against the search that forgets nothing, takes nothing first and has no bound; how many dead letters can follow a bell,
  with the bound of Lemma C and with none; and 45 mutations of the rules R1 to R5 and of Lemmas C, N, Q, R and T.
- `test/brokers.ts` has the types, the properties and the counterexamples of a broker port, against the reference search.
  `test/brokers-native.ts` and `test/brokers-orbit.ts` have the native mode.

Random programs do not tell the bound of Lemma C from one less by themselves; the programs with a bell do. One mutation has no
effect that a program can show, and is not in the list: that the dead letter of a due message costs a `dup` when something stale
is on its way (that message may always come first).

## 9. The runtime

**Status: designed, not written (second version).** The results marked "shown" are from programs run on a trial copy of the
tree, or from the checker. No code of it is on the branch. The points of 9.11 are the owner's; where the text below follows one of
them, it says so, and the code of that part waits for the answer.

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
| `kept`: the id and the enqueue of `rd`, and one bit, that an answer to the last delivery has settled | a new field of the instance, `broker` | one for each `rd` |
| what an answer on its way answers | with the answer | the queues of the contract |
| `done`: ids that ended by an `Ack` that settled as taken | `broker` | 256 for each port of an instance, the oldest goes |
| `dead`: ids that ended in another way, each with how (`dead`, `presumed`, `replaced`) and its last count | `broker` | 256 of its own, so no number of `Ack`s pushes out a dead letter |
| the peer's side | `peer`, as today | as today |

The first version kept a list of the answers since the last delivery. It had no bound for a contract with `W ! Nack -> W`; the one bit is
enough.

**Every way in which a message stays.** It has no bound of its own in the model (section 3), so each way needs its end:

| Why it is still there | What ends it |
|---|---|
| the broker has it: after a `Nack`, or before any answer | its next delivery, its report, or the next message of its key |
| the `Ack` has not settled | the settlement. The transport tries until the peer takes it or `attempts` is over |
| the `Ack` settled as `lost` though the broker took it (the answer to the last try was lost) | the next message of its key; else the operator |
| a contract timeout took the `Ack` off before it settled | the later settlement of that `Ack`: its name stays with `kept` |
| the broker removed it: age, space, a purge | a report with that reason (9.5), the next message of its key, or the operator |
| the report never came | the next message of its key; else the operator |

The operator's way is the report itself, with the reason `purged`. In durable mode the status lists the kept messages with their age and
count, the oldest first.

**The cost.** Today each step copies all conversations: with 50 kept messages a job took 5.4 ms, with 200 it took 16.0 and with 600 it took 41.1
(shown). So a conversation *at rest* (the component's part is over, nothing on its way, only `rd` and `nk` left) is stored apart,
by key, and is put back into the state when an input for its key comes. In durable mode it is a record of its own, which a step
of another key neither reads nor writes. *Lemma to prove and test:* a step on key `k` has the same result with and without the resting conversations
of other keys. The reasons: they hold no place (A1), have no timer, and no handler can read them. The gate runs each corpus
program both ways, and measures that the cost with 600 kept is that with none, within the noise.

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
| no `Ack`, or only ones settled as `lost`; `nk = N` | it was given up. The event `p~DeadLetter` is made now, *before* the new message, marked `inferred`; a report that comes later is `told`. Then L1 (9.11, point 2) |
| no `Ack`, or only ones settled as `lost`; `nk < N`, or no `dead_letter` | the broker removed it, or holds two messages of one key. No event; a breach that names the key, the old id, `nk`, `N` and what was not settled. It ended as `replaced`, then L1 |

  The third row does not ask whether the component still works on the old message. If it does, the contract rejects the new one, as in the
  model (rule 7), and that one waits as the new `rd`: it comes again, or is given up without having been received.
- **L4, a message that is over.** *In `done`:* the broker took its `Ack`. With a `dup` budget it is delivered with the stale mark, as the
  model does. Without one, no step is made: the answer is 200 `ignored`, reason `acknowledged`, on which the adapter
  acknowledges that delivery at the broker; and if its count is greater than the last, a breach. (The first version ran the job again,
  three times in the reader's program, with no breach.) *In `dead`:* see 9.6, a message sent again.
- **L5, a settlement** of an answer to delivery `a` of message `w`. If `w` is not `rd`, or the answer is stale, it changes nothing here.
  - `Ack`, `taken`: the message is over (the model's `gone`), in `done`.
  - `Ack`, `unknown`: the message is over as `presumed`. Mostly the broker took an earlier try of the same `Ack`. A report that still
    comes is believed.
  - `Nack`, `taken` or `unknown`, **with `a = N`**: only the dead letter is left; `nk = N + 1`, and what is on its way is stale.
  - `Nack` with `a < N`: nothing. The comparison is with the delivery that the answer names and not with `nk`: a second delivery
    may have come before the first `Nack` settled.
  - `lost`: nothing. The broker may send it again. On a port with neither `loss` nor `dup` a refused `Ack` is a breach: the model's broker takes
    every `Ack` that arrives.
  - The earlier messages of an ordered queue are taken with it, in order. With a `loss` budget nothing tells whether an earlier
    one was taken, so those change nothing.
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
| repeated, or after an event that was inferred (`dead`) | 200 `ignored`, reason `told` | nothing |
| of a message that ended as `presumed` | 200 `dead_letter` | the event. If another message of the key came since, a breach too: the report was late |
| of a message that ended as `replaced` | the same | the event, and no second breach |
| false: the broker took the `Ack` (`done`) | 200 `ignored`, reason `acknowledged` | no event, and a breach |
| with the reason `expired`, `purged` or `rejected` | 200 `ended` | no event; the message is over. On which ports, and whether it is a breach: 9.11, point 3 |
| on a port without `dead_letter` and with the reason `limit`; of an unknown message name; without an id; with other fields than the message of that id | 400 | nothing |

**A report that violates a property** is stored all the same. The first version answered 500 and stored nothing: the broker's queue then
repeats the report for ever, and a key whose next message rests on it is blocked. So the event is made, the message is over, and the
answer is 200 `dead_letter` with `violated: [names]`; `onViolation` is told once, in the same commit. *What is stored:* the state after the event, but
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
- *Without it*, an id in `dead` that comes again **is a new message**, with one exception: a count equal to the last one, where that is above 1, is
  a retry of the same request, and gets the first answer. An id in `done` is a late copy (L4).

Alternatives: (a) ask for `enqueued` always: not every broker has it; (b) take it for a copy: a message is lost in silence; (c) this. What (c)
gives up: with `N = 1`, or for a network copy of an earlier delivery, the job runs once more, and its conversation may stay until the next
message of its key. Doing a job twice is what the broker's contract already allows, and losing one is not. So (c).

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
- it is new by 9.6.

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
  - the response index has the id, from a commit before the conversion: 200 `ignored`, `told`;
  - the index has no trace of it (it is past the horizon, or there is none, as in process): it cannot be known. No event; 200 `ignored`, reason
    `before_upgrade`, and a breach with the report's fields, so that a dead letter which was not told is seen by the host.

  The mark goes at the host's word that the reports from before are through. A new instance has none.
- **The sides** change (9.4), so `SIDES` becomes 2, and `peerWiden` widens a stored one, as it did at the last change.
- **A durable file** needs no new format: the fields are in the instance's data. A run writes them at the first commit of the instance. The records of
  the resting conversations and the kind of commit `dead_letter` are new: a test has to show that a version before them refuses such a store at the
  start, and does not fail in the middle of a restart.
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
| `durable-l0.ts`: `broker-crossing`, `broker-crossing-on` | L4, and the stale answer that moves the broker or not | green | green |
| `durable-l0.ts`: `broker-dead-letter`, and its 4 mutations | L5, L6, the place at the start. Its script has to change: it sends the next `Job` with no dead letter before it | green; mutations not run | the same |
| `durable-l0.ts --mutations window` and `--mutations late`: exit 1, since the code without a mutation fails on `inline/broker-dead-letter` | L5, L6 (step 2) | not run | not run |
| `peer-worlds.ts`: the four kinds of broker | the end of the component's part in `peerPoints` | green, 2,137 contracts | green |
| `peer-worlds.ts --mutations`: 3 not shown | the same; if not, a contract for each | not run | not run |
| `conformance.ts --http`: 6; `conformance/adapter.ts`: 1 | L6 and its call in the harness; the test's queue is named `jobs` | green | green |
| `conformance/examples.ts`: 1 | L1, L5 | green | not run |
| `honest-peers.ts`: no keyed `dead_letter` program | the test's broker, which reports (written) | red | green: 20 programs, 331 dead letters, 82 in a run of the component |
| `honest-peers.ts`: `settledBySend` 180 of 207 | below | 179 | 179 |
| `honest-peers.ts`: W1 and W3 `open` | W1: L5 on a port with `loss`; W3: a check of `peerRestart` alone | not run | not run |

Both trials had the comparison of `durable-l0.ts` without the waiting conversations, and with settlements at once.

**`settledBySend`.** 27 of the 207 were of programs with `dead_letter`, 24 of them of one written contract. There the arrival of a new message of the
key showed that the broker had taken the `Nack` before it. With the ledger it shows no such thing: a dead letter frees the key with no answer taken.
So these settlements are gone by the rule, and no program brings them back. The other programs with a broker have contracts that the generator changed (no second message
before the answer): some lost one and others won one, and the sum is the same. 180 is the number to record for the branch. The trials' 179 is a fault of
the trials (seed 549): the `Ack` that L3 shows as taken was made stale, and not taken off.


### 9.11 For the owner

Each point changes one of the duties that the owner approved, adds one, or changes a result that a user sees.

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

- **R1, more than 256 ended messages** of one kind before a repeated report or a late copy: a second event, or a second run of the job.
  Solutions: (a) a horizon that the host sets; (b) `dedup`, whose ids are kept. Recommended: (a), with 256 as it stands.
- **R2, a report that never comes,** of a key with no later message. Solutions: (a) the durable status lists the messages with `nk > N`, with their
  age; (b) a time after which it is a breach. Recommended: (a); a time would be a new rule.
- **R3, a waiting message (L3) whose predecessor's `Ack` never settles,** since the peer is down and `attempts` has no bound. Solutions: (a) the status
  shows it, and the operator settles the `Ack`; (b) a bound on the wait, after which the old one ends as `presumed`. Recommended: (a); (b) can
  put an event after the next message.
- **R4, the instances of a `per` component** are not removed when their work is over, with a broker or without. Solutions: (a) a call that
  removes an instance which is at its start with nothing kept; (b) the store's retention. Recommended: (a), as an item of its own.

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
