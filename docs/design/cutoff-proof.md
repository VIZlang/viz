# One instance stands for any number: the cutoff theorem

`viz check` explores one instance of a `per` component and says that its result holds for any number of them. This document
proves that step for the language as it is now: keys and conversations, faults, maps and sets, time, dates, timelines, `pure`
externals, `new`, brokers, `dedup`, request clauses, reads and senders. It replaces the sketch of
[0.1-language.md](0.1-language.md) ("The per-instance cutoff theorem", "The cutoff, written out"), which was written before most of these.

**What it rests on.** It starts from the system of one instance as the step function defines it (`Semantics` in
`packages/vizlang/src/run/step.ts`). That `viz check` searches this system exactly (names, zones, brokers, faults) is proved
elsewhere: [at14-proof.md](at14-proof.md), [item4-proof.md](item4-proof.md), [f6b-proof.md](f6b-proof.md), [item9-proof.md](item9-proof.md),
[f9-redelivery-proof.md](f9-redelivery-proof.md), [reorder-takes.md](reorder-takes.md), [item3-proof.md](item3-proof.md). This document
adds the step from one to many, and nothing else.

**How to read it.** Each lemma says what it uses, and where the code makes its hypotheses true. Each says "proved" (an argument from the
code read here) or "checked by running" (a test, named). Names of functions are in `step.ts` unless another file is named, and the numbers
after them are lines at the time of writing: look for the name.

## 1. The result in brief

- **No form of the language breaks the theorem** (section 6), and no program was found where two instances do what one cannot (section 9).
- The old statement was right, and its proof was short of three things. It spoke of one shared fault budget, one clock and one counter as if
  that were the only system. The runtime counts some of them for each instance. Section 2 takes the loosest and the tightest system, and proves
  the theorem for all between them.
- It said that a reply finds its instance "by a hidden exchange id". That is so for `key exchange` only. On every other `requires` port, the
  peer has to tell two instances apart: where both use the same key, and where the port has no key. This is a hypothesis on the peer (H3). The HTTP adapter gives it the instance with each request. Nothing in VIZ can make it use that.
- It said nothing of an idle instance with time. Lemma 7 does.
- **A property says something of one instance.** That is also so of `for each c:` over a type that is not the instance's key. Two instances may
  each do once what `at_most 1` allows once (section 7.3, with a program).

## 2. The systems

**The system of one, `S_1`.** Its states are those of `State` (57), its first state is `initial` (891) with the instance key `#1`, and its steps
are those of `step` (1137) for the actions of `enabled` (961), with time passing between them as `invariants` (739) lets it. An *answer* is what an
external returns in a step.

A run with real values is a run of the same step function in which opaque values come from an infinite set, and ordered ones from a dense order
without ends. `viz check` uses a few names over again. Lemmas 3 and 4 relate the two.

**Instances.** `n` instances have `n` different keys `k_1 … k_n`. Each has a state of its own, of the same shape as in `S_1`. A step of the whole is
one of these:

- a step of one instance `j`: an action of `enabled` in the state of `j`, with its answers;
- time passes by `d`, for all those that the clock is shared by, if `invariants` lets each of them;
- a unit of a date clock ends (`tick`, 1626), for the same ones;
- a timeline's counter moves (`move`, 1483), for the same ones.

An instance is *idle* in a run if it has no step of its own. Its state is then the initial one, but for the time, the dates and the counters.

**The loosest system, `L_n`.** Nothing is shared: each instance has its own fault budgets, its own clock with its own start, its own counters with
their own moves back, and its own function behind each `pure` external.

**The tightest system, `T_n`.** All that can be shared is: one budget for each fault, one clock, one start of the dates, one counter for each
timeline with one budget of moves back, and one function behind each `pure` external.

**A deployment, `S_n`,** is any system whose runs are all runs of `L_n`, and that has every run of `T_n` in which all instances but one are idle. The
proof needs no more of it.

Examples. The sketch's system had one shared fault budget and one clock. The runtime has one clock, and counts moves back for each instance
from its own first reading of the counter. An instance is made at its first message, so its dates start later than another's. All of these are between the two.

**Projection.** The projection of a run on instance `j` keeps the steps of `j`, and every passage of time, tick and move that `j` shares. It
drops the steps of the others. Two passages of time that become neighbours are one.

**Violation of an instance.** Instance `j` has a violation in a run if the run comes to a state where the checks of section 7 fail on the state of `j`,
or to a step of `j` that ends in a violation.

> **Theorem.** For every `n ≥ 1`, every deployment `S_n` under the hypotheses of section 4, and every kind of violation (with its property):
> some instance of `S_n` has it in some run if and only if `S_1` has it in some run. And a goal is reached by some instance of `S_n` if and only if `S_1` reaches it.

## 3. What an instance holds, and what it could share

Every part of the state, from `State` (57). "Own" means: the step function reads and writes it in the state of one instance, and nothing else has it.

