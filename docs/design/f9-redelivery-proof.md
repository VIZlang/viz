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

**Status: designed, not written.** A trial of rules L1 to L6 and of the peer's side, in a copy of the tree, is the source of the
results in 9.9; no code of it is on the branch. Two points of 9.10 are the owner's, and nothing here assumes their answer.

### 9.1 What is missing

The runtime moves its state by the model's step function, but it runs three of the model's actions only: `deliver`, `timer` and
`timeout`. What the broker does is an action of its own in the model (`env_send`, `redeliver`, `env_receive`), and the runtime
has to run the broker's part of it when it *learns* of it. It learns from three things: a message that comes, a settlement, and
the report of a dead letter. Today it does so for none of them, so an instance never has `rd` or `nk`.

### 9.2 What is kept for a message

On a port with `redeliver`, for each conversation:

| What | Where | Bound | Dropped |
|---|---|---|---|
| `rd`, `nk`, the stale marks `g` and `gu` | the state, as the model's | one message for each key that the broker holds and has sent here; no bound of its own, as in the model | L3, L5, L6 |
| `kept`: the wire id of `rd`; whether an `Ack` was sent for it, after any delivery; the `Ack`s and `Nack`s sent since its last delivery (`answered`) | a new field of the instance, `broker` | one for each `rd` | with `rd` |
| `ended`: the wire ids of messages that are over, each with how (`ack`, `dead`, `replaced`) | the same field | 256 for each port of an instance; the oldest goes | by age |
| the peer's side | `peer`, as today | as today | when nothing of the conversation is left |

With the `Ack` settled as taken and nothing on its way, the conversation, its side and its `dedup` record go. So 300 jobs, a key
each, all with `Ack`, leave no conversation; 300 with `Nack` leave 300, since the broker still has each of them. The number follows
the broker's own backlog, which section 3 gives no bound. An instance of a `per` component stays, as today, for whoever runs it to
remove (open item R4).

### 9.3 The rules

A message comes with the id `w`, or none. "The same message" as `rd`: the same id, or, where one of the two has none, the same name
and fields.

- **L1, a new message** (no `rd`, and `w` is not in `ended`): the runtime sets `rd` to it, with `nk = 1`, and delivers it. This holds
  also where the step rejects it: the broker has sent it, and will send it again. A step that is not made (deferred, a
  violation, an error) sets nothing.
- **L2, a redelivery** (the same message as `rd`): `nk` goes up by one, to `N` at most, and the message is delivered as a copy (`d`).
  It settles nothing of what is on its way: L0-F10 holds as it is.
