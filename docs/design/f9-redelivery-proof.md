# F9': a redelivery until the broker takes the `Ack`

The proof note of F9', the change of the broker's semantics that item 3 needs before its native mode becomes the default
(docs/design/item3-proof.md: decision Q8 (b), open items OI-1 and OI-8). **Status: built, off, and waiting for the owner's
review** (section 5). No program can turn it on: only `test/f9-prime.ts` and `test/brokers-orbit.ts` set it on a service
that is already typechecked. Until it is on, every verdict, count and counterexample is F9's.

F9' has two parts, which can land together or one at a time:
- **`acked`** (OI-1, solution (a)): the broker may deliver a message again until it *takes* the component's `Ack`. In F9 it
  may only until the component *sends* it, so a lost `Ack` is never followed by the redelivery that an at-least-once broker
  makes.
- **`counts`** (OI-8, solution (b)): `dead_letter N` counts the deliveries of a message. In F9 it counts the `Nack`s that its
  handlers sent, so on a `dedup` port a message that always fails is redelivered without end, each time answered from its
  record.

**To correct before F9' lands (review of this note):** Theorem F1 is false as stated: a contract that takes a `Nack` after
an `Ack` makes a dead letter that reads the kept message, and with `acked` a violation of F9 can become `proved`. Lemma F2
needs a premise on the protocol (a contract may take several `Nack`s of one delivery), and rule 1 of `counts` is not what
the code does for a new message sent after a `Nack`. No program has F9' until they are right.

## 1. The rules

A conversation's `rd` is the message the broker keeps, and `nk` its count (item3-proof.md, 1.1). `N` is the number of
`dead_letter N`.

**`acked`:**
1. When the component sends `Ack`, `rd` stays, marked as acknowledged, if the port still has a `loss` budget. Without one
   nothing can lose the `Ack`, the broker takes it, and `rd` is cleared at once as in F9.
2. When the broker takes an `Ack` and `rd` is marked, `rd` is cleared.
3. A conversation that the component is out of, with both queues empty and a marked `rd`, is *kept*. F9 removes it. The one
   thing the broker does in it is `redeliver`. It takes no room among the `max + 1` conversations, the checks on a state do
   not see it, and its key may open a new conversation, which replaces it.
4. A port keeps at most `max + 1` such conversations. One more is forgotten at the step that would make it, as F9 forgets
   every one. (With `loss any` there would be no end of them, and the search would have none.)

A redelivered copy without `dedup` opens the conversation again and runs the handler; with `dedup` it is answered with the
recorded `Ack`, which the broker can take, or lose again.

**`counts`:**
1. `nk` is the number of deliveries of the message: 1 at the delivery of a new one, one more at the delivery of each copy,
   whether `redeliver` or `dup` made it and whatever the component does with it. It stops at `N`. A copy lost on its way is
   no delivery.
2. A `Nack` sent or replayed when `nk` is `N` dead-letters the message.
3. When `nk` is `N`, `redeliver` puts no copy. In a kept conversation it gives the message up instead: the event
   `p~DeadLetter`, and the conversation ends.
4. With `acked`, `nk` lives as long as `rd`.

## 2. Theorem F1: `acked` loses no run

For a state `s'` of F9 with `acked`, let `u(s')` be `s'` without its marked `rd`s, after `tidy`.

**Theorem F1.** For every reachable state `s'` of F9 with `acked` alone: (i) `u(s')` has the `checkState` observation and the
goal positions of `s'`; (ii) for every entry of F9's successor list at `u(s')`, an edge to `t`, a violation or a cut, `s'` has
an entry with the same observation and, for an edge, a target `t'` with `κ(u(t')) = κ(t)`.

*Proof.* `s'` differs from `u(s')` in the marked `rd`s, in the kept conversations, and in the `dedup` records and memo entries
that only they hold.
- No rule but `redeliver` and the taking of an `Ack` reads a marked `rd`. `redeliver` is an action F9 has not there. A taking
  clears the mark and changes nothing else that differs.
- A kept conversation is skipped by the peer's sends and openings, by the count of the room, by `checkState`, and by a send
  of the component to its key (rule 3). `max` counts the conversations the component is in, and it is in none of these. So
  every action of F9 at `u(s')` is one of `s'`.
- The values that only a kept conversation holds are present in `s'` and absent from `u(s')`. Where F9 brings in such a value
  as a new one, with its `for each` choice, `s'` has the same step with a value that is new to both; the two targets are one
  up to renaming. The same holds for a value made by `new`, and for a memo entry, which answers a call only for a value that
  the environment sends again.
- A `dedup` record that `u(s')` has not is that of a message whose only copies would come from the kept conversation, so no
  step of F9 reads it.
- `nk` is cleared when the component sends `Ack`, as in F9.
- A step that makes a kept conversation, or forgets one, is under F9's step that removes it.
Then `u(t')` is `t` up to renaming in each case. ∎

**Corollary.** With `acked` alone, a violation, a cut or a completed goal of F9 is one of F9' at the same level or an earlier
one. So a violation stays a violation, and `proved` may become a violation. A redelivery after a lost `Ack` is what may add one.

`counts` has no such theorem, by design: it removes the runs in which a message is delivered more than `N` times. A property
that only such a run breaks holds after the change.

## 3. Lemma F2: the deliveries are bounded

**Lemma F2.** With both parts, on a port with `dead_letter N`, between a new send of the peer and the taking of its `Ack` or
its dead letter, a message has at most `N - 1` redelivered copies delivered, plus the copies that the port's `dup` budget
makes, and at most `N` `Nack`s, the replayed ones among them.

