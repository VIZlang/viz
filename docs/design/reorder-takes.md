# Messages taken out of order: which takes the search may leave out

A port whose contract has `order none`, or that a `reorder` budget covers, may take any message of a queue and not only the first (docs/spec.md,
"Faults" and "Out of order"). The search lists one action for each such message, and leaves out those that lead to nothing new. Up to 0.1.2, and on
this branch before the change, it left out too many under a `reorder` budget, and `viz check` could say `proved` of a program with a
violation. This note has the fault, the rule and its proof, what reordering does to a verdict, and why no test had seen it.

## 1. The fault

For each queue `q0 q1 … qn` the search left out index `j` when *some* earlier message had the text of `qj`. The comment said "it gives the
same state". That is so of a multiset, not of a sequence: from `M N M N`, taking the first `N` leaves `M M N`, and taking the second leaves
`M N M`. Under a `reorder` budget the messages left must still come in their order, so these are two states.

The program (`test/reorder.ts`, "two ways, reorder 1"): a client sends `K`, and the component answers every message with `Q`. The contract has two
ways after `K`: a client that has taken the first `Q` sends `N M N M`, one that has not sends `M N M N`. The client sends `M N M N` at once and takes no
answer; the component's side of the protocol is on the first way. One reordering, of the *second* `N`, gives it `N M N M`: all are
accepted, the five answers wait, and the queue of 4 is full. Taking the first `N` instead gives `N M M N`, of which the second `M` is rejected.

| | before | now |
|---|---|---|
| `reorder 1` | `proved`, 151 states | `violation`, `queue_full`, 10 actions, 134 states |
| in order | `proved`, 57 states | the same |
| `order none` | `violation`, `queue_full` | the same |

`viz run` lists its actions by the same function, so it refused a trace that takes index 3 there.

## 2. The rule

All takes out of order go through one place, `Semantics.unordered`, for both queues of a port (to the component: `deliver`; to the peer:
`env_receive`), at both ends (`provides`, `requires`) and for each kind of port (plain, keyed, `per`, `key exchange`). The text of a message is
its JSON text: its name, its values, its id where it has one, and whether it is a copy.

- **With a `reorder` budget** index `j ≥ 1` is left out when `qj` has the text of `q(j-1)` (`apart`). On a port with a broker index 1 is
  always listed.
- **With `order none`** index `j ≥ 1` is left out when some `qi`, `i < j`, has its text (`newTexts`, as before).

**Lemma R1 (neighbors).** Let `qj` and `q(j-1)` have one text, `j ≥ 2`. Then taking index `j` and taking index `j-1` have the same outcomes.
*Proof.* Both take a message of the same text, and spend one `reorder` (or none, under `order none`). What is left is `q` without place `j` or without place `j-1`,
which is the same sequence of texts. Where the message taken is a copy that overtakes its original (rule 2), the original is looked for in what is left
by its id: the same place. The step function reads the index in `take` alone, to find the message and to spend the fault. So the state before the
handler is the same, and all that follows from it. ∎

**Lemma R2 (the text of the first).** Let the port have no broker and a `reorder` budget, and let `qj`, `j ≥ 1`, have the text of `q0`. Then a violation, or a
goal, that is reached in `n` more actions after taking index `j` is reached in at most `n` more after taking index 0.
*Proof.* Let `B` be the state after taking `j`, and `A` the one after taking 0. In `A` the queue is that of `B` with its first message, `x`, moved
to place `j-1`; and `A` has one `reorder` more. Say that `A` *covers* `B` when they are equal but for that: one queue of the port may have its first message moved
to a later place, and then `A` has at least one `reorder` more; or no message is moved, and `A` has at least as many. Let `B` take an action. `A` takes the same one, on
the same message, and covers the result:
- `B` takes `x`, its first, for free. In `A` it is at a place above 0, and taking it spends one, which `A` has. Nothing is moved after that, and `A` has as many as `B`.
- `B` takes another message out of order. `B` spends one. `A` spends one or, if the message is now its first, none.
- A loss or a copy names a message, and `A` names it at its own place. A new message, or a copy, goes to the end in both.
- Every other action does not read the order of a queue. How many messages wait, and how many originals, is the same in both.

A take gives the same message in both, with the same original if it is a copy (by its id), so the handler, the events and the outcome are the same.
The checks on a state read whether a queue is empty and whether a message can be sent, and no `reorder` budget. ∎

So every index with the text of the first could be left out. The rule does it for index 1 only, where it is one with R1: what is
left out is a run of equal neighbors, one comparison each. With a broker the lemma is not claimed: what the broker keeps of a message may depend on whether
an answer came in its turn. There index 1 is listed, and R1 alone is used.