| Part | What it is | Whose |
|---|---|---|
| `v` | the variables, maps and sets with their entry timers | own. The language has no form for a shared variable (R1) |
| `mv`, `ev`, `ci`, `co`, `last` | protocol states, queues and last message of ports without a key | own |
| `cv` | the conversations: key, both protocol states, both queues, the timeout's start, what the broker keeps (`rd`), its count of sends (`nk`) | own. Capacity `queue N` is of one conversation. `max N` counts the conversations of one instance (`max`, `sendConv`, `mayOpen`) |
| `ik` | the instance key | own, and different from every other's (H1) |
| `mon`, `tc`, `goal` | monitors, their instants, goals | own (`observe`, 2355, moves only those of the state it gets) |
| `dd` | the records of `dedup` ports | own: a message on a `dedup` port goes to one instance |
| `uk`, `wk`, `wl` | keys used once (`key fresh`), keys and marks of messages that a broker's search forgot | own |
| `fg` | names not to be used again | own, and no part of what a state is |
| `tm`, `dk.ta` | timers, and the dates they wait for | own |
| `fb` | what is left of each fault budget | **may be shared**: Lemma 2 |
| `now` | the clock | **shared** (one clock), or of each instance: Lemma 6 |
| `dk.t`, `dk.h` | the unit that each date clock shows, and its end | **a function of the clock** and of its start: Lemma 6 |
| `tl.h`, `tl.r` | the counter of each timeline, and the moves back left | **may be shared**: Lemma 6 |
| `px` | the answers of `pure` externals that still matter | own, but **the function behind it may be shared**: Lemma 5 |

What is not in the state:

| Thing | Whose |
|---|---|
| a value of `new`, ids of messages, `key exchange` | different from every other (H2) |
| an external that is not `pure` | any answer at each call, so nothing is shared |
| a broker | its queue may hold messages of many instances. What it does to one message is in `cv` of that message's instance. The others can only delay it, and `enabled` lets any delay happen |
| a sender (`from`, `allow`) | a value that comes with each message or read: judged by itself (`allowed`) |
| a read | a function of the variables and the key of one instance, and it changes nothing (`checkReads`, 1436) |
| the lag of timers, and the time in which an `Ack` arrives | a promise of the host for every timer and every delivery (H5) |
| the peers | any behavior that the contract allows, in each conversation by itself (H3) |

**The step function's own memory.** One object `Semantics` serves every instance of a runtime. Its fields that change are the context of a step (`ck`,
`lsym`, `ord`, `seenC`, `passed`, `uncut`), which `step` and `letter` put back at the end, the state that the step starts from (`before`), and two caches. `before` is written first
in each step, and read once, before the handler runs and so before anything of the host is called: no step reads that of another. `readsDone` is kept under the
variables and the instance key, which is all that a read reads. `dead` depends on the program alone. So a step has the same result whatever ran before it.

| Of `Semantics` | What it is | Whose |
|---|---|---|
| `ck`, `lsym`, `ord`, `seenC`, `passed`, `uncut` | the context of a step | the step that runs; put back at its end |
| `before` | the state that the step starts from, for its `new` ([item5-proof.md](item5-proof.md), 4.3) | the step that runs. It is read before the handler, so a step inside may change it, and it is not put back |
| `readsDone` | the states whose reads had no error | all, by the variables and the instance key |
| `dead` | the ports with `dead_letter` that a property or a goal names, worked out when it is first asked for | the program |
| `service`, `impl`, `opts` | what the constructor is given | the program, and no step writes |
| `ports`, `bindNames`, `onlyIf`, `pure`, `kind`, `keyed`, `dedup`, `faults`, `timed`, `dclocks`, `lines`, `clocks`, `lag`, `timers`, `entryTimers`, `cto`, `reads`, `readNames`, `growing`, `ownVars`, `varTypes` | what the constructor works out of them | the program, and no step writes |

These are all its fields. `test/instances-apart.ts` reads the text of the class, and fails for a field that is in no table here. So does a new field of `State`. Of the last two rows it also compares the text after each mixed run with the text before.

## 4. The hypotheses

- **H1. Two instances have two keys.** The typechecker wants the key of a `per` component to be opaque, and every `provides` port to be keyed by its type
  (`typecheck.ts`, 887 to 902). The runtime refuses a second instance with the key of another (`InstanceKeyTaken`, `runtime/index.ts`). So each message of a client goes to one instance. (A store
  of an older version may hold two instances with one key. They go on as two instances, each with a state of its own, and the host is told. No step of the proof fails for them, but "one instance for each key" is not so.)
- **H2. New names are new.** A value of `new`, the id of a message and the key of an exchange are never given twice, and a value of `new` is none that a peer sent before (the premise
  NV of [item5-proof.md](item5-proof.md), 4.3, asks less, of one instance and its state; here it is for all the instances of a runtime). In the runtime the first is a random UUID, and the other two
  have the instance's name, a random text of the run and a count. A host that gives its own source of values (`fresh`) has to keep this: the runtime refuses only a value that the same instance holds.