*Proof.* Each delivery raises `nk` until `N`, and nothing lowers it while the broker keeps the message. `redeliver` puts a
copy only when `nk < N` and the queue is empty, so at most `N - 1` of its copies are delivered. Each `Nack` answers a delivery
of its own, since the protocol takes one reply for each, and at `nk = N` it dead-letters the message. The delivery count is
the same with and without `dedup`, so `dedup` does not change whether the `N`-th delivery dead-letters. ∎

A message whose handler sends no reply is now delivered `N` times at most, and then waits (open item F9'-1).

## 4. Item 3's machine and theorems under F9'

- **The machine of item3-proof.md, 3.3, and Lemma C0.** Under NC the port has no `loss` (c2), so `acked` changes nothing there
  (rule 1): no `rd` is marked. With `counts`, *offered* and *handling* carry the delivery count, *handling* has `redeliver`
  only while `nk < N`, and a copy replayed from a record that holds `Nack` goes to *replied* or, at `N`, to the dead letter's
  *replied* with `o = 0`. The four situations and the bounds on the queues are the same, so Lemma C0's induction goes through
  with these two moves changed.
- **Lemma B1.** The new rules read a conversation by its key, the number of the conversations that are not kept, and the
  number of the kept ones. None reads a place, rule 4 of `acked` included: the one forgotten is the one of the step's key.
  Theorem B holds with the same `ρ`; the signature already has `rd` with its mark, and `nk`.
- **Lemma C1.** Under NC the take of a reply changes no `rd` that another action reads. The dead letter of a replayed `Nack`
  is an event of the *delivery*, not of the take, so the take still has no observation.
- **The runtime.** Not changed, and it must be before F9' lands: section 6.

`test/brokers-orbit.ts` checks Theorem B on random programs with both parts.

## 5. What changes, for the review

Compared with F9, both parts on, `--max-states 300000`:

- **The examples, the conformance cases and the exactness cases: none of the 71 programs changes.** Three have a broker port
  (`examples/queue-worker` with its two components, and the case `broker`), and none of the three has `loss`, `dup` or `dedup`
  on it. Their result, counts and counterexample are the same, byte for byte.
- **The broker programs of the tests and of the benchmarks, 27: one changes.**

| Program | F9 | `acked` | `counts` | both |
|---|---|---|---|---|
| test/brokers.ts, the design's `Worker` (`redeliver`, `dead_letter 3`, `loss 1`, always `Ack`; the example of docs/spec.md) | proved, 90 states, 332 transitions | proved, 2,864 states, 9,621 transitions | as F9 | as `acked` |

  It is still proved: one lost `Ack` gives a second delivery, never a third. The count grows because the key of a kept
  conversation stays in the state beside those of two others.
- Programs outside this repository change when a broker port has `loss` (`acked`), or `dead_letter N` with `dup`, with `dedup`,
  or with a handler that does not always reply (`counts`).

`test/f9-prime.ts` holds the table (`--review` for the programs above 5,000 states).

## 6. What landing it needs

1. The owner's review of section 5, and the choice in F9'-1.
2. **The runtime.** It tells a broker's redelivery from a network copy by `rd` of the model's state (`peerRedelivers` in
   `src/runtime/index.ts`), and expects none after the component's `Ack`. With `acked` it must expect one until the broker is
   known to have taken the `Ack`. That is a change of L0's peer side in durable-proof.md, with its own gates
   (`test/durable-l0.ts`, `test/honest-peers.ts`).
3. The typechecker sets both parts on every broker port, the fields `acked` and `counts` go, and docs/spec.md, "Brokers",
   says the new rules.

## 7. Open items

- **F9'-1, the `N`-th delivery with no reply.** OI-8 (b) says that the `N`-th delivery not acknowledged dead-letters the
  message, and not when, if the handler of that delivery sends no reply. Solutions: (a) as built: the broker makes no other
  delivery and waits, and a `Nack` that comes later dead-letters. Nothing is claimed that a broker does not do, but the dead
  letter that a real one emits at its timeout is missing. (b) `redeliver` at `N` emits `p~DeadLetter` also while the component
  works. That is what a broker with a visibility timeout does, but the component's later `Ack` is then outside its protocol:
  a violation of every asynchronous worker, unless the model also discards a reply to a message given up. (c) (b) with that
  discard, as a rule of the broker port. Recommended: (c), as its own change, since it adds an outcome to a send.
- **F9'-2, a stale copy of an `Ack`.** With `dup` on the port the broker may take a copy of an earlier `Ack` as that of its
  current message, as the peer's protocol already does in F9. If the component has acknowledged that message too, `rd` is
  cleared by the copy, and a loss of the second `Ack` is followed by no redelivery. No run of F9 is lost (Theorem F1), but one
  of a broker that names the delivery in its `Ack` is. Solutions: (a) an `Ack` carries the id of the delivery it answers; (b)
  with `dup`, `rd` is cleared by the last `Ack` in the queue. Recommended: (a), with N5's queue in 0.4.
- **F9'-3, more kept conversations than `max + 1`.** Rule 4 forgets one, and its redelivery with it. Solutions: (a) the
  bound as an option of the search; (b) a cutoff theorem on the number of kept conversations, with the monitors' watched keys
  as its bound. Recommended: (b), with N8's cutoff.

## 8. Gates and mutations

`test/f9-prime.ts`: runs for each rule, beside F9; Theorem F1 and Lemma F2 on every state of the graphs up to 500 nodes of the
corpus and of random programs, with ghost counts for F2; the table of section 5; and eleven mutations of `src/run/step.ts`,
each of which fails the gate it names. Among them are the two that OI-8 asks for, "a replayed `Nack` not counted" and "a copy's
delivery not counted".