**Lemma R3 (`order none`).** Under `order none` the messages of one text stand for each other, wherever they are.
*Proof.* Say that two states are alike when they are equal but for the order of the messages in the queues of ports with `order none`, and for the names of the message ids.
Alike states offer alike actions with alike results. The takes: every index may be taken and none costs a fault, so the texts that can be taken are the same in both,
and one index for each text gives them all. The losses and the copies are listed for each index. What else reads such a queue:
- the room (`used`) counts the originals; whether a queue is empty is read by the checks on a state, by `redeliver` and by `tidy`;
- a message is found by its id (a copy's original, a `dedup` record that is still needed): the ids are a set, and the message with an id is one but for its copies, which have its text but for the mark;
- `freshId` is the least id not used: a choice of name, which nothing but equality of ids reads;
- `last` is the last message *sent*, and is kept apart from the queue; a contract's timeout empties the queue whole;
- an instant in a message has its value when it is taken, not on its way; a value is only compared, and a renaming of opaque values goes over the whole state.

So a violation is reached from one of two alike states iff it is from the other, in as many actions. Taking `qj` and taking `qi` of the same text give alike states. ∎

The text that identifies a state keeps the order of the queues also under `order none`, so alike states may both be stored. That costs states and loses nothing.

**What must be looked at again.** The three lemmas read the step function: that only `take` reads the index, that no check on a state reads a
`reorder` budget, and that nothing of `order none` reads a place. A change to `take`, to the brokers or to the checks on a state has to keep them.

## 3. What reordering does to a verdict

The spec said "Reordering changes no verdict": the peer could have sent in order whatever the gate accepts. It could, if it had taken the answers that wait
for it. A peer that has not taken them may be at another state of the protocol, and what it sent from there, out of order, is a
sequence that the component's side accepts. The component is then where it could be without reordering, and the peer and the queues are not.

**Lemma R4.** Take a service without `broker`.
1. Every run in order is a run with reordering. So `proved` with reordering is `proved` in order, and a violation in order is one with it, in no more actions.
2. If no run in order has a violation, a violation with reordering is `queue_full`, `obligation` (an `after … respond …` without `within`) or `deadlock`.

*Proof.* (1) Index 0 is always listed. (2) Take a run with reordering up to its violation, and suppose it is of another kind. No step of it was refused for
`queue_full`. By Lemma S of durable-proof.md (4.7) there is a run without faults with the same events, outcomes and instants, and the same component's part after each
of its steps: there each peer sends a message right before it is taken, and takes each answer at once. The other kinds are read from those. ∎

Each of the three kinds does come:
- `queue_full`: the program of section 1.
- `obligation`: a store answers `Part` and then `End`. `End` comes first, the gate rejects it, and it never comes again, as if it were lost
  ("two answers of a store"). It needs no equal messages, and was found before this change too.
- `deadlock`: the same program without its property. The component owes the client an answer, and nothing is left to come.
- `obligation` at the other queue: the peer ignores an answer that it takes out of its turn, or goes another way by it
  ("a burst of answers").

With a broker nothing is claimed here. Open item: to state R4 for the ports of a broker. Possible solutions: to extend Lemma S to the broker's marks, for
which a redelivery would have to be a new message; or to say for each `--brokers` mode what a reordering changes.

What rested on the old sentence:

| Where | Does it fall? |
|---|---|
| `Semantics.unordered` (all searches, `viz run`, `--accelerate`, `--workers`) | It did not rest on the sentence, but on the wrong "same state": corrected by the rule of section 2 |
| `test/differential/run-faults.ts`, `test/faults.ts` | Fell: they asked for the verdict in order. Now they ask for R4 |
| `test/conformance/harness.ts` (`withoutUnseen`) and durable-proof.md 4.7 | Fell for a `reorder` budget: `ρ'` took the first message of the same text, wherever it was. It now takes the one that `viz run` lists |
| The reference explorers | Fell: they took the shorter list (section 4) |
| The runtime's count of what is in flight; durable-l0.md, Lemma G | Stands. (0), (2) and (3) speak of every state the peer may be in. (1) is of a run where the peer takes each answer at once, which spends no fault: the true half of the sentence. The count exists because the peer's progress cannot be read from an answer |
| durable-proof.md, Lemmas N and S, Theorem 1' | Stand. Lemma S leaves out `queue_full`, `respond` without `within` and deadlock, which are the three kinds above. OP-8 stays open |
| `--brokers` (c2 of item3-proof.md), engine E4 | Stand: both refuse a port that may be reordered |
| `--accelerate` (item7-proof.md) | Stands: it takes the actions of the step function, and says nothing of their order |
| The warnings of a durable service | Stand: none speaks of the order |

## 4. Why no test had seen it

- Each reference explorer took its actions from `Semantics.enabled`, so it left out the same ones and agreed. `run-faults.ts` compared with such a reference, and with the
  program in order, and asked for the verdict in order: it would have called the right verdict a failure.
- `test/share.ts` held `newTexts` to its description, "a set of the texts", which was what was wrong.
- The programs of the generators loop: where a run is left out, another of the same length mostly fails too. Between the old rule and the new one, 18,711 random contracts
  with loops show no difference. Of the family `crossed` one in 170 does, and of `burst` one in 320.

Now:
- `test/reorder.ts` compares the checker with `test/reorder-model.ts`, an explorer with its own rules, handlers and queues, which shares no code with the checker and leaves
  nothing out: the verdict, the level, and the kind among those of that level. Its families `crossed` and `burst` are contracts with two ways, for each of the two queues. The old rule, a
  rule one message too wide, and the rule at one queue only each fail it.
- `referenceCheck`, `referenceKeyed` and `referenceTimed` list every index themselves (`test/differential/takes.ts`). The explorers of `test/frontend.ts`, `test/ordered.ts`, `test/timeline-zones.ts`,
  `test/broker-explorer.ts` and `test/po17-lemmas.ts` have no program that reorders; `test/durable-l0.ts` replays the runs of the model as it lists them, and compares no search.
- `test/share.ts` holds `apart` to what it is for: an index is left out exactly when what its take leaves is what the take before leaves.