- **H3. The peer of every `requires` port of a `per` component keeps the conversations of two instances apart,** also where both use the same key, and where the port has no key. To a peer, a conversation is an
  instance, a port and, if the port has one, a key. On a port without a key, the peer of `n` instances holds `n` sessions by the contract, one with each. Over HTTP the instance and the port are in the path of each request, and the key in a header (`runtime/http.ts`), in both directions. So the adapter supplies what tells two instances apart, and the peer has to honour it: VIZ neither checks that nor can.
  A peer that looks at the key alone, or that has one session for all, is another system (section 9 has a program for each). [n8-composition.md](n8-composition.md) (4.1, P3) has the same point for two components.
- **H4. What is declared holds for each instance:** its messages see no more faults than the budgets, its counters move back no more than declared, and each `pure` external is a function.
- **H5. The host's promises hold for each instance:** the lag of its timers and timeouts, and what a broker's adapter has to do (`assumes` in the result). These are the
  only place where the number of instances matters in practice. A process with very many timers due at once can miss its lag. The runtime sees that and reports it.

H1 to H3 are about the runtime and its peers. H4 and H5 are the assumptions of every proof of `viz check`, for one instance too.

## 5. The lemmas

### Lemma 1 (one step touches one instance)

*A step of instance `j` depends on the state of `j`, the action, the answers and the clock, and on nothing else. It changes the state of `j` only. Of what may be shared, it
takes from `fb`, adds to the answers of the `pure` externals, and changes nothing more.*

Proof. `step` gets one state. It copies it (`share`), and every function that it calls gets the copy. The handler gets the variables, the values of the message, the
key and the instance key (`handle`, 1977). Its sends go to the queues of the same state (`sendPlain`, 2150, and `sendConv`, 2166), in the conversation of the instance key on a `provides` port,
and of a key that the handler names on a `requires` port. `observe` moves the monitors of the same state. `tidy` (2198) ends conversations and drops records by looking at the same state.
The fields of `Semantics` carry nothing from one step to another (section 3). The actions that `enabled` lists depend on the one state too.
`now`, `dk.t`, `dk.h` and `tl` change only in `advance`, `begin`, `tick` and `move`, which are not steps of one instance. ∎ *Proved. Checked by running for the runtime: Lemma 9.*

### Lemma 2 (a larger budget takes nothing away)

*Let `s` and `s'` differ in `fb` only, with at least as much left in `s'`. Every step of `s` is one of `s'`. The results differ in `fb` only, again with at least as much left. And the
checks on a state give the same for both.*

Proof. A budget is read by `budget` (786) alone. In the rules of the language every use asks that some of it is left, for a fault to be allowed: to lose, to copy, to send again, to take out of order, and
for a broker to send again while an earlier send is on its way (`again`), or to take a message before a late `Ack` (`passesLate`). No rule asks that none is left. `spend` (790) takes one from both, or leaves
`any` as it is. A port has at most one budget of each kind (the typechecker), so there is no choice of which to spend. `checkState` (2331) and `toCome` (2308) do not call `budget`.

Two places do ask that none is left: `settleFirst`, and the line of `tidy` that forgets `last`. Both are under `brokerSearch`, the option of the search. They make the search of `S_1` shorter, and are no rules of `S_1`
([f9-redelivery-proof.md](f9-redelivery-proof.md), Lemma T and "What the search forgets"). ∎ *Proved.*

### Lemma 3 (names do not matter)

*Let `π` be one-to-one on opaque values, and keep the order on ordered ones. If `s` goes to `t` by an action and its answers, `π(s)` goes to `π(t)` by the action under `π`, with the same answers. Checks and monitors give the same.*

Proof. An opaque value can be stored, sent and compared for equality, and an ordered one also for order (the type rules). Neither has a literal in the program: an initial value is a constant, and these types have
none but `none` (`type.initial_not_constant`). The step function treats a value in the same way. Ids of messages are only compared too. ∎ *Proved here for the language. The checker's canonical form uses the same fact.*

### Lemma 4 (runs with names used again, and runs with real values)

*(a) Each run of an instance with real values, under `π` chosen step by step, is a run of `S_1`. (b) For each run of `S_1` there is one with real values that is the same under such `π`, in which a value
that left the state never comes back.*

Proof. Keep a one-to-one map between the values in the state now and the names in the state of `S_1`.

(a) A value that comes with a message is in the state or not. If it is, its name is there, and the environment of `S_1` offers it. If not, `S_1` offers a name that is not in its state (and for an
ordered value, one in each gap), and the map is extended. It does not matter where the value was before. It may have been in this state and have gone. Another instance may have it, or it may be another instance's key. To `S_1` all these are one case:
a value that the state does not hold. A value of `new` is not in the state before the step, and the step has not made it already (H2). `S_1` gives a name of which both are true, and the map is extended by it. By Lemma 3 the step is the same.

