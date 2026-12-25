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
   It is the action `redeliver`, with the event `p~DeadLetter(fields)` and the message's fields. The key is then free. The
   component is not told: if it is in the conversation it stays there (`gu`), and its later answers are stale.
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
  same `b`, while `for each k: jobs[k]?Job(b) precedes each jobs[k]~DeadLetter(b)` is proved. Say it by the key.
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

A state with a due message is not quiet (`checkState`): its end is to come, as a message in flight is to arrive.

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
of every due message that `A` dropped. Then `s'` is reached by steps of `E`; no property, goal, variable or budget differs between
`s` and `s'`; and `s'` is quiet if and only if `t` is. *Proof.* The give-up of a due message asks for nothing on its way, no place
and no `dup`, and reads no other conversation, no other port and no clock. So the give-up of one leaves the others possible, and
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
   which asks nothing of the queue of `x`. The peer sends nothing else there: that is the hypothesis.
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

Approved by the owner on 2026-12-25. Compared with 0.2 before the ledger, which has the rules of 0.1. Programs without a broker port do not change, by a byte.

**A type error now.** `dead_letter` without `redeliver` (`type.dead_letter_needs_redeliver`). A contract that takes a second
message before the answer to the first (`type.broker_second_message`, section 1.2).

**Each way in which a result turns,** with a program for each in `test/f9-prime.ts`, in both modes:

| Program | Before | Now | Why |
|---|---|---|---|
| always `Ack`, with as many `loss` as deliveries; `never p~DeadLetter` | proved | violation, 5 steps | every `Ack` is lost |
| one `Nack` ever, on a `dedup` port | proved | violation, 7 steps | the redelivery is answered with the `Nack` on record |
| a contract that ends with the `Nack` (`Working ! Nack -> Done`) | proved | violation, 7 steps | the broker sends the message again |
| an `Ack` in a later step | proved | violation, 3 steps | the broker's time ends first |
| no answer | proved | violation, 5 steps | the same |
| `Ack` and then `Nack`, no fault; also a property about the fields, or after the `Ack` | violation | proved | the broker takes the `Ack` first |
| the same, with a `loss` | violation, 2 steps | violation, 3 steps | the `Ack` has to be lost |
| two `Nack`s of one delivery | violation, 2 steps | violation, 8 steps | they are the answer to one delivery |
| the same where the contract rejects the copy | violation, 2 steps | violation, 7 steps | the same |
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
| the same result | 30 (29) | 287 (284) |
| proved, and a violation of the property now | 7 | 9 |
| proved, and `inconclusive` now | 0 | 15 (11) |
| a violation, and proved now (a `queue_full`, or a property) | 1 | 12 (16) |
| a violation, and another one now | 3 | 26 |
| a violation, and `inconclusive` now | 1 | 30 (26) |
| `inconclusive`, and a result now | 4 (5) | 40 (47) |
| `unreachable_goal`, and proved now | 0 | 1 |

A program is `inconclusive` more often on random programs because many of them leave jobs unanswered, or have a contract where the answers cross.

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
  Recommended: (a).
- **J4, layer C of item 3** (docs/design/item3-proof.md, section 7) was proved for the rules of F9 and is not built. Its proof has
  to be made again on the ledger before it is.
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
  number of its message. `test/broker-ledger.ts` compares the sequences of events of both on random programs of six contracts.
- `test/broker-ledger.ts` also has: a program for each case of sections 3 and 4 (`test/broker-ledger-programs.ts`), in both modes,
  with each counterexample replayed by `viz run` as the user has it; the number of states told; the output with workers; random
  programs against the search that forgets nothing, takes nothing first and has no bound; how many dead letters can follow a bell,
  with the bound of Lemma C and with none; and 41 mutations of the rules R1 to R5 and of Lemmas C, N, Q, R and T.
- `test/brokers.ts` has the types, the properties and the counterexamples of a broker port, against the reference search.
  `test/brokers-native.ts` and `test/brokers-orbit.ts` have the native mode.

Random programs do not tell the bound of Lemma C from one less by themselves; the programs with a bell do. One mutation has no
effect that a program can show, and is not in the list: that the dead letter of a due message costs a `dup` when something stale
is on its way (that message may always come first).

## 9. The runtime

**Not written.** The runtime moves its state by the same step function, so each step that it takes is one of the model. It has no
action for what the broker does by itself, and must have: the report of a dead letter (A6), after which the conversation is let
go; the breach when a message comes for which there is no place (A1); the end of a conversation when its `Ack` is settled as
taken; and the redelivery that is told by the id of its message, also over HTTP. Until then an instance can keep a conversation,
with its `dedup` record, for each key that it has seen on a port with `redeliver`, and its monitors and its trace do not have the
event `p~DeadLetter`. Its design is the next part of this work.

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