- **L3, another message while there is an `rd`.** The broker holds the old one no more. *An `Ack` was sent for it, after any of its deliveries:* the broker took
  that `Ack`, whatever its settlement says. The old message is over (the model's `gone`), and L1 follows. *No `Ack` was sent:* the
  broker broke its declaration, or, with `dead_letter`, gave the message up with no report. The runtime reports a breach (9.5), the
  old message is over as `replaced`, with no event, and L1 follows.
- **L4, a late copy** (`w` is in `ended`): the message is delivered with the stale mark, as the model delivers a copy that comes
  after the end. `rd` does not change. Its answers have no effect on the next message.
- **L5, a settlement as taken** of an answer without a stale mark, or of one that a `dedup` record sent again: the broker's part of
  `env_receive`. An `Ack` ends the message (`gone`, and `ended` has it as `ack`). A `Nack` at `nk = N` leaves only the dead letter:
  `nk = N + 1`, and what is on its way is stale. Any other `Nack` changes nothing here. The earlier messages of an ordered queue are taken
  first, in order. With a `loss` budget nothing tells whether an earlier one was taken, so it changes nothing: the message stays kept.
- **A settlement as lost** changes nothing: the broker may send the message again.
- **L6, the report of a dead letter** (9.4): the model's `redeliver` past `N`, which makes the event and ends the message.
- **A contract timeout** of the component leaves `rd` and `nk`, as in the model.

These replace RT1 to RT8 and RT10 to RT12 of the first version of this section. What RT3 and RT12 bounded has no bound now, and
RT11 (the dead letter at the last `Nack`) is L6.

**The peer's side** (durable-l0.md, section 3) needs three changes, each with a difference that shows it:
- *The end of the component's part.* On a broker's port a conversation that is back at its initial state is closed. `peerPoints`
  has to count it as closed too, or the start of the next side has no place for the broker.
- *A stale answer* moves the broker or not: its settlement leaves both places.
- *The end by L5's last `Nack` or by L6* adds the place "at the start, everything passed" to `cfg` and to `fol`. The place where the
  component's mirror stands is kept, since the component is told nothing.

`PeerSide.rd.end` is read by no rule and goes.

**Why this is right.** Theorem L0 is extended by `rd`, `nk`, `g` and `gu`. The state after each input is that of a run of the model
which has made these actions before it:

| Input | Actions of the model |
|---|---|
| L1 | `env_send`, `deliver` |
| L2 | `redeliver`, `deliver`; each send between two that came: `redeliver`, `lose` |
| L3 with an `Ack` | `env_receive` of it, then L1's |
| L4 | `deliver` of a copy that `dup` made before the end |
| L5 | `env_receive` |
| L6 | `env_receive` of the last `Nack` if it is on its way, or `lose` of it; then `redeliver` past `N` |

Two relations are not equalities, and the test has to say so. (a) The model sets `rd` and `nk` at the send and the runtime at the
arrival, so the model's `nk` is the greater one while a send is on its way or was lost. Nothing but a breach reads the difference:
L6 takes a report at any `nk`. (b) An answer that the model's broker took and the transport has not settled is still on its way
in the runtime (the set `G` of durable-l0.md). The states are compared after the settlements of `G` are applied to the runtime's.
L3 without an `Ack`, and each breach of 9.5, is outside the hypotheses, and the theorem says nothing from there on.

### 9.4 The report

The adapter reports that the broker gave a message up, with all that a delivery has. A consumer of the dead-letter queue has it: it
hands on what it gets, as the consumer of the queue does.

- In process: `runtime.deadLetter(entity, port, msg, values, { id, key, sender })`.
- `serveHttp` and `serveDurable`: `POST /v0/{entity}/{port}/{Msg}/~DeadLetter`, with the headers and the body of the delivery
  (`~` cannot be in the name of a message). It passes the same checks as a delivery, `authenticate` included.

It is an input of the instance like any other: one at a time with the others, with its own reading of the clock. No handler runs and
nothing is sent. The event `p~DeadLetter(fields)` goes to the monitors, to the trace and to the answer. What it does:

| The report | Answer | What happens |
|---|---|---|
| in time: `rd` is this message, and its last answer is settled, or its time ended | 200 `dead_letter`, with the event | L6 |
| while an answer is on its way | the same | L6. The answer stays on its way, stale; the transport goes on with it, and its settlement changes nothing |
| the component is still in the conversation | the same | L6. The component stays there, and its next answer is stale |
| early: fewer than `N` deliveries came | the same | L6: the broker did give up. A breach, if the port has no `loss` budget and the count is sure (9.6) |
| of a message that never came | the same, with the report's fields | the event alone. A breach, on the same condition |
| repeated (`ended` has it as `dead`) | 200 `ignored`, reason `told` | nothing |
| false: the message has its `Ack` (`ended`: `ack`) | 200 `ignored`, reason `acknowledged` | no event, and a breach: a broker that took the `Ack` does not give the message up |
| late: another message of the key came first (`ended`: `replaced`) | 200 `ignored`, reason `replaced` | nothing; L3 has reported the breach |
| the event violates a property | 500 `violation` | nothing is stored, as for a delivery; `onViolation` is told. A repeated report gives the same answer |
| on a port without `dead_letter`, of an unknown message name, or with fields other than those of the message with that id | 400 | nothing |

Past the 256 ids of `ended`, a repeated report of an old message is taken for one that never came, and gives a second event (open item
R1).

**Between the `Nack` and the report a restart can come.** *Durable:* the settlement of the last `Nack` and the report are each a
commit of their own, and the state has `rd`, `nk` and `ended`. So a run that stops
- before the settlement's commit hands the `Nack` over again, and the broker's adapter answers it again;
- between the two takes the report as if nothing had happened;
- after the report's commit and before its answer gives `told` to the report sent again. The event is made once.

*In memory:* a restart loses the instance, as it does today, also the state that the deliveries before it made (A5). The report is
then of a message that never came: the event is made, with its fields, and the breach says what is missing.

### 9.5 The adapter, duty by duty

**What it calls.**

| When | Call | What the answer means |
|---|---|---|
| the broker hands it a message | `receive`, or `POST /v0/{entity}/{port}/{Msg}`, with the message's id, its key, and the broker's count of its deliveries (9.6) | 200, 409: the delivery came, and an answer follows by itself (200) or not (409). 503, 429 or no answer: it did not come; hand over the *same* delivery again, with the same count. 500: the step was refused |
| the component sends `Ack` or `Nack` | (it gets it: `output`, or a POST) | settle it as taken (answer 200) once *the broker* has taken it. An answer to a message that the broker holds no more is settled as taken too, or the next answers of the key wait behind it |
| the broker gave a message up | `deadLetter`, or the path above | 200: take it off the dead-letter queue. 5xx: report it again |

**What it owes, and what the runtime does when it does not.**

| Duty | What the adapter does | When it is broken | The runtime |
|---|---|---|---|
| A1 `broker_places` | asks the broker for no more messages than there are free places: `max`, less the deliveries answered 200 whose `Ack` or `Nack` it has not got. A dead letter frees no place: only the component's answer does. In process, `runtime.places(entity, port)` says the number, conversations opened by the component included | a message comes that needs a place, and there is none | is not taken: outcome `refused` (429), breach `broker_places` at that arrival. No event: the model has no `p~Refused` on such a port, and a property on it is proved. Neither `rd` nor `nk` moves |
| A5 `one_state_per_key` | sends every delivery of a key to the same instance, or shares its state (`serveDurable` with one store) | a delivery whose count shows that others went elsewhere | one runtime cannot see another. It sees a hole in the counts: breach at the first delivery whose count is not the next one, on a port without `loss`. Without the broker's count there is only the early report of 9.4 |
| A6 `dead_letter_reported` | reports each message given up, *before* it hands over another message of the same key | another message comes (L3) with no report | breach at that arrival. A report that never comes, of a key with no later message, cannot be seen: the conversation stays (open item R2) |

Beside the duties, three breaches are of the broker's declaration: L3 without an `Ack` on a port with no `dead_letter`; more than `N`
deliveries (the broker's limit is not `N`), at each delivery whose count is above it, which is still delivered with `nk = N`; and the
false report. A breach is told as every other: `onBreach`, once for an occurrence (PO11), by the identity [kind, port, key, id].
In durable mode it is in the same commit as the step, or in an observation where no step is made.

### 9.6 The count, and the record of an answer (F9'-5)

A broker's redelivery and a client's retry of its request have the same id. What tells them apart is the broker's own count of
the deliveries, which the common ones give with each message. So `receive` takes `delivery`, and both adapters take the header
`Delivery-Count`, a whole number from 1. It is an option, not a duty:
- *with it*, a delivery with a greater count than `nk` is a redelivery, and `nk` becomes the count, so sends that were lost are
  counted; one with a count that is not greater is the same delivery again. The checks of 9.5 are then exact, but for a step that was
  refused (500): the broker counted that delivery and nothing was stored, so the next one shows a hole. The breach names both causes.
- *without it*, in process, each `receive` is a delivery. Over HTTP, a request with an id on record may be either; if one was ever
  answered from the record while `rd` was kept, the count is not sure, and no breach is told from it.

**RT9 again: what is answered from the record.** On a port with `redeliver`, a request whose id is on record goes to the step, and not
to the record, if `rd` is this message and
- its count is greater than `nk`; or
- it has no count, and no answer to the last delivery is owed or on its way: `answered` is not empty and all of it is settled, or the
  delivery was rejected.

Else it is answered from the record, as today. `runtime.mayComeAgain(entity, port, id, count)` says which. So a job that got
`Nack` is worked on again. The one case left is a redelivery without a count that comes while the last answer is owed or not
settled. It gets the record's answer, and the broker sends it again after its own time.

| | `serveHttp` | `serveDurable` |
|---|---|---|
| stands as the broker's adapter | in one process. Its state goes with it, so a restart breaks A5 | yes, also over restarts; this is the one for a broker |
| before it answers a delivery | keeps in memory the answer by `Idempotency-Key`; a redelivery's answer replaces it. `Message-Id` alone is never answered from a record | commits the step, with the id and the answer in the response index, and checks the commit. A redelivery is a new commit with the same id; the index gives the last one, as it does now |
| before it answers a report | the event is in the instance's memory, and the id in `ended` | commits the event, `ended` and the breach, and checks the commit. The report's id is not put in the response index: it is the delivery's, and `ended` tells a repeated one |
| an answer to the broker | POSTed until the peer takes it, or `attempts` is over | the same, from the commit, also after a restart |
| past the horizon `R` | - | an id whose entry has gone: run if `rd` is this message; else 500 `runtime.recorded_not_run`, as today |

`takeCopies` counts no `dup` for a redelivery, as today.

**The messages that are taken off early (#148, and the change to `runtime.settle` that follows it).** L5 is in `settleIn`, before the
adapter is told that the message is off. So an `Ack` that the host settles by `runtime.settle`, also inside `output` before it is
handed over, ends the message in the ledger and is sent no more. The host has then said that the broker has it. L6 takes nothing off:
a stale answer is still sent. An `Ack` that the arrival of another message shows as taken (L3) is taken off as today, with its try
ended under the same condition on timeouts. A contract timeout takes the `Ack` off without a settlement (open item R3).

### 9.7 Upgrade

- **An instance** gets a number of its broker rules, `ledger: 1`, stored where a port has `redeliver` (`rules` is taken, by the zones).
  One without it is converted once, when it is read. Of the old `rd`: its id is the side's (`PeerSide.rd.id`). It is kept if the component
  has sent no `Ack` for it; one with the old mark of an `Ack` on its way (`d`) is kept as well, so the settlement ends it. `nk` becomes the
  least of `N` and the old `nk` plus one if an answer is owed, and 1 at least (Lemma U, which holds: section 1.2 refuses the
  contracts that it left out). An instance of 0.2 before this change, with no `rd`, starts empty: a redelivery is then taken as new.
  That gives a later dead letter and no false breach, since its count is held as not sure until the message ends.
- **The sides** change (9.3), so `SIDES` becomes 2, and `peerWiden` widens a stored one, as it did at the last change.
- **A durable file** needs no new format: the fields are in the instance's data. A run writes them at the first commit of the instance.
  Commit records written before are read for their answers only. The kind of commit `dead_letter` is new:
  a test has to show that a version before it refuses such a store at the start, and does not fail in the middle of a restart.
- **Back to an older version:** it would take `nk` for something else. Not proved, so it needs the broker's queues empty.

### 9.8 Gates and mutations

- `test/f9-runtime.ts`, from the paused work: a broker written by itself, with ids, counts, losses, late copies and late settlements,
  against the set of the model's states. New: a report at each point of 9.4's table, and the store read again after each move.
- `test/durable-l0.ts`: `rd`, `nk`, `g` and `gu` in the comparison, with the relations (a) and (b).
- `test/honest-peers.ts`: keyed programs with `dead_letter` again. Its broker reports, and its conversations no longer end at the
  last `Nack`. `test/peer-worlds.ts`: the peer's side after a report.
- `test/durable-runtime.ts`: a stop at each point between the `Nack` and the report's answer.
- HTTP, both adapters: a redelivery after a settled `Nack`, after a lost `Ack`, while the answer is owed, with and without the count;
  each row of 9.4.
- The 300 jobs of 9.2, with and without `loss`, `order none` and `dedup`; stores of the version before, in each state of a conversation.
- Mutations, each to fail one of these: L1 sets nothing for a rejected message; L2 does not count; L3 keeps the old `rd`, or tells no
  breach; L4 sets `rd`, or gives no mark; L5 ends at a stale `Ack`, at a lost one, at an earlier one with `loss`, or not at one from a `dedup`
  record; the last `Nack` makes the event; L6 makes it twice, or not while an answer is on its way, or drops the component's side; `ended`
  not stored; a refused message counted; each of the three changes of the side left out; the record answering after a settled `Nack`, and
  not answering a retry while the answer is owed; the conversion left out, or made twice.

### 9.9 Which red test each part turns green

"Trial": run on the copy described above.

| Red now | Part | Trial |
|---|---|---|
| `durable-l0.ts`: queue-worker (two), the case `broker` | L1, L2, L5, L6 | green |
| `durable-l0.ts`: `broker-crossing` | L4 | green |
| `durable-l0.ts`: `broker-crossing-on` | L4, and the stale answer that moves the broker or not | green |
| `durable-l0.ts`: `broker-dead-letter`, and its 4 mutations | L5, L6, and the place at the start. Its script has to change: it sends the next `Job` with no dead letter before it, which rule 1 refuses | green; mutations not run |
| `peer-worlds.ts`: the four kinds of broker | the end of the component's part in `peerPoints` | green, all 2,137 contracts |
| `peer-worlds.ts --mutations`: 3 not shown | the same; if not, a contract for each | not run |
| `conformance.ts --http`: 6 | L6 and its call in the harness | green, all |
| `conformance/examples.ts`: 1 | L1, L5 | green (one other check, the types of the generated modules, could not run in the copy) |
| `conformance/adapter.ts`: 1 | none: the test. The worker is `per` key now, so its queue is named `jobs`, and the test reads `jobs[#k]`. The runtime took both deliveries | green, 46 checks |
| `honest-peers.ts`: seeds 549 and 557 | they pass on the branch as it is, and with the trial | green |
| `honest-peers.ts`: no keyed `dead_letter` program (5 asked for); `settledBySend` 180 of 207 | the test's broker, with 9.4. The second number has to be explained before it is recorded anew | still red: 0 and 179; its broker makes no report yet |
| `honest-peers.ts`: W1 and W3 `open` | W1: the settlements of L5 on a port with `loss`; W3: a check of `peerRestart` alone (F9'-12 (a)) | not run |

The trial's durable runs had settlements at once. With settlements held back the three `broker-*` pairs differ until relation (b) is in
the comparison.

### 9.10 For the owner, and open items

**For the owner, before the code of that point:**
- **O1, a sharper A6.** A report has to come before the next message of the same key. The model says it (rule 7 frees the key), the
  text of the duty does not. A dead-letter queue is read apart from the queue, so an adapter must hold the key back until it has read it.
  Solutions: (a) say it in the duty, and tell a breach (this page); (b) take the next message of the key as the proof that the old one was
  given up, and make the event then, before the delivery: in the model nothing else can have happened. (b) asks less of the adapter, and
  gives up "the event is the report". Recommended: (b), if the owner agrees; it changes L3 alone. A key for each message has neither problem.
- **O2, a message that expires at the broker,** by its age or for want of space, is neither acknowledged nor given up after `N`
  deliveries, and no fault says it. With `dead_letter` its report is taken as early, with a breach; without, the conversation stays.
  Solutions: (a) a fault of its own for 0.4, with the limits of a queue (section 10); (b) a report without an event, on every port with
  `redeliver`. Recommended: (a).

**Open items:**
- **R1, more than 256 ended messages** between a report and its repetition, or before a late copy: a second event, or a run of the
  handler whose `Nack` leaves a conversation until the next message of its key. Solutions: (a) a horizon that the host sets; (b) `dedup`, whose
  ids are kept. Recommended: (a), with 256 as it stands.
- **R2, a report that never comes.** Solutions: (a) a list for the operator of the messages with `nk > N`, with their age, in the durable
  mode's status; (b) a time after which it is a breach. Recommended: (a); a time would be a new rule.
- **R3, an `Ack` that a contract timeout takes off** before it settles. The broker may have taken it, and then the conversation stays until the
  next message of its key. Solutions: (a) keep the id of that `Ack` in `kept`, and let a later settlement of it end the message; (b) nothing.
  Recommended: (a).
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