(b) Each time that `S_1` takes a name that is not in the state, take a real value that the run never had. There is always one, and for ordered values one in the same gap.
By induction the map stays one-to-one, and Lemma 3 gives each step. The run has finitely many values, so those of an ordered type can be moved, in their order, into any infinite total order: the values need not be dense. ∎ *Proved.*

### Lemma 5 (`pure` externals: one function, for one instance or for all)

*(a) In a run where the answers are those of a function, the projection on `j` is allowed by the memo of `j`. (b) For a run of (b) in Lemma 4 there is one function for the whole run that gives each of its answers.*

Proof. (a) Each answer in the memo `px` of `j` was given by the function to `j`, so a call with the same arguments gets it again. What another instance asked before is not in the memo of `j`. The step then lets the answer be true or false, and the function's is one of them.

(b) `forget` (2416) drops an answer only if one of its opaque or ordered arguments is nowhere else in the state. In the run of Lemma 4 (b) such a value never comes back, so the
call is never made again. An answer with other arguments only (`int`, `bool`, `enum`, dates, `none`) is never dropped. So two calls with the same arguments in this run have the same answer, and the answers make a function. An instant or a
value of a timeline cannot be an argument (`type.external_instant_param`, `type.external_timeline_param`). ∎ *Proved. Checked by running: `shared.ts` has one memo for all instances.*

So the check of one instance covers what two see of one function. Two instances that ask the same question get the same answer. That only takes runs away, and the runs that
the theorem needs (all others idle) stay.

### Lemma 6 (time, dates and timelines under projection)

*Let a run of `S_n` be given. Its passages of time, ticks and moves, as `j` has them, are allowed in `S_1` between the steps of `j`.*

Proof. Time passes in the whole only if the invariants of each instance allow it, so those of `j` do. Dropping the steps of others between two passages joins them. The joined one is allowed: `invariants`
says that `now - h` is at most `b` at the end, for the same `h`, and the first part was no more. The same holds for an owed `respond … within` (`alarms`, 757): it fails at the same instant.

A date clock shows a function of the clock (`Clocks.at`), and each end of a unit is a tick, which `j` has too. The start (`begin`, 1610) is any instant of the range. If `j` is made later than others, its start is a later instant, which is also in the range.
Before its first message it is idle, and by Lemma 7 (a) nothing of its own happens.

Each move of a counter that `j` shares is a move for `j`. There are at most `N` back, each by at most `R`, so `j` has no more than its budget. In the runtime `j` sees the counter only at its own steps, as one rise or fall from its last reading. It counts the fewest moves that
can give what it read, which are no more than there were ([f6b-proof.md](f6b-proof.md), Lemma 5). So a counter that keeps to its declaration is a breach for no instance. ∎ *Proved. That zones are exact for the one instance is in at14-proof.md, item4-proof.md and f6b-proof.md.*

### Lemma 7 (time and deadlines)

*(a) An idle instance has no deadline of its own. (b) An instance at a deadline has a step of its own there. With a lag above 0, finitely many such steps let time pass. With a lag of 0 a program can be written for which none do.*

Proof. (a) `invariants` lists: armed timers (`tm`, and timers of map entries), the timeouts of conversations (`te` in `cv`), and the ends of date units. At the start every timer is off, every map is empty and there is no conversation (`initial`). Only a step of the instance
changes that. A timer that waits for a date (`dk.ta`) is set by a handler too. A contract with a timeout has a key (`type.timeout_needs_key`), so a timeout is always of a conversation. What is left is the end of a unit. That is the same instant for every instance with the same start, and `tick` is allowed then.
An idle instance owes no response, so it has no alarm.

(b) At the deadline of a timer, `enabled` lists its firing, whatever the rest of the state is. The same holds for a timeout in the state that has it. At the end of a unit it is the tick. At the end of the range of a date clock nobody goes on: that is where time ends
in `S_1` too, and no violation. A firing may be a violation of that instance: then the theorem speaks of it.
The step takes its deadline away. What its handler arms is due now at the earliest, and may be late by the lag. So with a lag above 0 time can pass once each thing that was due has had its step, and there are finitely many.
With a lag of 0 the handler can make something due at once again: `on t { start t at now }`, or a new conversation opened at each timeout, with a timeout of `0ms`. From there on no time passes in that run, for the instance and for all that share its clock. ∎
*Proved. Checked by running: `shared.ts` fails if an instance holds time back and has no step.*

The theorem uses (a) alone. From one to many, all the other instances are idle. From many to one, the projection keeps the time that passed in the run, however little. So an instance that holds time cuts the runs of the others short where it does, and takes no violation
from them: each has a run in which the others are idle. *Checked by running: the family `still` of `run-instances.ts` has such timers, and one, two and three instances have the verdict of `viz check`.*

### Lemma 8 (the checks are of one instance)

*Deadlock, obligation, the evaluation of reads, and the end of a goal are functions of the state of one instance, without `fb`.*

