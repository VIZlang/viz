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

**Lemma R2 (the second with the text of the first).** Let the port have no broker and a `reorder` budget, and let `q1` have the text of `q0`. Then a violation,
or a goal, that is reached in `n` more actions after taking index 1 is reached in at most `n` more after taking index 0.
*Proof.* Taking 0 and taking 1 leave the same sequence of texts, and give the same message: as in R1, a copy looks for its original in what is left, by its id. So the two states are equal,
but that the one after taking 0 has one more `reorder` (or, with `reorder any`, equal). A state with one more `reorder` offers every action that the other offers, and each leads to two
states that again differ by that, or not at all: the budget only says whether an index above 0 may be taken. No check on a state, no event and no outcome reads it. ∎

Of a later `qj` with the text of the first, and other messages between them, nothing is claimed, and the rule lists it. (On a `requires` port, when an original is lost the first of its copies
in the queue becomes the message. So with several copies of one id the place of a message can decide which copy is the message, and an argument on the places would have to follow that.)
With a broker R2 is not claimed: what the broker keeps of a message may depend on whether an answer came in its turn. There index 1 is listed, and R1 alone is used.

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

**An instant outside its window.** With time, a message that carries an instant is listed twice: as it is, and `late`, with the instant outside its window. The runtime rejects a
late message and nothing else happens. For a copy on a `requires` port `late` is not listed. Mostly the component discards the copy anyway. But a copy that is taken before its
original is the message (spec.md, "Out of order"), and could be late too.

**Lemma R5 (a late copy).** On a `requires` port let `qj` be a copy whose original is `qi`, `i < j`. Then what is reached in `n` more actions after taking `qj` late is reached in at most `n`
more after taking `qi` late.
*Proof.* `qi` may be taken: it is the first, which is free, or it costs one `reorder`, as `qj` does. Both takes reject one message, with the same outcome. After taking `qj` the original is
left at place `i`, as the copy. After taking `qi` the copy is left, further back, where `qj` was. All else is equal, and the second state has no less of the budget. A copy
whose original is gone does three things only: it takes a place in the order, it can be taken, and is then discarded with nothing else, and the queue is not empty while it is there. It does not count for the
room, it is not copied again, and a loss takes it at either place. Follow the run after `qj` from the second state, but for the discard of that copy,
where that is not possible yet for free: leave the discard for when it is. A message behind place `i` is then no further from the front than in the first state, so it costs no more. When the first state has an empty queue, the second has this copy alone, and discards it for free: so a
state that is checked with nothing in flight is reached in no more actions. ∎

`test/differential/takes.ts` lists this take all the same, so the reference does not rest on R5.

**What must be looked at again.** The lemmas read the step function: that only `take` reads the index, that no check on a state reads a
`reorder` budget, and that nothing of `order none` reads a place. A change to `take`, to the brokers or to the checks on a state has to keep them.

## 3. What reordering does to a verdict

The spec said "Reordering changes no verdict": the peer could have sent in order whatever the gate accepts. It could, if it had taken the answers that wait
for it. A peer that has not taken them may be at another state of the protocol, and what it sent from there, out of order, is a
sequence that the component's side accepts. The component is then where it could be without reordering, and the peer and the queues are not.

**Lemma R4.** Take a service without `broker`.
1. Every run in order is a run with reordering. So a violation in order is one with it, in no more actions, and a goal reached in order is reached with it.
2. If no run in order has a violation, a violation with reordering is `queue_full`, `obligation` (an `after … respond …` without `within`) or `deadlock`.
3. A goal that is reached with reordering is reached in order, or some run in order has a violation.

So `proved` with reordering is `proved` in order. `unreachable_goal`, which is a result of its own and not a violation of a run, is there with reordering only if it is there in order; and if it is
there in order, the result with reordering is it, or one of the three kinds of 2. All this is of searches that end: R4 says nothing of `inconclusive`. With reordering there are more states, so a
budget of states may stop that search alone.

*Proof.* (1) Index 0 is always listed. (2) Take a run with reordering up to its violation, and suppose it is of another kind. No step of it was refused for
`queue_full`. By Lemma S of durable-proof.md (4.7) there is a run without faults with the same events, outcomes and instants, and the same component's part after each
of its steps: there each peer sends a message right before it is taken, and takes each answer at once. The other kinds are read from those.
(3) A goal is an event too. Take the run up to the step that reaches it: no violation is on it, so no step was refused for `queue_full`, and Lemma S gives a run without faults with the same events. ∎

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
- With time, `test/differential/run-timed.ts --reorder` compares the checker with the region-graph explorer on random programs with instants, timers, copies and a `reorder` budget or `order none`,
  on either side of the port: the verdicts, and that every discrete state of a proof is one of the explorer's, which takes more. One program in eight is that of section 1 with time, and the old rule fails on 34 of the first 50 of those.
  Its limits: `dup 1` at most, plain ports only (no keyed port and no `key exchange`), no `loss`, and no timeout of a contract.
- `referenceCheck`, `referenceKeyed` and `referenceTimed` list every index themselves (`test/differential/takes.ts`). The explorers of `test/frontend.ts`, `test/ordered.ts`, `test/timeline-zones.ts`,
  `test/broker-explorer.ts` and `test/po17-lemmas.ts` have no program that reorders; `test/durable-l0.ts` replays the runs of the model as it lists them, and compares no search.
- `test/share.ts` holds `apart` to what it is for: an index is left out exactly when what its take leaves is what the take before leaves.