Proof. `checkState` gets one state. It looks at the reads (`v`, `ik`), at what is still to come (`toCome`: queues, protocol states, conversations, used keys, timers), at the monitors and at the protocol states. A goal is done when its position in `goal` is its length.
By Lemma 2 `fb` is not read. ∎ *Proved.*

So "nothing else can happen" is judged for the instance. In a system of many instances, others may go on for ever. A deadlock of the whole system would be a weaker check, and is not the one that VIZ makes.

## 6. The proof of the theorem

**Only if (many to one).** Take a run of `S_n` in which `j` has a violation. It is a run of `L_n`. Take its projection on `j`.

1. Between two steps of `j`, the others change nothing of `j` but what is shared (Lemma 1). Of that, `fb` may have less left than in `S_1`, where only the faults of `j` were spent. By Lemma 2, `S_1` allows the step all the same.
2. The answers are allowed by Lemma 5 (a). Time, dates and counters are allowed by Lemma 6.
3. So the projection is a run of one instance with real values and the key `k_j`. By Lemma 4 (a), with `k_j` named `#1`, it is a run of `S_1`.
4. The monitors moved on the events of `j` only, and they are the same. The violation is a step of `j`, or a check on its state (Lemma 8, and Lemma 2 for `fb`), or an alarm at the same instant (Lemma 6). So `S_1` has it. A goal reached by `j` is reached in `S_1` in the same way.

**If (one to many).** Take a run of `S_1` with a violation. By Lemma 4 (b) there is one with real values, where no value comes back. Name its instance key `k_1`, and let the instances 2 to `n` be idle. This is a run of `T_n`:

1. Every step is one of instance 1. The faults are those of the one budget. By Lemma 5 (b) the answers come from one function.
2. Time passes as far as instance 1 lets it, and the others do not stop it (Lemma 7 (a)). All have the same start, so each tick is one of all. Each move of a counter is one of all, within the one budget.
3. The idle instances use no value, so the values of `new` and the ids are new in the whole.

`S_n` has this run by its definition, and instance 1 has the violation in it. ∎

**Without `per`.** The runtime also runs a component without `per` for several names (entities), each with a state of its own. The same proof holds: there is no instance key, and H1 is not needed. Each `provides` port belongs to the instance that the message is sent to.

## 7. Each kind of result

### 7.1 Violations and proofs

| Result | Why one instance decides it |
|---|---|
| property | monitors of one instance, moved by its events (Lemmas 1, 3). `… within D`: by its events, and by alarms (Lemma 6) |
| obligation, deadlock | Lemma 8 |
| `send_outside_protocol`, `queue_full`, `missing_handler`, `too_many_conversations` | the end of a step of one instance; the queue and the count are its own (Lemma 1) |
| `runtime_error` | the same. In an initial value every instance has it when it is made, and so has `S_1`. In a read: Lemma 8 |
| `unreachable_goal` | the theorem's second sentence. No instance of any number reaches the goal if and only if `S_1` does not. The goal is of one instance: two that reach half of it each do not reach it |
| `proved` | no violation in `S_1`, so none in any instance, for any number |
| `inconclusive` | says nothing of one instance, so nothing of many, whatever stopped the search: its budget, or a number at or beyond 2^53, where those of the checker are not exact (`limit.beyond_exact`) |

**Time that cannot pass** is not a result of `viz check`. `viz run` refuses an `advance` beyond a deadline (the timer has to fire first) and beyond the range of a date clock. By Lemma 7 (b) the first is not for good if the lag is above 0.
With a lag of 0 it can be: then no run that comes there goes past that instant, with one instance as with many, and the verdict is about what comes before (O6). In the runtime the clock does not wait: a deadline that passed is a breach of the lag, and a step outside a date range is refused. Each is of one instance.

### 7.2 What comes with a result

- **`assumes`, `faults`, `range`, `tz`** are read from the program (`assumptions` and `faultBudgets` in `check/explore.ts`). They are assumed for each instance. `one_state_per_key` also names the one thing that a deployment with several processes must do.
- **`faults`.** A `proved` with `loss 2` holds if each instance loses at most 2 of its messages. If all together lose at most 2, it holds too.
- **Warnings** are read from the program, but for the one of two loops (`check/two-loops.ts`). That one searches one conversation with a service at each end, so it is the same for any number.
- **The number of states** is that of `S_1`.

### 7.3 What a property of a `per` component does not say

A property sees the events of one instance. `for each` over the instance's own key type is refused, since each property already is (`type.for_each_per_instance`). Over another type it is allowed, and it is **for each value within one instance**. An example:

```
type Order = opaque
type Card = opaque
contract Cli { key o: Order  message Pay(c: Card)  protocol { initial I  I ? Pay -> I } }
contract Pay { key c: Card  message Charge  protocol { initial I  I ? Charge -> I } }
service S { provides cli: Cli  requires pay: Pay max 1
  property once: for each c: at_most 1 pay[c]!Charge }

component X for S per o: Order { var done: bool
  on cli?Pay(c) { if not done { done = true  send pay[c]!Charge } } }
```

`viz check` says `proved`, and that is right: no order charges a card twice. In the runtime, `order-1` and `order-2` with the same card send `Charge` once each, so the card is charged twice (`test/instances-apart.ts` runs this program). That is no fault of the theorem. But a reader may take the property for one on all orders.
Section 10 has a proposal. To say "one charge for a card, whatever the orders", make the card the key of the component, or keep the orders in a `map` of one instance.

A property on several instances at once, and a system of several components, are not covered. The second is N8 ([n8-composition.md](n8-composition.md)).

## 8. The runtime

### Lemma 9 (the instances of one runtime are apart)

*In one runtime, each call on entity `a` returns what it would have returned, and leaves the instance of `a` as it would have been, if no call on other entities had been made, for the same readings of the clock and the counters, and the same answers of the host.*

"Call" includes the questions on how the last entry on `a` ended (`cutByClock`, `takenDespite`, `unitDespite`, `halfMade`, `untold`). "The same" is up to the ids: they have other numbers. What is told by `onNotice` is not in the lemma: a notice is told at the 1st, 2nd, 4th, … message that it is due for, of all
instances. The lines that `trace` is given of `a` are the same up to `c`, the number of a line among those of all instances, up to the names of its breaches, which have that number (`breach`, and `finding` in `losses`), and up to the hashes, which are made of it.

Why. All that the runtime keeps is in the three tables below and the two of section 3 (`State`, `Semantics`). An entry on another entity can come between two calls on `a`, or inside one, from a function of the host. An entry on the same entity is refused there (`runtime.reentrant_delivery`).

| Of `Instance` | Whose |
|---|---|
| `state` | the instance (section 3) |
| `inflight`, `seen`, `exch`, `due`, `gen`, `genTop`, `unasked` | the instance: its messages, and its timers |
| `peer`, `replies`, `dropped`, `rr`, `broker` | the instance: what is known of its peers, requests and brokers |
| `late`, `lagged`, `outside`, `tz`, `obs`, `origin` | the instance: what was observed of the clock and the counters, and told |
| `lost` | the instance: how many of its messages were lost, by budget of `loss` (item2-proof.md 4.8). A budget is that of each instance, as H4 has it |
| `made`, `steps`, `past`, `unit` | the instance: of this run alone, not stored |
| `rules` | the program: the rules of its time zones, which nothing writes |

| Of `Runtime` | Whose |
|---|---|
| `instances`, `holds`, `waits`, `asked` | by entity |
| `cuts`, `despite`, `parts` | by entity: how its last entry ended, with the error that it threw. The one who asks gives the error, so an entry that was refused before it began gets no answer of the one before it |
| `last` | the last entry that ended, on whatever entity. It is read for its own entity only. For another, `cuts`, `despite` and `parts` have the same |
| `owners` | by instance key (H1) |
| `seq`, `given` | one count for all. It makes ids different, and only that. `given` is the count at the last step that stands: an undone step's ids are given again |
| `made`, `current`, `freshThrew`, `giving` | the step that runs. Each is put back after a call of the host (`exclusive`, the source of `new`, `apply`, `hand`) |
| `identities`, `notes`, `losses`, `unconfirmed` | one entry: by its own list of breaches |
| `unrun` | one entry: by the error that it threw where it refused a copy with no record, and the value is its entity. Who asks gives the error and the entity, so an entry on another one gets no answer of it (`recordedNotRun`) |
| `noted` | one count for all, of the messages that each notice was due for: it decides when `onNotice` is called, and nothing else |
| `native` | the runtime and its host: whether its ports with `log` are served by logs of the store that has its instances. It is read off `nativeOf` once, as the runtime is made |
| `withCopies` | the program: for each port the number of records that a copy can need, worked out from the contract and the fault budgets when the runtime is made. Nothing writes it, and each instance counts its own records (`dd`) against it |
| `starts`, `turns`, `pumps` | the program: worked out from the contracts, once. Two instances may hold one object of `starts`, which nothing writes |
| `generated`, `sem`, `variables`, `rules`, `view` | the program |
| `run`, `opts`, `newBy`, `ageFn`, `left`, `handed` | the runtime and its host |
| `tap`, `lines` | the runtime and its host: what is given the trace, where one is kept. `lines` has a chain by entity, and one count for all, which makes the number `c` of each line different, and only that. Where the host's file failed it has what the host was told and the file did not take, each with its entity: the file is given these before the next line of any entity, and a file that fails at one of them fails the step of that line, as it would at the line itself |

| Of the modules | Whose |
|---|---|
| `open` | the step that runs: the log that undoes it. An entry on another entity has its own, and puts this one back |
| `tops` | by the table of ids of one instance |
| `inAnswer`, `readThere` | by one message, or by one hand-off of one instance: the step that made it puts it there, or the adapter that has it, and it is asked for by that object alone. It gives the request that the message is an answer to, which is of the same step |
| `READER` | a name that holds nothing: that of the request in the options of one entry, which no other entry is given |
| `offEarly`, `refusing`, `threw`, `stored` | by one message, violation or error |
| `ofSteps` | by the list of the breaches of one unit: the lists of its steps, which are of the unit's own instance |
| `ageOf`, `copyOf`, `handedOf`, `leftOf`, `tapOf`, `heard`, `layers` | by the options or a function of one host |
| `kept` | by one record that a store read: the text that it was read from, given again only while the record is what it was then |
| `Past.of` | by the list of answers, or of names, of one state |
| `ownComponents` | the program |
| `nativeOf` | by the options of one runtime |
| `formats`, `data`, `vendored` | the time zones |
| `SYNTAX`, `TYPE`, `RUNTIME`, `LIMIT`, `WARNING`, `STOP`, `TRACE`, `CLI`, `CODES`, `ROUND_MODES`, `RESERVED_PORT_NAMES`, `MAXB`, `NOW`, `PLAIN_CONV`, `PLAIN_STATE`, `REASONS`, `OWN`, `HOLDERS`, `CALLED`, `ROOM`, `PEER_START_KEEP`, `HOST`, `KINDS`, `OUTCOMES`, `APART`, `WATCHES`, `ofAfter`, `ofStep`, `ofTaken`, `ofEntry` | the language and the runtime: constants, which nothing writes |
| `ACTS` | a constant: a pattern that is used for replacing alone, which starts at the beginning each time |
| `more` | a function that keeps one number, which nothing writes |
| `shareHooks`, `searchHooks` | the tests, which set them. A runtime only reads them, but for a count (`compared`) where the environment asks for that check |

*Checked by running: `test/instances-apart.ts`. It fails for a field or a `static` that has no row above, for a variable of a module or any constant of one that is not a number, a text, a pattern or a function, and for a row that names nothing. In each mixed run it also looks at what the runtime holds: a table by entity or by instance key has no other key,
no two instances hold one object, but for those of `starts`, which it freezes, and the last two rows of `Semantics` are as before. What a row says of the others is a reading, and not a proof.*

**The adapters.** Over HTTP, the queues to a peer are by entity, port and key (`runtime/http.ts`), and the answers kept for retries are by entity and port (`keptAnswers`: 1,024 for each, so one instance does not push out those of another). The durable runtime keeps what it has in hand of an instance under that instance's name. *Read, and not
run with two instances side by side by the tests of this document* (section 10).

The runtime never removes an instance by itself. A host that does (`importInstance(entity, null)`) ends it, with what was on its way to it, and a later message makes a new one. That is a new instance in the theorem, if nothing sent to the old one comes later.

## 9. What was run

**The system of several instances** (`test/differential/run-instances.ts`, `shared.ts`). `shared.ts` searches `T_n`: each instance is stepped by the step function, and the budgets, the clock (as a region of all instants), the dates, the counters and one memo are shared. The verdict of `viz check` is compared with that of `T_1`, `T_2` and `T_3`.
The programs come from eleven families: those of the other generators, each written as a `per` component (`perOf`), and three new ones (`generate-per.ts`), for `pure` externals, for timelines, and for timers that are due again as they fire, with a lag of 0. A list of 29 forms of the language (every fault, broker, clock, collection, clause) has to be reached with two instances, or the test fails.

- 150 programs in each family (seeds 5000 to 5149): no disagreement. Compared with two instances: 262 proofs and 809 violations. With three: 158 and 580. In 342 s.
- `--broken`: twelve systems that share something more, and two checkers: one gives a timer no lag, and in one a counter never moves forward. Each of the fourteen is found. In each of the systems it is by a program where one instance still has the verdict of `viz check`. What is shared:
  - a part of the state: the variables, the monitors, the goals, the timers, the records of `dedup`, the instants of the timeouts of a port, the count of a broker's sends;
  - with a peer (H3): one session for all on a port without a key, and one conversation for each key, whichever instance uses it;
  - `max` and the length of the queues, over all instances; and time, which an instance with nothing due holds back.

What is in no such system, and why:
- `fb`, `now`, `dk`, `tl` and `px` are shared in `T_n` itself.
- `uk`, the keys used once. `key fresh` is for a `provides` port (`type.rr_port_side`), and there the key is the instance's own. Were they shared, an instance that is done would keep the clients of the others from starting. That only takes runs away, and none of those where
  the others are idle. So no verdict could show it.
- `ik`. Two instances with one key break H1, but each still has a state of its own, and nothing compares the two. So no verdict could show it either.
- `wk`, `wl`, `fg` are written only under options of the search, which `shared.ts` does not use.
- The queues of a `provides` port, and the message that a broker keeps (`rd`, `gu`). Their messages have the key of one instance. In the queue of another they would be messages of a client that breaks its contract.

**The runtime** (`test/instances-apart.ts`). Traces of the model are each run alone, and written down to the letter: what each call returned, what it asked of the host, and the whole instance after it. Then two or three are played in one runtime, mixed, and also inside each other's calls. Each has to give what it gave alone.
Half of the runs keep a trace, whose lines are compared too.

- `--count 125`, seeds 1 to 125: 831 programs in 3,324 mixed runs, 292,923 calls, 48,320 of them inside another entity's: no difference. In 504 s, with other programs running on the machine.
  Three more random programs are not run, and the test names them: a read has no value in their first state, where `viz run` ends. 27 traces end early: a `new` takes another name than in the model,
  where the runtime keeps a record that the model dropped. The calls up to there are played. With the seeds of `npm test` there is none of either, and the test fails if one comes.
- Nine programs acknowledge a job in a later step than the one that took it (`test/conformance/late-ack.ts`), so that the broker can take the `Ack` after the time of its delivery ended.
- `--mutations`: nineteen changes of the runtime or the step function. Thirteen let instances share something, or write to what none may write. Four are of how the end of an entry is kept (Lemma 9). One is found by the traces with a
  late `Ack` alone, and one by a read that has no value. Then 21 things that a runtime could keep, each added without a row in the tables. Each is found.

**The older one,** `run-keyed.ts`, compares `viz check` with one, two and three instances that share a fault budget, on programs with keys and the faults of 0.1. It has no time, brokers, timelines or `pure` externals. All three step an instance by the step function itself, so none of them tests that function: this is for the differential tests of one instance and the conformance suite.

**What they cost in `npm test`:** `run-instances.ts --count 20` 43 s, `--broken` 6 s, `instances-apart.ts --count 8` 29 s, `--mutations` 41 s, one after the other, with another program running on the machine. With 20 programs in each family
every one of the 29 forms is still reached with two instances.

**What these tests do not show.** They take small programs, and two or three instances. In `shared.ts` a counter goes up to 7: a violation found below that counts as any other, and a disagreement that needs more would not be seen. That is what the proof is for.

## 10. Open items

- **O1. Ordered values with two instances.** `shared.ts` takes no type `ordered`, so Lemma 4 is not checked by running for them (it is for one instance, by `test/ordered.ts`). To close it: give `shared.ts` a pool of ranks, as the reference of `ordered.ts` has.
- **O2. The adapters side by side.** The traces over HTTP, and those of the durable runtime, run one entity after the other. To close it: let the two harnesses take two traces at once, as `instances-apart.ts` does in memory.
- **O3. Lemma 9 is a reading.** The test fails for a new field without a row, and for an object that two instances hold in one of its runs. What is open: that each thing "of the step that runs" is put back on every path; and what the list of names cannot see: what a function of a module keeps in a variable of its own or in a property of itself, and a field that is put on an object from outside its class.
  To close the first: a proof of `exclusive`, `apply` and the source of `new`, with what throws in them. To close the second: freeze what the rows call constants, and the program, in the mixed runs.
- **O4. `for each` in a `per` component** (section 7.3). Closed: `viz check` gives the warning `warning.for_each_in_one_instance`, where two instances that each keep the property can break it together and can have the same value. It does not come for a property that all the instances keep once each does (`never E`, for one), nor where the component makes the values with `new` (`src/check/instances.ts`, `test/assumes.ts`).
- **O5. H3 in the output.** Closed: `proved` of a `per` component with a `requires` port has the row `instances_apart_at_peer` in `assumes`, with all those ports, with a key or without. The same holds for a component without `per` that runs for several names (the end of section 6): `viz check` does not know of that, so docs/spec.md, "Keys, conversations and instances", says it.
- **O6. A lag of 0 under which time stands still** (Lemma 7 (b)). Closed for the output: where timers, or contract timeouts of `0ms`, can fire for ever at one instant, `viz check` gives the warning `warning.time_stands_still`, and the verdict stays ([at14-proof.md](at14-proof.md), 5.1; `src/check/standing.ts`, `test/standing.ts`). It is so for one instance as for many, so it is not of this theorem.
- **O7. A `for each` that is meant for one instance cannot say so.** In a component `per o: Order`, `for each c: cli?Go precedes each pay[c]!Charge` can mean "within one order". Two orders can break it together (two `Go`, then two charges of one card, the second with no `Go` since the first), so the warning of O4 comes, and always. The result is right, and one who means one order reads the same warning with each run.
  Ways to close it, none chosen: (a) a word in the property for the reach that it has in any case, `for each c within o: …`, which the typechecker takes only for the key of `per`, and which ends the warning. It is the only one that a reader of the program sees, and it is new syntax. (b) A list in the service of the warnings that were read, by code and property. It serves every warning, and one that is out of date has to be told.
  (c) An option of `viz check` that leaves out a code. The program then does not say it, and each script has to. (d) No warning for a form whose first event does not name `c`, here `cli?Go`. Not right: one who means all the orders writes the same form, and the warning is for them.
