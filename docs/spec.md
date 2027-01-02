# The VIZ language: contracts and components (0.x preview)

A `.viz` file declares **types**, **contracts**, **services** and **components**. The service (with its
properties) is written by the principal, the party who sets the requirements, and is read-only. You write
the **component**. The checker explores every state and returns a proof or a counterexample.

A check takes two files, the service and the component:

```
viz check service.viz component.viz
```

The service file declares the types, contracts and the service. The component file may only declare `type`
and `component`; the service's types are available in it.

## Names

A name is an ASCII letter (`A`-`Z`, `a`-`z`) or `_`, followed by ASCII letters, digits and `_`; a letter outside
ASCII, such as `é`, is not part of a name. A keyword is not a name: `type`, `int`, `bool`, `enum`, `opaque`,
`contract`, `message`, `queue`, `protocol`, `initial`, `service`, `provides`, `requires`, `external`, `property`,
`goal`, `reach`, `faults`, `loss`, `dup`, `never`, `at_most`, `precedes`, `after`, `component`, `for`, `var`, `on`,
`send`, `if`, `else`, `and`, `or`, `not`, `true`, `false`, `none` and `idempotent` (`syntax.expected_name`).

A component variable, an enum value and a field of a map entry may not be named `__proto__` (`type.reserved_name`,
`type.reserved_field_name`): in the checker and the generated code each is a key of a plain object, where that name
sets the object's prototype instead of a value.
A port may not be named `loc`, `portByName` or `__proto__` (`type.reserved_name`): the service's data keys records by
port name (the broker's freedoms), and there `loc` is a source position, `portByName` the index of the ports, and
`__proto__` a prototype.

## Types

Three forms are the base of every program. A type can also be an instant or a `duration` ("Time"), a `date`
("Dates"), an `ordered` value or a `timeline`, each with its own section; maps and sets hold several values ("Maps, sets
and loops").

```
type Qty   = int[0..3]           // bounded: integer with a range
type Phase = enum { A, B, C }    // bounded: enumeration (value names are unique in the file)
type Token = opaque              // opaque: can only be moved, stored and compared with == / !=
```

`bool` is built in. Opaque variables start as `none`. Sending `none` is an error.

Each named type (`type T = …`; a component may repeat the service's declaration of `T`, and it is the same
type), and each place that writes `opaque` or `enum { … }` directly (a field, a variable), is its own type:
values of two different opaque or enum types cannot be compared or assigned, even when both are written
`opaque`, in the same file or one in the service and one in the component.
The one exception is an anonymous enum with exactly the values of an existing enum: it is that enum,
since a value name belongs to one type only. Integers of any range can be compared and assigned with
each other; a value outside the target's range is a runtime error.
External predicates (the third form) are declared in the service and return `bool`;
the checker explores both results.

An integer written with a minus sign is the integer: `-0` is 0, wherever an integer is written (a range
`int[-0..3]`, a window, `at_most`, a `bound`, a fault budget), and so is the zone offset `-00:00`.

## Contract: messages, queue and protocol

```
contract Acquirer {
  message Authorize(amount: Qty)
  message Approved
  message Refused
  queue 2                                // limit of messages in flight per direction
  protocol {
    initial Idle
    Idle      ? Authorize -> Analyzing   // ? : the provider RECEIVES
    Analyzing ! Approved  -> Idle        // ! : the provider SENDS
    Analyzing ! Refused   -> Idle
  }
}
```

The protocol is written from the point of view of whoever **provides** the contract. Each message has
a single direction, and at most one transition per message leaves each state. Without `queue`, the
limit is 2.

```
contract Acquirer {
  message Authorize(amount: Qty)
  ...
  idempotent Authorize                   // the provider processes each Authorize once
  protocol { ... }
}
```

`idempotent` is a promise of the provider about messages it **receives** (`?`): the provider discards
the copy that the network makes of one of them. A new send by the component is still a new request.
The declaration is only valid in a contract used on a `requires` port.

## Service: ports, externals, properties, goals and faults

```
service Payments {
  provides cli: Payment           // you are the provider: you receive the "?" and send the "!"
  requires acq: Acquirer          // you are the client: you send the "?" and receive the "!"
  external balance_ok(v: Qty): bool
  property one_capture: at_most 1 acq!Capture
  property order:       acq?Approved precedes cli!Authorized
  property closed:      after cli!Cancelled never acq!Capture
  property nothing:     never cli!Error
  goal flow: reach cli!Authorized, cli!Captured     // events in order, in some trace
  faults { loss 1, dup 1 }
}
```

Events are written **from the component's point of view**: `port!Msg` = the component sends,
`port?Msg` = the component receives (the message reached the handler).

**Pure externals** (0.1, F7): `external pure valid(s: Sig): bool` declares one fixed function for the whole run: two
calls with equal arguments return the same result, in one step or in different steps. A non-pure external returns
any result at each call. Declaring `pure` is a promise about the real function: use it for parsing, signatures and
hashing, not for a permission that can be revoked during a run.

- The state keeps the result of each pure call, by external and arguments (the memo). A later call with the same
  arguments is answered from it: the call takes no result from a trace and makes no choice, and a trace's
  `externals` lists it with `"memo": true`.
- In `viz check`, an entry leaves the memo when an opaque or ordered argument of it, other than `none`, is nowhere
  else in the state: the checker's environment sends values of the state or new ones, so such a value never comes back
  and the entry would never be read again. `none` does come back, so it drops no entry. Entries whose arguments are
  enums, bools and integers stay; there are finitely many. `viz run` keeps every entry, since a trace or a seeded run
  may send a value again after it left.
- A program with a pure external is checked by the 0.1 search (see "What the checker explores with keys"): it renames
  opaque values with the rest of the state, memo included, and no integers, so equal arguments stay equal and
  different ones stay different.

### Faults

```
faults { loss 1, dup 1 }                          // 0.x: loss on the provides ports, copies on every port
faults { loss any on be, dup 1 on cli, reorder 2 } // 0.1
```

- **`loss N [on p, q]`**: at most N messages lost in a run, on the ports named, `requires` ports included.
  Without `on`, the `provides` ports (as in 0.x). **`loss any`**: any number of losses; the search stays finite,
  since a loss only removes a message.
- **`dup N [on p, q]`**: at most N copies (network copies, and on a `provides` port a client's resend). Without
  `on`, every port. There is no `dup any`: copies of distinct messages would pile up without end.
- **`reorder N [on p, q]`**: at most N times, a message arrives while an older one of the same queue is still in
  flight. Without `on`, every port whose contract is in order.
- **`order none`** in a contract: any message in flight may arrive next. It is the channel, not a fault, and has
  no budget.
- A budget is at least 0: `loss -1` or `dup -1` is a type error (`dead_letter N` needs at least 1).
- Each port has at most one budget of each kind. Writing a 0.x fault twice keeps the last one, as in 0.x.
- A proof holds for the budgets declared, and says so: `proved` gains the key `faults`, one entry per budget,
  such as `{"fault": "loss", "budget": "any", "ports": ["be"], "text": "any number of losses on be"}`.
- **What reordering changes.** A message that the protocol gate accepts out of order makes a sequence that a peer that had
  taken every answer could have sent in order. So, in a service without a `broker`, what the component does with reordering it also
  does without: the same events, sends, errors and values, and a program that is proved in order can fail with reordering in three ways only.
  `queue_full`: the peer has not taken the answers that wait for it. `obligation` (`after … respond …` without `within`) and
  `deadlock`: a message rejected because it came too early never comes again, as if it were lost, and a peer ignores an answer that it
  takes too early. A failure in order is one with reordering too. The proof is in
  [design/reorder-takes.md](design/reorder-takes.md) (Lemma R4). With a `broker` that is not claimed. On a port with `dead_letter` whose
  contract lets the component send both an `Ack` and a `Nack` for one delivery, in either order, the reply that the broker takes first decides ("Brokers"). The runtime must not conclude from a
  message that the peer took what was sent before another one: it counts, of each kind, how many the peer may still have to
  take ("In flight", under "The runtime").
- A lost request or reply on a `requires` port leaves the component waiting: `after A respond B` fails with
  `obligation`. Time (`after` transitions, F5) is the way to answer anyway.

### Brokers (0.1)

A broker is the peer of a port, with a contract like any other. The contracts are in `std/broker.viz`, shipped with
the package. VIZ 0.1 has no imports, so copy the ones you use into the service file and give `Body` your fields.
- **`Deliver`**: the consumer's side. Each message is a conversation of its own, keyed by the message's key. The
  component sends `Ack` (the conversation ends) or `Nack` (the broker may deliver it again).
- **`Publish`**: the producer's side. The broker answers `Accepted`, or `Rejected` for backpressure, an ordinary
  message of the protocol.

What the broker may do besides its protocol is declared in `faults`, like every other freedom of the environment:

```
service Worker {
  provides jobs: Deliver max 1
  faults { redeliver on jobs, dead_letter 3 on jobs, loss 1 on jobs }
  property handled: never jobs~DeadLetter
}
```

The broker keeps a list of the messages that it was given to deliver, and it alone writes it: from what it sends, and from the
answers that it takes. It is done with a message when it takes its `Ack`, or gives it up.

- **`redeliver on p`**: while the broker has not taken the component's `Ack` for a message, it may send it again (the action
  `redeliver`), with no budget of its own: after a `Nack`, and when no answer came.
  - A lost `Ack` (`loss`), a contract that ends the conversation with another reply (`Nack -> Done`), and a worker that answers
    late are each followed by another delivery, if the broker so chooses. The handler runs again, or, with `dedup`, the recorded
    answer is sent once more.
  - It sends a message again when nothing of the conversation is on its way. Past a job or an answer that is still on its way it
    does so too, for one `dup` of the port's budget.
  - While the broker has a message, it sends no other message with that key.
  - A copy still on its way when the component sends `Ack` reaches a closed conversation, opens it again, and is processed a
    second time. That is at-least-once delivery; `dedup` on the port answers such a copy from its record.
  - A redelivery is a send of the broker: its side of the protocol moves as for one. A copy delivered while the component's
    protocol state does not take it is rejected (rule 4), and has no answer.
- **The places of `max`.** A conversation takes a place while the component is in it, or while a message to it is on its way. It
  is free when the component sends the `Ack` or `Nack` that ends its part. So after a `Nack` the component may have other jobs
  before the same one comes again, and any number of refused jobs may wait at the broker. The broker sends only where the port has
  a place: no message is refused, and `p~Refused` does not happen on such a port.
- **`dead_letter N on p`**: the broker sends a message at most N times (N at least 1), and then gives up on it. It needs
  `redeliver on p` (else `type.dead_letter_needs_redeliver`).
  - What counts is the broker's sends, whatever becomes of them: one that is lost, one that the handler does not answer, one that
    is rejected, and one answered from a `dedup` record count. A copy that the network makes (`dup`) does not.
  - The broker gives up after it takes the `Nack` of the N-th delivery, or when no answer to that delivery came in its time. The
    event `p~DeadLetter(fields)` happens then, with the fields of the message. Properties see it; handlers do not.
  - The dead letter may come later than the last `Nack`, and other jobs in between. It always comes: `for each k: after p[k]!Nack
    respond p[k]~DeadLetter` holds with `dead_letter 1`. Nothing says how soon, so with `within D` it is refused, whatever D is.
  - A worker that answers in a later step cannot have `never p~DeadLetter` proved, even if it always sends `Ack`: the broker's time may end first.
    It may end also when the `Ack` of the N-th delivery is on its way, so the dead letter can come after it. An `Ack` sent in the step that takes the delivery is assumed to come in time (`answer_in_time`, below).
  - The same holds for each delivery, with `redeliver` alone too. The time of a delivery may end while the `Ack` of a later step is on its way, at no cost of a `loss`: the broker sends the message again. It may
    still take that `Ack` afterwards, while the component has the message again. The key is then free, and the next message of it may come while the component works: its protocol may reject it.
    On a port in order the `Ack` does not come any more once the broker took an answer that was sent after it, but at the cost of a `reorder`.
  - Once the time of a delivery ended, the broker takes the late `Ack` after all, or sends the message again and again. So a state in which only that `Ack` or that message may come is no deadlock where the component handles the message again, `dead_letter` gives it up in the end, or a `dedup` record has the `Ack` and gives it again. It is one where the component
    rejects the message each time: a broker that never takes the `Ack` leaves the client's next message waiting for ever.
  - The end of the N-th delivery is still to come while the broker waits for its answer, so such a state is no deadlock, and no obligation is
    looked at there. With a delivery left the broker may send again and need not: a component that never answers, and has no place for
    another message, is then a deadlock, if no other port has a client that may still send.
  - So with `dead_letter 1` a component that never answers is no deadlock: each message is given up, and the next one comes. If each message is to have
    an answer, say so: `for each k: after p[k]?Job respond p[k]!Ack or p[k]!Nack` (in a component `per` key, without the `for each`).
  - The component is told nothing. If it is still in the conversation, it stays there, and its next answer is too late. The key is free, so
    the next message of it may come before that answer.
  - Relate a dead letter to its message by the key. `for each k: p[k]?Job(b) precedes each p[k]~DeadLetter(b)` is proved for a
    worker that answers in the step that takes the job, while the budget of `loss` is less than N: with N losses the broker gives up a job
    that never arrived. One that answers later may still work on a job that was given up when the next one of
    its key comes: that one is rejected, and may be given up without having been received. Without
    the key, `p?Job(b) precedes each p~DeadLetter(b)`, another job with the same `b` can come in between and violate it.
- **A message whose window has passed.** A message with an instant, a date or a timeline value keeps its value when it comes again. Once an
  instant or a date has passed its window, each later delivery is rejected (`late` or `window`): no handler runs, and the later messages
  of its key wait. (Not where `dedup` has the record of the message: the copy is answered from it, and a recorded `Ack` ends the message.) Without `dead_letter` that has no end, and the host is not told.
  (A timeline value comes back into its window only if the counter goes back, and is checked before the record.) `viz check` warns of such a port (`warning.window_redelivered`); no verdict changes. It says nothing of
  a date or a timeline value whose window reaches back: that one passes too, only later, so no warning is no proof that a message ends.
  - Declare `dead_letter N`: the rejected deliveries count, and `p~DeadLetter` tells it. (The contract needs the message `Nack` for it.)
  - For a date or a timeline value there is another way: a window that reaches back as far as the broker keeps a message (`Day[-30..1]`),
    and a handler that ends what is too old. The window of an instant cannot start before the arrival.
  - The search chooses an instant or a timeline value again at each delivery. The broker that keeps the value has one of those runs, so
    what a property says is proved for it. But a goal can be reached only in a run in which the value changed, which no such broker has, and a violation can be such a run.
- **One answer for a delivery, and none for a message that is over.** Two `Nack`s of one delivery are one. When the broker is done
  with a message, what is still on its way of it says nothing: a late `Ack` or `Nack` has no effect on the next message of its
  key. So a step that sends a `Nack` and then an `Ack` for the same delivery can be proved, with the `Ack` taken by a broker that still has the message. Do not write it for a broker that ends the delivery when it takes the `Nack`: that one refuses the `Ack`, sends the message again, and the breach `ack_refused` or `answer_in_time` says so.
- **One message of a conversation at a time.** With `redeliver` or `dead_letter`, the contract takes no message of the client while an earlier one of the
  conversation has no `Ack` or `Nack`: no path of the protocol takes a message, sends neither, and then takes another. Else it is the error
  `type.broker_second_message`, at the transition that takes the second one. A real broker delivers *each* message that has no `Ack` again, and
  the model keeps one for each conversation. The condition is on the contract alone, whatever the handlers do, with `order none` as in order. For a message that
  comes again no transition is needed (the copy is rejected, or answered by `dedup`), so remove it; for messages that the
  component works on together, give each a key of its own.
- **Where a proof is possible.** On a port with `redeliver`, `viz check` answers `proved` only when the contract has these three properties. The contract
  of `std/broker.viz` that such a port has, `Deliver`, has them:
  1. the client sends only in the initial state;
  2. the component never sends in the initial state;
  3. each `Ack` leads to the initial state or to an end, which is a state that nothing leaves: no transition, and no timeout (`S after D ...`) either.

  With any other contract a search that comes to its end and finds no failure is `inconclusive`, with the code `limit.broker_client_side`; the reason names the port, the contract and the
  transition. A larger budget does not change it. (A search that runs out of states first has the code `limit.state_budget`, as with any contract.) The model does not follow everything that a client may still send once the broker is done with its message, so such a
  search can miss a run. A `violation` is reported as on any port. It is a run of this model, which can also leave out a send that the contract allows: a `deadlock` on such
  a port can be one where a real client goes on. `viz run` has the same model. The runtime is not changed by this rule. *What to do:*
  send the `Ack` when the work is done, as the last message of the conversation; and give a message that the client sends later a conversation of its own, on another port or under another key.
  (A `Nack` may lead to any state in which the client sends nothing, and an answer that is neither, before the `Ack`, is no hindrance.)
- Both apply to a `provides` port whose contract declares `key`, and need the messages `Ack` (and, for
  `dead_letter`, `Nack`) sent by the component. A program with them is checked by the 0.1 search.

| Real broker | Declaration |
|---|---|
| queue with at-least-once delivery and no order (SQS standard) | `order none` in the contract, `redeliver`, `dup N` |
| FIFO queue with deduplication (SQS FIFO) | `order fifo` per message group (the key), `redeliver` |
| partitioned log (Kafka) | `log on p`, with a reader that keeps the rules of "Logs" below. Not by itself: a common consumer hands over the next message of a key before the last one has its `Ack` |

A queue that lets a consumer hold several messages fits its row when each message has a key of its own, and a group of messages when the
consumer holds one of a group at a time. An adapter that holds back every key for one message can leave a component stuck that waits
for another key, though `viz check` finds no deadlock.

That the real broker behaves like its row is an assumption, which no proof covers. These are the duties of whoever
writes the adapter between the broker and the component. `viz check` lists them with `proved`, in `assumes`:

| `assumption` | What the adapter does |
|---|---|
| `broker_places` | it takes from the broker no more messages than the port has places for (`max`): with none free, it does not ask. Where the component opens conversations on the port itself, one can take the place that was free when the adapter asked: the message is refused and comes again |
| `one_state_per_key` | every delivery of a message meets the state that the deliveries before it left: several instances of the component share the state of a key, or a key always goes to the same one |
| `one_request_per_key` | while a request of a key has no answer, it sends nothing else of that key, and no request that it gave up arrives later |
| `answer_to_its_delivery` | it applies each answer to exactly the delivery that the answer names, by the receipt that the broker gave with that delivery, and to no other when the broker does not have that one any more |
| `one_id_per_message` | where the messages have ids, no two messages have the same one, and a message keeps its id at each delivery |
| `enqueue_identity` | where the broker gives each enqueue of a message an identity of its own, it hands that over with each delivery and each report |
| `dead_letter_reported` | with `dead_letter`: it reports each message that the broker gave up. `p~DeadLetter` is that report, and the runtime learns of it in no other way |
| `answer_in_time` | where a handler of a message of the port can send its `Ack`, and with `dedup` where any handler can, since the record gives that `Ack` again in the step that takes the next delivery: an `Ack` sent in the step that takes a delivery reaches the broker before that delivery's time ends. The time counts from the broker's send: hand-over, deferrals, step, commit, the wait behind an earlier message of its queue that has not settled, transport, retries and restarts. And the answer to one delivery does not end the time of another: the adapter names the delivery in each answer (its tag, receipt or lock token), and the broker does not take a late answer to an earlier delivery as the answer to the last. Each message that a step sends to the broker's port before its `Ack` costs a request that has to settle first, so send the `Ack` first where the contract allows it |
| `kept_until_answered` | this one is for whoever runs the broker: a message that it has delivered stays there until it takes the `Ack`, or has made the last delivery of `dead_letter`. It does not remove one before, for its age, for want of space, by a purge or, with no `dead_letter`, after a number of deliveries, unless no other message of its key follows. So the time that the queue keeps a message is longer than a message waits for its `Ack`, and a limit of deliveries is declared as `dead_letter`. Else a property that is proved can fail at the next message of the key: a worker that refused one job then has another, and no run of the model has that |

**The search.** Any number of refused messages may wait at the broker, so the search forgets what nothing else in the state can
tell of a waiting message, and a proof still holds for all of them ([f9-redelivery-proof.md](design/f9-redelivery-proof.md)). When
what it forgot led to a violation that no run has, it searches again and forgets nothing; `states` is then the number of both
searches. Two kinds of program may reach the limit of states instead of a result, whatever the limit (J2 and J3 of the note): one
that needs the second search and whose message on a port with `redeliver` has an instant or a value of a timeline, and a contract
in which the broker may send a message while the last answers of a conversation are on their way.

**In the runtime** the adapter that stands between the broker and the component does four things (section 9 of the same note; the headers
are those of `serveHttp` and `serveDurable`, the names in brackets those in process):

- *It delivers.* A message comes with its id, `Message-Id` (`id`), and the broker's count of its sends, from 1, `Delivery-Count` (`delivery`). Both are
  required on a port with `dead_letter`, 400 without them. `Enqueue-Id` (`enqueued`) is the broker's identity of this one enqueue, which differs when an operator sends an
  old message again: **hand it over wherever the broker has one.** With it, a smaller count of the same enqueue is a late request, answered as before; an enqueue that ended does not come back (200 `ignored`); and another enqueue is new work. Without it, a message that was given up, reported and comes again is taken as new work, on a port with `dup` as a copy; and one
  that the broker still holds for the runtime, and that comes with a smaller count, is answered as before and does not run, with the notice `message_not_run`: no dead letter is made from it. **On a port with `dedup`,** a message whose key had another one in between, with no `Ack` and no report of the first (a log that reads its batch again sends it so), is the same message when it comes again: while its record is there it is answered from it (`replayed`) and does not run twice. A new enqueue of it under the same id needs an `Enqueue-Id`, on both, that differs; without that it gets the old answer. The record has what the component sent in the step that took the message, and its `Ack` too where it sent that in a later step: a redelivery before that `Ack` is `replayed` with what there is, which can be nothing, and one after it with the `Ack`, which names the new delivery. `Delivery-Receipt` (`receipt`) is what the broker gave to answer this one delivery by: a receipt, a tag, a token. The runtime does not read it. **While a request of a key has no answer, the adapter sends nothing further of that key**: no later delivery, no next message and no report. An id that comes with
  another key, name or fields is a breach, and is taken as a new message. An instant and a value of a timeline are such fields, compared as they are on the wire: hand them over as they came, the same at each delivery. The answers are those of any message, and one more: 200 `ignored` with the reason
  `acknowledged`, for a message whose `Ack` the broker has taken, or that it does not have any more by its answer to a `Nack` (`unknown`) while an `Ack` that is on its way can be the reason: the adapter acknowledges it again. A 503 with the reason `acknowledgement` says that the message waits until the
  `Ack` of the one before it has settled.
- *It passes on the answers.* `Ack` and `Nack` name the delivery that they answer, in `Answers-Id`, `Answers-Delivery`, `Answers-Enqueue` and `Answers-Receipt` (`answers`), and `Answers-Stale` when the message was
  over already. The adapter applies them by the receipt, to that delivery and to no other, and says what the broker said: 200, it took it; 200 with `{"outcome": "unknown"}`, it does not have that
  message any more; 410, it has it and refuses the answer, for example since the lease was lost. In process these are `taken`, `unknown` and `lost` of `runtime.settle`. **Say `unknown` only where the broker does not have the message.** For an expired receipt of one that it still holds the answer is 410: after `unknown` the runtime can take the next sends for late ones and not run them, and the job is lost. **`lost` says that no try of the answer was taken, or will be:** never settle so an answer whose try ran out of time or whose connection broke, but send it again until the broker says one of the three. If the broker had taken that `Ack`, the runtime
  holds a message that is done for one that is still there, and the next message of the key can make a dead letter of it, which is false. The runtime cannot see an adapter that applies an answer to another message, which is then lost. So check yours: the same `Ack` sent twice has to give `unknown` the second time, and leave the next message of the key in its place; the `Nack` of delivery 1, sent again while delivery 2 is out, has to leave delivery 2 as it is (410, since the broker still has the message); and with a message sent again under its old id, the `Ack` of the first enqueue has to give `unknown`, and leave the second.
- *A message that is not an `Ack` or a `Nack` may come twice*, with the same `Message-Id`. Ignore the second one and say so with `copies`; else the runtime counts it, and tells a breach where it comes before a later message of its step.
- *Before a version adds `redeliver` to a port that is in use, let its queue to the broker run empty.* What an earlier version left there goes to the adapter as it was written: the messages of one step in one request (`POST {base}/v0/{entity}/{port}`), and an answer in it has no `Answers-*`. An adapter that cannot wait for that takes such a request in one commit, or refuses all of it.
- *Before the `dead_letter`, the `dup`, the `loss` or the order of such a port changes, let the broker's queue run empty.* The state that a program takes over (`runtime.importInstance`) can have messages that the broker sent under the old declaration, and the runtime judges what comes by the new one. So the host can be told a breach that the broker did not make.
- *It reports what ended without an `Ack`*: `POST {base}/v0/{entity}/{port}/{Msg}/~DeadLetter` (`deadLetter`) with the headers and the body of the delivery. `Reason` is `limit` (it was given up
  after its N sends, also when the header is not there), `expired`, `purged` or `rejected`. With `limit` the event `p~DeadLetter` goes to the monitors, to the goals and to the
  trace, and the answer is 200 `dead_letter`. When it breaks a property the report is stored all the same, since the broker's message is gone: the answer has the names in `violated`, `onViolation` is told (in the durable mode at least once, with the same `id` each time, as a breach is), or without it `onNotice`, or the standard error, and
  the property does not count that event. With another reason the message is forgotten, with a breach, and the answer is 200 `ended`. A repeated report is 200 `ignored`.
  When the next message of the key comes before the report of one that had its last send, the runtime makes the event then, and answers the report with `ignored`; the sends that did not come are taken off the port's `loss`, and past it the next message is a breach. (With a `dup` and no order some of them can still be on their way: the report counts those, and the next message only the ones that the `dup` explains no more.) It does the same for a message whose `Ack` settled as `unknown`, where the next message
  shows that the broker gave it up: the contract lets the broker send nothing after the `Ack` until the component sends more, and lets it send that one at the start. That is only on a queue in order with no `loss`, no `dup` and no timeout of the broker's side, where every send of the message came, its `Ack` was not sent in the step that took a delivery of it, and nothing else can have moved the broker ([f9-redelivery-proof.md](design/f9-redelivery-proof.md), 9.4).
  The event is in the answer to the next message (`inferred`). If the step of that message throws, or is refused for a violation, the notice `dead_letter_inferred` tells of the event too. So it does where the answer leaves `inferred` out, as it leaves out every event with `authenticate` or `cors`, or with a read on a port.
  If you purge a queue by hand, or messages expire, report each removed message with its reason before the next message of its key where you can. (The report tells the runtime what happened. It does not put the run into the model, in which
  a broker keeps a message that it delivered until the `Ack` or the last delivery: a property that is proved can fail at the next message of the key, `kept_until_answered` in the table above.) If the next one comes first, the runtime can take the removed message for one that was given up: the event `p~DeadLetter` is made, no notice says that it was a purge, and the report `purged` that comes later is `ignored`. That happens after a last `Nack` or with no `Ack`, or where a later step sent the `Ack`.
- *It asks for no more messages than there are places*: `GET {base}/v0/{entity}/{port}/~places` (`places`) gives `{"places", "at"}`, and each answer to a delivery and each message to the broker
  has the same two in the header `Places: 3; at=812`. The pair with the greatest `at` counts. The adapter subtracts the messages that it asked for and has no answer about. One adapter for
  each port of an instance.

What a proof assumes of the broker, and what a delivery shows to be false, is a breach (`onBreach`): more sends that never arrived than `loss` allows, a message sent again though
its `Ack` was taken, another message of a key while the broker holds one, a message without a free place, a send after the N-th, an `Ack` that was refused though the step sent it that took the delivery, an `Ack` of the last delivery that was taken though the `Nack` of that same delivery was refused, one id for two messages.
One names an assumption, and not the broker: `answer_in_time`, for a message whose `Ack` was made in the step that took a delivery of it, and that the broker sent again after that, or gave up. A proof assumes that such an `Ack` reaches the broker before that delivery's time ends, counted from the broker's send: hand-over, deferrals, step, commit, the wait behind an earlier message of its queue that has not settled, transport, retries and restarts. Give each
delivery a longer time at the broker, or make the way shorter. It is told at the first delivery that comes after that `Ack`, once for a message, where the deliveries have their count, also on a port without `dead_letter`; and at the dead letter. **With a `loss` on the port** the `Ack` may have been lost, so each such delivery or dead letter takes one off the `loss`, and the breach is told where none is left. The usual case: `dead_letter 2` and `loss 1`, and a handler that sends its `Ack` at once. The broker refuses the first `Ack`. The lease on delivery 2 ends while the second `Ack` is on its way, so the broker gives the message up, reports it, and answers that `Ack` with 410. `never p~DeadLetter` is proved, and the report breaks it: the breach comes with the answer to the report, and the 410 tells nothing more. What to do: give each delivery a longer time at the broker, or declare the `loss` that the broker has (`loss any`, if it has no limit), and check the program again. When the broker says later that it took an `Ack` that was counted so, it took it late, and that is the breach too. It is told only where nothing else explains it: no `dup` on the port, no `Nack` of that delivery that the broker can have taken first, if it was the last one, and, for an id that was over once, a report with `Enqueue-Id`. For an `Ack` of a later step there is the delivery or the dead letter, and no breach: a proof has those runs.

The runtime remembers the last 256 messages of a port that ended with an `Ack`, and as many that ended without one. A proof supposes that no send and no report of an older one comes: its job would run again, or its dead letter be told again. It supposes also that the report of a message of which no send came is made
before the next message of its key comes; a later one is told where it comes, in an order that the model does not have, and with the notice `dead_letter_out_of_order`.

What a sound broker can do, and the runtime cannot decide, is a notice (`onNotice`, or the standard error where the host has none), with its key and id. In the durable mode it is stored with the step and told at least once. `message_not_run`: a message whose `Ack` may have reached the broker came again and did not run; it is a late send, or one that an operator sent
again, and then the operator's second run does not take place. The same notice comes for a message that the broker gave up and that comes again before its report, and for one that is held and comes with a smaller count than the last: report it first, or give `Enqueue-Id`. A notice is told each time that its case arises, and may be told of one message more than once: the runtime cannot be certain that a request is one of before. `message_run_as_copy`: on a port with `dup`, a message that had been given up ran as a copy. `dead_letter_after_ack`: a report, after the next message of the key, of a message whose `Ack` may have reached the broker; no event is made, and the notice has the fields. `dead_letter_out_of_order`: a report of a message of which no delivery came, while another one of the same key has not ended for the runtime; the event is made at once, so it is told in the middle of that one. `dead_letter_inferred`: the event was made at a delivery whose own step threw or was refused, so no answer has it, or one that a retry does not get again; or at one whose answer has no events. `dead_letter_again`: a second report of a message, which can be of a new enqueue of which no send made a step. `acknowledged_dead`: a report of a message whose `Ack` was taken, which can be of an enqueue before that one; with the `Enqueue-Id` of the one that was acknowledged it is a breach. Where the request has an `Enqueue-Id`, and what the runtime knows of the message has one too, `message_not_run`, `message_run_as_copy`, `dead_letter_again` and `acknowledged_dead` do not arise. (An adapter that starts to give it on a store in use still gets them, for the messages from before.) A breach has the key and the id in its identity, and not the enqueue: one that was told before under the same identity is told as a notice, with its text, since it can be of another enqueue.

`viz check --brokers native` asks for the native search of brokers (0.2, [item3-proof.md](design/item3-proof.md)): two
reductions of the search, each allowed on a port only under conditions the checker tests before it searches, and reported
in `search` (see "Checker output"). This version has the first, B; a port that fails NB is searched by the semantics
above (`"searched_by": "reference"`). With B the search stores one state for all the orders of the port's conversations:
the result is the same, with fewer states and transitions. Of several violations that can be met first at the same depth, each mode reports
the one its order meets first, so the violation, and the length of its counterexample by one step, may differ. Every
counterexample is a run of the semantics above, which `viz run` replays.
- **NB**, for the reduction B (the conversations of the port without their order): the contract has no timeout, and no
  message of it carries an instant or a timeline value; the component is written in the language; and a program with
  time (timers, timeouts, instants or date clocks) is not searched with `--accelerate`.
- **bound**, which no program can be tested for before its search: a state whose conversations hold each other's keys, or
  share their values in cycles, may have too many orders to compare (more than 120). The search then starts again without
  the reduction, and says so in `failed`; the result is the reference's.
- **NB and c1 to c5**, for the reduction C (the broker takes a reply in the step that sends it):
  - c1: the contract is `Deliver`, up to its name, the name of its key, the name and fields of `Job`, the names of the
    types, and `queue`;
  - c2: no `loss`, `dup` or `reorder` budget above 0 covers the port, and the contract is not `order none`;
  - c3: every send on the port is in a handler of a message of the port, to that handler's own conversation: `send
    p[m]!…` with `m` the name the handler binds to the key (on a port keyed by the instance of a `per` component, the
    send has no key);
  - c4: the program has no time: no `time`, timer, timeout, instant, timeline or date clock;
  - c5: no `pure` external has an argument of an opaque or ordered type.

### Logs (0.2)

A log keeps the messages of a key in their order, also once they are read. `log on p`, in `faults`, says that the peer of p is one. It
is one word for both sides: on a port that the component provides, it reads the log, and on one that it requires, it appends to it.
The contracts are in `std/log.viz`, shipped with the package.

```
service Copy {
  provides jobs: Entries
  requires out: Append
  faults { log on jobs, log on out }
  property one_for_an_ack: per jobs!Ack: at_most 1 out!Entry
}
component Map for Copy per m: MsgKey {
  on jobs?Entry(b) { send out[m]!Entry(b)  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}
```

Which log it is, how long it keeps a message, and what it does when it is full are in the binding of the port, and not in the program.

**Where the component reads.** The model is that of `redeliver on p`, with no change: one message of a key at a time, again until
the broker takes its `Ack`. The verdict, the numbers of states and transitions, and the counterexample are the same as with `redeliver` in
its place, so all that "Brokers" says of `redeliver` holds. Beside it:

- `redeliver`, `dead_letter` and `dedup` on the port, and `order none` in its contract, are errors (`type.log_excludes`). A log counts
  no deliveries and gives nothing up; it has an order; and it knows which message of a key had its `Ack` last. For a message that fails
  each time, send the `Ack` and append the message to a log of its own. `loss`, `dup` and `reorder` are allowed, as with `redeliver`.
- **`Truncated`.** A message with this name in the contract says: *there were messages of this key here that you will not get*. The
  log puts it in their place. It is a message like any other, with a handler, an `Ack` and, where the contract has it, a `Nack`, so
  the component can act on it: start again, ask elsewhere, or mark its state. `viz check` lets it come at every place where a message
  can. It has no fields, the log sends it (`?`), and the initial state takes it; else it is the error `type.log_truncated`. A port whose
  contract does not have it is for a log that removes no message before it is read.
- **A value that is right for a time only.** An instant, and a date or a value of a timeline with a window, can be over before the log
  hands the message over. So a message with one needs `Truncated` in the contract, which then comes in its place. And the component's
  part of a conversation has to end with an `Ack` and with nothing else: no `Nack` that leads to the start or to an end, no timeout of
  the contract, and no message of the client. After any of these the same message comes again, when its time can be over, and its key
  would stop for ever. Else it is the error `type.log_window`. To try again later, keep the message and start a timer.
  - The `Ack` then comes in a later step than the message. VIZ's own log does not send a message again while the component has it. The reader of
    a log of somebody else does so after a time, and each delivery is rejected once the window has ended. If that reader takes the
    `Ack` for one to an earlier delivery, it settles it as `lost`, and the key stops for ever. Nothing tells it: the host sees no breach, and
    the reader `rejected` alone. `viz check` warns of such a program (`warning.window_ack_later`), and no verdict changes. It reads the
    statements and not their conditions, so it can warn of a program that never does this.
  - What helps is a rule of the reader: a delivery that was rejected is none (below, "A log of somebody else"). To wait longer than the component
    takes saves most of these deliveries, and does not replace the rule. In the component the `Ack` in the step that takes the message
    helps, but the next message of the key can then come before the work on this one is done.

**Where the component appends.**

- What a step sends on the port is in the log with that step, in the order of the sends. No queue has it, so there is no `queue_full` on
  the port, and no state in which it is on its way. The log gives no answer: the contract has the appended messages alone. A message of
  the peer, a timeout, a request clause, a read, and the name `Truncated` are errors (`type.log_append_contract`).
- `loss`, `dup` and `reorder` with `on` that port, and `order none` in its contract, are errors (`type.log_excludes`), and `redeliver` is
  `type.broker_port_not_provided`. The same faults without `on` do not reach it.
- Send what a message leads to and its `Ack` in one step. A component that appends in one step and sends the `Ack` in a later one can append
  twice for one message, and `viz check` proves it where no property says otherwise: the log gives the message again in between.
- A conversation that is back at the start of the contract, or at an end, is over in the send itself, and takes no place. So `max` may
  be left out where every message leads there, as in `Append`. And the next message of the key begins the next conversation, also in the
  same step; on a port without the word it is `send_outside_protocol` there. Where a state lies between, as in `Open ? Head -> In`, `In ? Line -> In`,
  `In ? End -> Open`, `max N` says how many of these can be open, and one more is `too_many_conversations`.
- A log that has no room for what a step appends holds the step back. That is a delay, as a store without room is, and not a part of
  the model. What is proved of a time does not hold meanwhile: where the step of a timer is held back, a `within` can be broken and the timer
  be later than its lag. The runtime tells both.
- **One writer for each key.** `viz check` looks at one instance. Two instances of a `per` component, or two services, that append to the same key
  of a log come in any order between each other: `Head`, `Head`, `End`, `End`, which the contract does not allow, and the reader of that log
  gets it so. Where a state lies between, append under the key of the instance (`out[m]` in a component `per m`), or let one component
  without `per` do it. Where every message leads back to the start, as in `Append`, any order is allowed.
- **In process, an append can be missing.** `output` is called after the step has committed. If it throws on an append, the step stands, and its
  other messages still go out, the `Ack` too. The call throws the first such error at its end, and each further one is on standard error, with the id
  of its message ("A function of the host that fails"). So let the host's `output` keep each append until the log has it, append it again, and hand
  the `Ack` of the step on only then.
- An instance that was exported by a program without the word can have messages on the queue of the port. Nothing would settle them, so
  `importInstance` refuses it (`runtime.log_unsettled`): settle them in that program, and export it again.
- For a log of somebody else that can refuse a message later, the contract with an answer is the right one (`Publish` of
  `std/broker.viz`), without this word.

**What a proof assumes.** The binding is not in the program, so `assumes` has the rows of a broker for a port that reads, whatever log it is
bound to, and these after them:

| `assumption` | What it says | What rests on it |
|---|---|---|
| `log_in_order` | The reader of the log hands over the messages of a key in their order, each one that fits the contract, and the next only after the `Ack` of the one before. A message that the component has had is kept until its `Ack`, also when the log removes it, and nothing else of its key comes before: after a `Nack`, a deferral, a restart, a change of reader, or a time without an `Ack`, it is that message that comes again. An answer counts only for the last delivery that the component has had: once it has had a message again, an answer to an earlier delivery changes nothing, and settles as `lost`. A delivery that was rejected or deferred is none | **the verdict**, as on the rows of a broker. A reader that puts `Truncated` in the place of a message that the component had and refused can break a property that is proved |
| `log_gap_told` | The reader passes no message over, takes none as done without its `Ack`, and lets no key wait for another, except for a place at the port (`max`) or for room in a log. Where messages of a key are missing, or one cannot be taken, it hands over `Truncated` in their place: one for all that are missing by then, no message in two of them, and only for messages that the component has not had | nothing that is proved. Without it a message can be missing, come twice or wait for ever, and no property of the component can say so |
| `append_taken` | The log takes each message that the component sends, once, and those of a key in their order. Until then there is room for what waits: the proof looks for no failure that only the wait makes. There are three: a full queue (`queue_full`), conversations that are over and hold a place of `max` until they are taken (`too_many_conversations`), and a message that begins a key's next conversation in the step in which the last one ended (`send_outside_protocol`) | only what is proved of a time: while there is no room the step that appends waits, so a `within` can be broken and a timer be later than its lag, which the runtime tells. Without it a message can also be missing or come twice |

**What runs a program with `log`.** `viz check`, `viz run` and `viz gen` take it, and so does `new Runtime`, in process. What a step appends
comes to `output` with the other messages of the step, in the order of the sends. It is on no queue, so it needs no `settle`: to put it into the
log, once and in order, is the host's part (`append_taken`). `serveHttp` serves a port that reads, as it serves one with `redeliver`, and refuses
a program that appends: a message that it sends to a peer can be lost after the step. `serveFolder` serves both, with VIZ's own log in the
folder that has the state ([Components and logs in one folder](#components-and-logs-in-one-folder)). `serveDurable` has no log, and refuses each
program with `log` (`runtime.log_unsupported`). `viz openapi` describes a program as `serveHttp` or `serveDurable` serves it, and has no
description of one that `serveFolder` alone serves (`gen.openapi_not_served`). `viz check --engine bdd` refuses each one with `log` too, as it does each port with a key (`type.outside_e4`).

VIZ's own log (`serveFolder`) is made to keep all three by itself, since it is in the store of the component: the
message that is read, what the step makes of the state, its `Ack` and its appends are in one commit. A log of VIZ in another store is not there
yet (`runtime.log_form`, `other_store`). With a log of somebody else the three are the duties of whoever connects it.

**A log of somebody else** (Kafka, for example). `log on p` is right for it with a reader that keeps the rows above. A common consumer
does not: it hands over the next message of a key before the last one has its `Ack`, and a proof says nothing of that. That these rules are
enough for `log_in_order` is argued and searched on small logs, and not proved (docs/design/log-proof.md, section 9). What the reader
does, for each key:

- It waits for the `Ack` before it hands over the next message, and it has one request of a key on its way at a time, also after a restart
  and when a partition goes to another reader. The new reader does not see the requests of the old one, so it waits for longer than a
  request and its answer can take.
- After a `Nack`, a deferral (503), a restart, and a time without an `Ack`, it goes back to the first message of the key without an `Ack` and
  hands that one over again. Without the time, a message that was taken and never answered would not come again, since nothing else asks for it.
- It looks at the delivery that each answer names. Once the component has had a message again, it says `lost` to an answer for an earlier delivery, and
  does not count it. **A delivery that was rejected or deferred is none**: the runtime rejects each one while the component works on the message, and each
  one after its window. A reader that counts them says `lost` to the only `Ack` there is. Then work that takes longer than the
  reader waits may never be done, and with a window the key stops for ever. It keeps the number of the last delivery that the component has had over a restart
  too, and settles no answer before it knows what became of the delivery that it sent last.
- It commits an offset only when every message before it has its `Ack`, or was answered `ignored`. Of the messages with an `Ack` that come
  again after a restart the runtime knows the last 256 of the port by their id (200 `ignored`). An older one runs again, and nothing tells it.
- One key does not stop another. A partition that stops whole is right only where it has one key.
- The id of a message is made of the topic's own identity, the partition and the offset. A topic that is made again under the same name has
  another identity.
- **It keeps a message that the component has had, with its body, until its `Ack`,** in a place of its own that outlives the reader: the
  topic's retention or compaction can remove it meanwhile, and a reader that starts again has to know that the component has had it. A held
  message whose body is gone is a run that is not in the model. The runtime tells it as a breach: `message_replaced` when another message
  of the key comes in its place, `message_dropped` when its end is reported.
- It tells a gap only for messages that the component has not had. It knows that offsets of a *partition* are missing, and not of which
  keys. So it says `Truncated` to each key before the key's first message after the gap, and it remembers for each gap which keys it has told, over a
  restart too. (If it tells one twice, nothing that is proved breaks.)
- It looks at the window of a message before it hands it over. One that is over, of a message that the component has not had, is a gap: handed
  over, it would be rejected each time. So is a message that the contract does not take.

### Durable services (0.1)

`service S durable { … }` declares that the service runs on a durable backend, where a crash is a delay plus a
duplicate: the handler's effects commit as one transaction, the outbox may be published again, and the input may come
again. The profile to check it with is `dup` on every port, `dedup` on every `provides` port, and `idempotent`
messages on every `requires` contract whose provider guarantees them. `durable` changes no semantics: `viz check`
adds `warnings`, one per part of the profile the service lacks.

## Properties

| Form | Meaning |
|---|---|
| `never E` | E never happens |
| `at_most N E` | E happens at most N times in the whole trace |
| `A precedes B` | the first B needs an A before it (only the first B is checked) |
| `A precedes each B` | each B needs an A after the previous B |
| `after A never B` | after the first A, never B again |
| `per S: at_most N E` | at most N times E between one S and the next S (the count restarts at each S) |
| `after S until T: never E` | E does not happen between an S and the next T; it applies again at each S. Also `at_most N E` |
| `after A respond B` | after A, the component reaches B without waiting for a new message from a client |
| `always T1 cmp T2` | after every event, a comparison of amounts holds (0.1; see "Amounts") |
| `B only if C` | in every step where B happens, a C happened earlier in the same step (0.1; see "Outcomes of externals") |

- **Alternatives:** `A or B` in any position: `acq1?Approved or acq2?Approved precedes each cli!Authorized`.
- **Outcomes of externals** (0.1, F7): a call to an external predicate during a handler is the event
  `p(args) is true` or `p(args) is false`, written with one name or `_` per argument:

  ```
  external allowed(u: User, r: Res): bool
  property guarded: up!Release(r) only if allowed(_, r) is true
  property strict: after allowed(_, _) is false never up!Release
  ```

  - An outcome event fits in any position of a property where an event fits. Within a step it comes in the order
    of the handler: a call made before a send comes before that send's event. A goal does not take one.
  - `B only if C`: in every step where B happens, a C happened earlier in the same step, with the same values for
    the names that B and C both bind (a name bound by one of them only matches any value). A C of an earlier step
    does not count, and nothing is kept between steps. With alternatives, `B1 or B2 only if C1 or C2` means that
    B1 or B2 implies C1 or C2 for every value of the names: each alternative of B that an event matches must find
    a C, and a C counts with the values of each alternative it matches. The names of a `p(…) is v` event bind the arguments of the
    call; they can be bound in `only if`, `precedes each`, `respond` and the amounts of `always`, and are `_`
    elsewhere. An argument that is a date or an ordered value cannot be bound in 0.1.
  - A program with an outcome event or `only if` is checked by the 0.1 search (see "What the checker explores with
    keys"); the arguments of a call it binds are compared as values of the state, never renamed apart.
- **Amounts** (0.1, F4): `always T1 cmp T2`, with `cmp` one of `== != < <= > >=`, compares two terms after every
  event:

  ```
  property cap: for each k: always sum(cli[k]!Refunded(a): a) bound 100 <= sum(cli[k]!Captured(c): c) bound 100
  property few: always 2 * count(cli!Accepted) bound 50 <= sum(cli!Accepted(a): a) bound 100 + 3
  property up: always last(cli!Ok(x): x) >= first(cli!Ok(x): x)
  ```

  - A term is an integer, `T + T`, `T - T`, a constant times a term (`2 * T`), or an amount of an event `E` (one
    event or alternatives `E1 or E2`): `count(E)`, the number of E so far; `sum(E: x)`, the sum of the field
    bound to `x`; `first(E: x)` and `last(E: x)`, the value of `x` in the first and in the latest E, none until
    the first E. The field of `x` is an integer.
  - `count` and `sum` declare `bound N` (N at least 0). An amount outside `-N..N` breaks the property: the
    violation is `property`. Its detail contains `bound_exceeded: ` with the amount, its value and its range, and
    the `message` of `viz run` and of the runtime begins with that same text. The bound is part of what the property states: the checker keeps the
    amounts in the state, and the bound is what keeps them finite (a closed conversation is forgotten and its key
    may open again, so the protocol alone does not bound them). `first` and `last` may declare a bound too.
  - A comparison that reads a `first` or `last` that is still none is not judged. Without such a term, the
    comparison is judged after every event, so `always count(cli?Put) bound 9 == count(cli!Ok) bound 9` fails
    between a `Put` and its `Ok`.
  - Arithmetic on terms is exact (see "Arithmetic").
  - With `for each k:`, an amount of an event written `port[k]` counts only the events of the conversation `k`.
- **Bound values:** `cli?Login(c) precedes each cred!Verify(c)`. The field of `Verify` must be equal to the
  field of the last `Login`. Names bind fields by position; `_` skips a field, and a name appears at most once in an
  event. A name binds values of one type, as in a handler: an `opaque`, `ordered` or `date …` written in place
  (`x: ordered`) is a type of its own, so fields that share a value name one declared type; an `enum` written in place
  with the values of another is that enum, and integers are one type, whatever their ranges. Only in
  `precedes each`, `respond`, and the amounts of `always`. In an event that is both A and B, B is checked before A
  re-arms.
- **`respond`** is checked with the clients quiet: no new message arrives on a `provides` port, while the
  messages in flight and the providers' responses go on. If nothing else can happen and B has not come,
  the violation is `obligation`.
- In a scoped property (`per S:` and `after S until T:`), the scope moves first and the body is judged
  after it, on the same event.

## Component

```
component PaymentImpl for Payments {
  var phase: enum { New, Pending, Ok } = New
  var v: Qty = 0
  on cli?Authorize(amount) {             // parameters by position, in field order
    if balance_ok(amount) and phase == New {
      v = amount
      phase = Pending
      send acq!Authorize(amount)
    } else {
      send cli!Declined
    }
  }
  on acq?Approved { phase = Ok  send cli!Authorized }
}
```

Statements: `x = expr`, `send port!Msg(args)`, `if cond { } else if cond { } else { }`.
The parameters of a handler have distinct names, as do those of an external (`_` is a name here, not a skipped field).
`;` is optional. Expressions: integers, `true`, `false`, `none`, variables, parameters, enum values,
`+ - * / %`, `min`, `max`, `abs`, `round_div` (see "Arithmetic"), `== != < <= > >=`, `and or not`, calls to
externals, parentheses. There is no `&&`, `||` or `!` in expressions, and there are no user-defined
functions. `int` always takes a range. The service's types are
available in the component. Assigning or sending an integer outside its range is a runtime error.
A variable without an initial value starts at the lowest value of its range, `false`, the first enum
value, or `none`.

## Keys, conversations and instances (0.1)

A contract may declare a **key**: each value of the key is its own **conversation**, a separate run of the
protocol with its own queues.

```
type Order = opaque
contract Shop {
  key order: Order                       // one conversation per order
  message Open(v: V)
  message Done
  protocol { initial Idle  Idle ? Open -> Busy  Busy ! Done -> Idle }
}
contract Check {
  key exchange                           // one conversation at a time, its key hidden
  message Ask
  message Yes
  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Yes -> Done }
}
service Orders {
  provides cli: Shop max 2 dedup         // at most 2 conversations open at once; copies answered from a record
  requires risk: Check
  property refusals: at_most 1 cli~Refused
  property same: for each k: first cli[k]?Open(v) precedes each risk!Ask(v)
}
```

- **Keys are opaque.** The key's type must be `opaque`. A keyed port shows each conversation as `port[key]`:
  in events (`cli[#1]?Open`), in handlers (`on cli[c]?Open(v) { … }`, which binds the key as `c`) and in
  sends (`send cli[c]!Done`, required on a keyed port).
- **`max N`** is required on a keyed port and limits the conversations the component takes part in at
  once. A conversation counts from the first message the component receives or sends in it until the
  component's protocol state in it is final (a state with no transition out), which is seen at the end of a
  step: the conversation that a handler's message ends still counts while that handler runs. A conversation with nothing
  in flight whose component state is final closes and is forgotten: the key can then open a new one.
  - A peer's opening beyond `max` is **refused** by the runtime when it is delivered: the handler does not
    run, the sender gets an explicit refusal, and the event `port~Refused` happens. `~Refused` is the one
    `~` event and is valid only on a port with `max`.
  - A send of the component that would open a conversation beyond `max` is the violation
    `too_many_conversations`.
- **`key exchange`**: one conversation at a time, whose key is not visible (`risk!Ask`, `on risk?Yes`). It
  closes when its component state is final. On a `requires` port the runtime gives each exchange an id; a
  reply with the id of a closed exchange is stale and is discarded, also while no exchange is open. A reply with no id,
  as a VIZ service sends it, is read in the exchange that is open. The messages of all its exchanges are one queue: the
  first of an exchange is sent once the last of the one before it is settled.
- **`per k: K`** after `component C for S` makes one instance of the component per value of `K`, created
  on its first message. Every `provides` port must be keyed by `K`; on those ports the instance key is
  implicit (`on cli?Open`, `send cli!Done`) and readable as `k`. Properties are per instance. The checker
  checks one instance, whose key is `#1`; instances share nothing, so one instance's verdict is every
  instance's (see "Cutoff" below). A value of `K` is the name of an instance: it must not be personal data ("Routing", in
  "Generating code and running it").
- **`key fresh k: K`** (0.2), in a contract with request clauses, says that a key is used by one conversation only: once a
  conversation closed, no other opens with its key ("Requests, reads and senders"). `fresh` is a word of the language only
  there, before a name: `key fresh: K` is a key named `fresh`.
- **`new`** is a value of an opaque type never seen before: `lease = new`. Comparing with `new` is an error
  (it is always different); assign it first. In the checker, `new` is the smallest `#n` that appears
  nowhere in the state before the step (variables, monitors, keys, messages in flight, records), and that no `new` of the
  same step made before it. So it differs from every value that the handler holds: the fields, the sender and the key of the
  message it handles are in that state, and so is the key of a conversation that its timeout closes
  (docs/design/item5-proof.md, Lemma 11). The runtime uses `#` and a random UUID, or the values that the host gives, which must be
  as new (`fresh` in "Generating code and running it").
- **`dedup`** on a `provides` port: the runtime records, for each message its handler handles on that port, the
  replies the handler sent on that port and conversation. A copy of a handled message does not run the handler: the
  recorded replies are sent again, with the message ids they were first sent with, so that a receiver can tell
  them for copies (outcome `replayed`). On a port with `redeliver`, a record that has no `Ack` also takes the `Ack` that a later step sends
  for the message while the broker has it (docs/design/f9-redelivery-proof.md, rule 12). So it never has more than one from later steps, and none where
  the step that handled the message sent one.
  - **Which message is a copy.** In the checker and `viz run`, a copy is the network's or the client's (rules 7 and
    8), and its record lasts while a copy of its message can still arrive, also after its conversation closed. In
    the runtime, a message is a copy when it carries the message id of one received earlier on the same port of the
    same instance (the `id` option of `receive`; the `Message-Id` header in the HTTP adapter). It is replayed when a
    record exists for the same port, conversation and id. It is not run when its record has gone (since 0.2.0; next point). When there never
    was one, since the first was rejected or refused, it is delivered like any message (rule 3), and runs the handler if its protocol state allows it.
  - **The runtime's records.** One per message the handler handled (replayed, rejected and discarded messages add
    none). Since 0.2.0 the runtime keeps, in memory or in the folder:
    - while a conversation lives, the record of its client's last message, and of a broker's unacknowledged message;
    - while a conversation lives, and where the port has a `dup` budget, the newest `queue` + `dup` - 1 + `reorder` records of it (each budget the sum of those that cover the port). With `queue 4`, `dup 1` and no `reorder` these are 4.
      No copy comes further behind its message than that, as long as the network and the client stay within the contract and the budgets ([proof](design/durable-l0.md), Lemma D2);
    - of the others, the last 64 of each port, or as many as `retention.records` says (`recordHorizon` of `serveDurable`).

    So a copy that the semantics answers is answered by the runtime, but for two kinds, which can come later than any number says: a copy in a conversation that has closed, and a copy under `order none`. If 64 newer ones of the others came since, its record has gone.
    Such a copy **is not run**, and neither is one that comes later than the budgets allow: the step throws a `StepError`, nothing changes, and `onBreach` is told `a copy of '<id>' on '<port>', whose dedup record left the retention (<n> records): not run (Q10)`. Over HTTP
    the answer is 500 `runtime.recorded_not_run`. Where such copies can come, give a larger `retention.records`. On a port with `redeliver` the runtime looks first at what it knows of the message's end: one whose `Ack` the broker has taken, or may have, is `ignored` with the reason `acknowledged`, also where its record has gone.
  - **Copies that run all the same.** A copy is a new message, and runs its handler with no breach, in three cases: its id is no longer among the last `retention.ids` ids of its port (without `retention` every id is kept; `serveDurable`: `idHorizon`); it comes after the restart of a runtime that
    keeps its state in memory (`Runtime`, `serveHttp`); or it comes in another conversation than its original (`serveDurable` does not run that one, and tells a breach).
  - **Before 0.2.0** a runtime kept the last 64 records of each port and no other, and a copy without a record ran its handler, with no breach.
  - **Window.** A copy whose instants arrive late is still replayed from its record. A timeline value, though, is checked
    against its window before the record is looked up: a copy with one outside its window is rejected (outcome
    `rejected`, reason `window`), not replayed.
  - **The sender's part.** The original and every copy carry the same id and the same conversation key, and each
    distinct message an id of its own (the runtime's own outgoing ids carry a random prefix per start, so they do
    not repeat after a restart): a new message whose id and conversation match a record is answered with the
    earlier replies, and its handler does not run. A message without an id is neither recorded nor recognized.
  See [limitations](limitations.md).
- **`for each k:`** before a property makes one copy of it per key value: `port[k]` events count only for
  that key, events written without a key count for every key. The key's type is that of the ports written
  `port[k]`. In a `per` component, `for each` over the instance key is not allowed (properties are already
  per instance). Over another type it is allowed, and it is for each value within one instance: with
  `for each c: at_most 1 pay[c]!Charge` in a component `per o: Order`, no order charges a card twice, and two orders may each
  charge the same card once.
- **`first`** before the first event of `precedes each`: `first A(v) precedes each B(v)` keeps the values of
  the first A; a later A does not re-arm the monitor.
- **A `for each` in a `per` component is not a rule on all the instances.** `for each c: at_most 1 pay[c]!Charge`, in a component
  `per o: Order`, says that no order charges a card twice; two orders with one card may charge it once each. `viz check` warns of such a
  property (`warning.for_each_in_one_instance`), and no verdict changes. It warns where two instances that each keep the property can
  break it together, and can have the same value:
  - There is no warning for `never E`, `A precedes B`, `first A precedes each B` and `A respond B` that compare no value,
    `B only if C`, and `always` on the `first`, or on the `last`, of the same events: what each instance keeps, all keep together.
  - There is none for a value that the component makes itself with `new`, if no message that it receives has a field or a sender
    of that type and no peer opens a conversation with it: no two instances have the same one.
  - For a rule on all of them, make the value the instance key, or keep the instances in a `map` of one component.
- **What a proof assumes of a peer.** With `proved` for a `per` component that requires a port, `assumes` has the row
  `instances_apart_at_peer`, with each such port: its peer keeps the conversations of two instances apart, also where both use the
  same key, or the port has no key or a hidden one. The checker has one instance, and a peer for it alone. The HTTP adapters name the
  instance in the path of each request, so a peer that looks at the key alone, or has one conversation for all, is not the one
  that was checked. A port that appends to a log is none of these: the log gives nothing back, and what two instances write there under one
  key is for its readers ("One writer for each key" in "Logs"). A component without `per` that runs under several names needs the same of its peers; `viz check` does not
  see that it does, so no row says it.
- Goals are reached in any conversation, and are written without a key.

### What the checker explores with keys

A program that uses any of these forms is checked by the step function (`src/run/step.ts`) with
breadth-first search (`src/check/keyed.ts`):

- The peer of a keyed port may open a conversation with any key: one already in the state, or one new
  value. Opaque values are renamed into a canonical form (`#1`, `#2`, … by first appearance), so keys
  chosen forever still give a finite search. Integers are not renamed: every value of the range is sent.
- Each keyed port has at most `max + 1` conversations in the state at once: the open ones and one opening
  that may be refused. A `key exchange` port and a port keyed by the instance key have one.
- With `key fresh`, the state also has the used keys, each while its value is somewhere else in the state (a variable, a
  monitor, a message, another conversation, an answer of a pure external that is remembered). The peer opens none of
  them. A used key that is nowhere else is forgotten: nothing of the program could tell it from a new value, so the
  search stays finite and its verdict is the one with every key remembered (docs/design/item9-proof.md, 6.12).
- A `for each k:` monitor decides to watch a key when a new value of the key's type enters the state (a
  peer's key or field, or `new`); the checker tries both choices. One watched key stands for all of them.
- `act` gains `key` on a keyed port (`{"type": "env_send", "port": "cli", "key": "#1", "msg": "Open",
  "values": […]}`), and `watch`, the list of `for each` choices of a step when it has one that is true.
- The counterexample's `protocol` lists the component's state in each conversation it takes part in
  (`"cli[#1]": "Busy"`); `in_flight` names queues as `'cli[#1]'`.
- **Cutoff.** For a `per` component the verdict of one instance is the verdict of any number of them: the
  instances share no variable and no queue, and a property is per instance. They may share the clock, the counters of
  timelines, the fault budgets and the function behind a `pure` external, and the verdict is the same. This asks
  one thing of the peer of each `requires` port: it keeps the conversations of two instances apart, also where both use the
  same key or the port has no key. The HTTP adapter gives it the entity in the path of each request, and the peer must use it.
  The proof is [docs/design/cutoff-proof.md](design/cutoff-proof.md) (H3 is the peer). Two differential tests (`test/differential/run-keyed.ts` and
  `test/differential/run-instances.ts`) check the checker's verdict against 1, 2 and 3 instances on random programs, and
  `test/instances-apart.ts` checks that two instances of one runtime do what each does alone.

## Maps, sets and loops (0.1)

A component variable can hold a bounded collection:

```
var holds: map K -> { amount: Amount, open: bool } max 8
var used:  set K max 16
```

- **Types.** The key of a map, or the element of a set, is an opaque, enum or `int[lo..hi]` type. An entry of a map
  is a record of scalar fields (`bool`, `int[…]`, enums, opaque types, `duration` types, `time`) and timers (see
  "Instants and timers in entries" below). Maps do not nest, and a message field, a parameter of an external or a
  key of a contract cannot be a collection. A collection starts empty; `max N` is its capacity, and part of the
  program's meaning.
- **Statements.**
  - `m[k] = { f: e, … }` inserts the entry of `k`, or replaces it in place. Every field is given.
  - `m[k].f = e` changes a field of an entry.
  - `remove m[k]`, `add e to s`, `remove e from s`. Removing what is absent does nothing.
  - `for x in c { … }` runs its body once per key (or element) present when the loop starts; `x` cannot be
    assigned.
- **Expressions.** `m[k].f`; `e in c`; `size(c)`; `exists x in c: e`, `all x in c: e`, `count x in c: e`, and
  `sum x in c: e where w` (the sum of `e` over the entries where `w` holds; `where` is optional). An aggregate changes
  no variable and reads every entry, also when the first ones decide the result, so its value does not depend on the order
  of the entries, nor does whether it has an error (which of two errors comes first may). An external called in its body is
  another matter: each call is an event, and the calls come in the order of the entries, which a property of the outcomes can
  see. A sum is
  exact: its terms are added as whole numbers of any size and the total is rounded once to a number (exact up to
  2^53), so that values beyond 2^53 do not make it depend on the order of the entries.
- **Runtime errors.** Reading or changing a field of an absent key (`'m' has no entry for key "#1"`); a key that
  is none; a value outside its field's type; and inserting into a full map or set, `capacity_exceeded: 'm' is
  full (max N)`. Each is a `runtime_error` with its line, as a range error is.
- **Order.** A collection keeps the order its entries were inserted in (a replaced entry keeps its place); the
  runtime's `for` and aggregates follow it. The language does not promise it: the checker explores every order of a `for`
  and of an aggregate, so a program whose result depends on the order has its violation found. One order is enough when
  the body commutes, which the typechecker decides on the syntax. That of a `for` commutes when it only writes fields of
  `c[x]`, reads `c` only as `c[x].f`, sends nothing, calls no external, makes no `new` and starts no timer; that of an
  aggregate (its `where` included) when it calls no external that a property names and makes no `new`.
- `act` gains `order` (`{"type": "deliver", "port": "cli", "order": [1]}`): for each loop of the step whose body does
  not commute (a `for` or an aggregate; in the order in which the handler runs them, one inside another
  once for each time it runs), the index, among the entries not visited yet (in the collection's order), of the next one; an index
  not listed is 0, the collection's order. `viz run --seed` chooses no order: its random steps take the collection's, as the runtime.
  Collections show in `variables` as lists: a map as `[[key, {field: value, …}], …]`, a set as
  `[element, …]`.

### Instants and timers in entries

An entry of a map can keep an instant and have timers of its own, with time declared (`time { timer lag L }`):

```
var holds: map K -> { amount: Amount, until: time, ttl: timer } max 8

on cli[id]?Hold(a) {
  holds[id] = { amount: a, until: now + 1h }
  start holds[id].ttl after 1h
  send cli[id]!Held
}
on holds[h].ttl { remove holds[h] }
```

- **Instants.** A `time` field is an instant, built as a time variable is: `now`, `now ± D`, a copy of another
  instant (a variable, a message field, another entry's field) or none; `t + D` is not stored. It is compared as
  any instant, with `now` or with another stored instant (comparing two instants, "Time (0.1)"). `time[…]` is the
  type of a message field only.
- **Timers.** A `timer` field is a timer of each entry: `start m[k].t after D`, `start m[k].t at E` (as
  `start T`: a deadline already past fires at once, within the lag) and `cancel m[k].t`. When it fires, the
  handler `on m[k].t { … }` runs with `k` bound to the entry's key; every timer of an entry has one. A timer is not
  a value: it is not read, compared or given in `m[k] = { … }`.
- **Entries.** A new or replaced entry (`m[k] = { … }`) starts with its timers disarmed; changing a field keeps
  them. Removing an entry cancels its timers. Starting the timer of an absent entry is the runtime error
  `'m' has no entry for key …`; cancelling it does nothing.
- **Traces.** A timer of an entry fires as `{"type": "timer", "timer": "m.t", "key": k}`, shown as
  `timer 'm[k].t' fires`; `timers` lists it as `m[k].t`, and `variables` shows the entry's instants and timer
  deadlines as instants (`@3600000ms`). The runtime asks the host to fire it with
  `fire(entity, "m.t", generation, key)`.
- The checker keeps an entry's instants and deadlines as clocks of the zone, as it keeps those of time variables
  and timers. `test/differential/run-timed.ts --entries` compares it with the region-graph reference on generated
  programs: the same verdicts, and the same reachable discrete states, with the entries of both sides sorted.

### What the checker explores with collections

- A program with a collection is checked by the search over the step function (as programs with keys are). The
  canonical form of a state sorts the entries of each collection by their content, each opaque value replaced by
  its canonical name if it has one already, else by "unnamed"; ties keep their place. A sorted state
  has the same futures, since the order of the entries is seen by nothing that is not explored in every order: see
  below. The form is partial (two symmetric states may stay apart), which costs states, never exactness.
- Cost: the product of the entries' states, divided by the symmetry the sort recovers. A loop or an aggregate whose
  body does not commute costs up to n! orders for n entries, times 2 for each call to an external (its two results),
  inside one step; one loop inside another multiplies them. With one call for each entry, that is 48 runs for three
  entries, 3,840 for five and 645,120 for seven; a run has at most 12 external results.
  `--max-states` counts states, and not these runs. One step lists at most 1,000,000 runs, or `--max-states` when that is given and larger; past it the result is
  `inconclusive`, with the code `limit.step_runs`, and the reason names the action. To have fewer: a smaller `max`; or, for an aggregate, the
  calls made elsewhere, one entry at a time (when the entry is put in, its answer kept in a field, so that the aggregate
  reads the field and calls nothing).
- **Why the order can be forgotten.** What reads a collection is a lookup (`m[k].f`, `e in c`), `size`, an insertion or a
  removal, which depend on the keys and their number; the timers of the entries, each an action of its own, so that those due at
  one instant fire in every order; a `for`; and an aggregate. A collection is not a value: it is not sent, compared, or given to
  an external or a property. A `for` or an aggregate whose body does not commute is explored in every order. In a `for` whose
  body commutes, each round reads and writes the entry of its own key and nothing that another round writes, so the state after
  it is the same. In an aggregate whose body commutes, the term of an entry is a function of the entry, of what the handler does
  not change meanwhile, and of the results of the calls made for that entry; `exists`, `all`, `count` and the exact sum do not
  depend on the order of the terms. Its calls are to externals that no property names, so no property, goal or `only if` reads
  them. Take a run with one order, and give each entry the same results in another order: that is a run too, since the
  search lists every result of every call (of a `pure` external, one result for each list of arguments, whichever entry asks
  first), and it has the same terms, the same value and the same state after it (the results kept for `pure` externals are
  a table, whose order nothing reads). If some entry gives a runtime error, there is a run that ends in one in every
  order, a violation of the same kind; its text and code can be those of another entry, and the calls listed before it others.
  This holds of the search's runs when no run is cut (D6, 12 external results): a run without an error makes as many calls in
  every order, but one with an error can pass the 12 in one order and not in another. If the order explored is the one that is
  cut, the result is `inconclusive`, never `proved`, unless a violation is found elsewhere; if it meets the error first, the violation is one of the program, and its
  trace has the longer run, in the order of insertion, with every call that `viz run` makes.
- `test/differential/run-collections.ts` compares the checker with a concrete explorer that neither sorts nor
  renames and explores every order of every loop and aggregate, and the checker with itself exploring every order: the same
  verdicts, and with itself the same number of states and the same counterexamples. With `--calls`, the programs have aggregates that call
  externals, and properties of the outcomes.

## Arithmetic (0.1)

```
last = a * b / 10 + a % 10
fee = round_div(amount * rate, 100, half_even)
gap = abs(min(a, b) - max(c, 0))
```

- **Operators.** `*`, `/` and `%` bind tighter than `+` and `-`, and all of them group from the left. `a / b`
  is the quotient truncated toward zero (`-7 / 2` is `-3`); `a % b` is the remainder, with the sign of `a`
  (`-7 % 2` is `-1`), so `a == (a / b) * b + a % b`. `min(a, b)`, `max(a, b)` and `abs(a)` are built in.
- **`round_div(a, b, mode)`** divides and rounds by `mode`: `trunc` (toward zero, like `/`), `floor` (down),
  `ceil` (up), `half_up` (to the nearest, a half away from zero: `round_div(5, 2, half_up)` is `3`,
  `round_div(-5, 2, half_up)` is `-3`) or `half_even` (to the nearest, a half to the even neighbour:
  `round_div(5, 2, half_even)` is `2`, `round_div(7, 2, half_even)` is `4`).
- **Exact integers.** Every operation is on mathematical integers: an intermediate value may go beyond 2^53
  and stay exact (`(x * y) / y` is `x` for any `x` and any nonzero `y`). A literal and a range bound are at most
  2^53 - 1 (9007199254740991) in absolute value, so a value beyond it never fits a variable, a field or a
  message: storing or sending it is the usual runtime error of a value outside its range. Passing it to an external is
  a runtime error too (`runtime.beyond_exact`).
- **Division by zero** (`/`, `%` or `round_div` with a divisor `0`) is a runtime error that names its line.
  The checker tries every value of the divisor's range, so it finds the zero if the program can reach it.
- **Types.** The operators and functions take integers. Instants and durations take no `*`, `/` or `%`.
- **Generated code.** `viz gen` computes an expression with plain JavaScript numbers when the declared ranges
  of its operands bound every intermediate value within 2^53 - 1, and with the exact helpers of
  `vizlang/runtime` (`iadd`, `imul`, `idiv`, `roundDiv`, …) otherwise. `/`, `%` and `round_div` always use the
  helpers. Both give the same results as the checker.

## Time (0.1)

The syntax was approved in docs/design/0.1-language.md, "Time: the syntax at a glance"; this section is the
reference.

```
type Grace = duration { 3d, 7d }        // a finite set of durations
contract Backend {
  key exchange
  message Call
  message Ok
  message Unknown
  protocol { initial Idle  Idle ? Call -> Waiting  Waiting ! Ok -> Done  Waiting after 5s ! Unknown -> Done }
}
service S {
  …
  time { timer lag 50ms }               // required as soon as the service or its component uses time
  property answered: after cli?Use respond cli!Done or cli!Failed within 6s
}
component C for S {
  var until: time                       // an instant, or none
  timer expiry
  on cli?Open(expires) { until = expires  start expiry at expires }
  on cli?Use { if now >= until { cancel expiry  send cli!Expired } … }
  on expiry { send cli!Expired }
}
```

- **Durations** are one token, an integer and a unit with no space: `250ms`, `5s`, `30min`, `24h`, `7d`, at most
  2^47 ms. They are exact integers of ms. `type G = duration { 3d, 7d }` is a type of those values; they compare
  with `==` and `!=`.
- **Instants.** `time` is the type of an instant on the component's clock, or `none` (the initial value).
  - An instant is built from `now`, `now + D`, `now - D`, a copy of another (`t = u`) or a message field. `t = u + D`
    is a type error.
  - A comparison `E1 op E2` (`== != < <= > >=`) has an instant on each side, possibly plus or minus a duration
    (a literal or a value of a `duration` type): `now < until`, `now >= t + 15min`, and two stored instants with
    each other, `end <= start + 30d`, `a < b` (D2). `t == none` tests an
    instant; comparing an instant that is none with anything else is a `runtime_error`.
  - Instants cannot be subtracted, and cannot be passed to externals, bound in properties or sent.
- **Instants in messages.** A field `time[A..B]` is an instant the peer sends; the receiver's runtime checks that
  it lies between arrival + A and arrival + B, and rejects the message otherwise (an explicit error to the
  sender; nothing else changes). The one exception is a copy on a `dedup` port that a record answers: it is
  replayed from its record, late or not (see `dedup` in "Keys, conversations and instances").
- **Timers.** `timer T` declares one; it needs a handler `on T { … }`. `start T after D` arms it at now + D,
  `start T at E` at the instant E (an instant already past fires at once); arming it again re-arms it, and
  `cancel T` disarms it. A timer fires at some instant in [deadline, deadline + lag].
  *A lag of 0 and a timer that is due again at once.* With `timer lag 0ms` and `on t { start t at now }`, no time
  passes in the model while `t` goes on so: it fires again and again at one instant, and another timer that is due
  5 ms later never fires. `never cli!Ok` is then `proved` though that timer sends `Ok`. The verdict is right for
  the model and says nothing of what would come later in such a run; in the runtime the clock goes on. `viz check`
  warns of such a program (`warning.time_stands_still`), with the timers, or the contract timeouts of `0ms`, that
  can fire for ever at one instant; no verdict changes. It looks for them in the states that the search reached, so
  a program in which a condition always ends such a run has no warning, and a result that ended the search early
  (`inconclusive`, or a violation that is not an unreachable goal) has none either. It also warns where an answer
  of an external or a message would end the run, since nothing says when that comes: what comes after such an end
  is checked, and a goal there can be reached. Set `timer lag` to 1 ms or more, start one of the timers at a later
  instant, or give the timeout a longer time. (docs/design/at14-proof.md, 5.1, has the proof that the warning comes
  for these programs and for no other.)
- **Contract timeouts.** `S after D ! M -> F` (or `?`), on a keyed contract (`key k: K` or `key exchange`), with
  `F` final. When the conversation has stayed `D` in `S`, the runtime of the side that receives `M` delivers it,
  within the lag, and the conversation closes: what is still in flight on it is discarded, and the peer is not
  told. *On a port with `redeliver`* only the component's part closes: the broker keeps the message and may send it again, and what is in flight still arrives, in both directions. There a conversation that is back in the initial state is over, so a timeout of the initial state does not come due. `M` has no fields. On the side that sends `M`, the timeout is ignored: there it is only the peer's
  freedom to stop sending, which the peer already has.
  *Two loops.* After such a timeout the two ends can go on in different loops of the contract. If each then sends more
  than the other takes, two VIZ services can come to wait for each other for ever, though each is proved. `viz check`
  warns where it finds such a run from the contract (`warning.two_loops`, on a port kept in order, with no `dup`
  budget and no `redeliver`), with the timeout and the two loops. A verdict does not change, and no warning is no
  proof that there is none. What prevents it, after any number of timeouts: at an end that opens every conversation, a
  timeout in each state in which it takes a message (the peer of such an end can also wait with no conversation, where
  no timeout comes due, so timeouts at that peer do not prevent it). Where no end can have these, what prevents it
  after one timeout, and not after many: the same proportion of messages each way in every loop of the contract, a
  conversation that ends and opens again among them, for a contract of at most 33 states. The text gives the first of
  these that is so for the contract (docs/design/durable-l0.md, L0-F15). The search has a bound for the whole service,
  the same part of it to each contract, whatever the order of the ports.
- **Timed properties**, on the component's clock; `within D` includes D:
  - `after A respond B within D`: once an A has no B after it, a B within D of the oldest such A. It is a safety
    property: time passing beyond D is the violation, with no assumption of quiet clients.
  - `A precedes each B within D`: each B at most D after the latest A since the previous B.
  - `after S for D: never E` (or `at_most N E`): while at most D has passed since the latest S.
  - `at_most N E within D`: no N + 1 E in any window of length D.
- **Delivery takes any time**: there is no bound on the network. A deadline that involves a peer is met with a
  timer or a timeout.

### Time in the semantics

- The state has `now`, the deadline of each timer (or none), the instant each conversation entered its state
  when that state has a timeout toward the component, and the instants of the timed properties.
- Actions, besides those of "Actions": time passes (`advance`, any amount, but never beyond the deadline plus
  the lag of an armed timer or timeout; passing the bound of an owed `respond … within` is a violation of that
  property); a timer fires (once due: its deadline is disarmed and its handler runs, as rule 5.3 to 5.5); a
  timeout fires (once due: the conversation is dropped, or on a port with `redeliver` only the component leaves it and the queues stay, then the event `port?M` happens and its handler runs).
  A delivery of a message with instants chooses each in its window after arrival, or chooses one outside it,
  and the message is rejected (`late`), unless it is a copy that a `dedup` record answers, which is replayed.
- A copy of a message with an instant (rule 7 or 8) chooses its instant again at its own arrival.
- The checks on a state come first in a state with time, before time passes. An armed timer or timeout counts as
  an action for the checks: such a state is not quiet and not a deadlock. `after A respond B within D` has no
  obligation check: its bound is.

### What the checker explores with time

- The search is over zones (src/check/dbm.ts, src/check/timed.ts): each stored instant is a clock, a guard that
  the zone does not decide splits it, and each piece is a successor. Zones are closed, extrapolated with the
  largest constant of the program (Extra_M on clocks shifted to be non-negative), and stored by inclusion: a zone
  inside one already stored for the same discrete state adds nothing (every successor of it is inside a
  successor of the stored one), so it is not explored again. The search is breadth-first in a fixed order, so the
  counts are the same on every run.
  The counts do not depend on the size of the durations: all of them multiplied by the same factor give the same states
  and transitions, if the component has no clock of dates and adds no duration to a date.
- The bounds of the zones are exact numbers. A bound between two instants is a sum of durations of the program, and with
  durations near the largest, 2^47 ms (4,460 years), a few instants and timers at once can have one at or beyond
  2^53, where a number of the checker is not exact any more: seven instants and a timer do, when each instant is five such
  periods after the one before, the lag is as long, and two of them are compared. The search stops before it:
  `inconclusive` (exit code 3) with the code `limit.beyond_exact`. A violation whose counterexample needs an instant at or beyond
  2^53 ms (or, with decimals, 2^53 of their units) has the same code, and the reason names the violation. The reason says what
  to do: have fewer instants and timers at once; or divide all durations by a common factor, the timer lag included, which
  gives the same result. Not so if the component has a clock of dates, or adds a duration to a date: the units and the range
  of the dates stay as they are, so the result can be another. In a range of two days, a timer of 60 h never fires, and one
  of 30 h can. With durations of up to a year, it takes thousands of instants.
- A counterexample has concrete instants: the checker solves the trace's constraints for the earliest instants,
  in exact decimals of ms (at most 6 digits), and `viz run` replays it. Each step shows `now`, and `timers`, the
  armed timers and their deadlines; instants show as `"@5000ms"` from the start of the run.
- Cost: a timer re-armed periodically inside a long deadline costs about deadline / period zones (a 5 s poll inside 24
  h: 17,284 states). With `--accelerate`, a constant while nothing else can happen (6 states); and with a client that
  may send at any time and a timer lag L, at most ⌈P / L⌉ + 1 zones for each zone in which the timer's cycle is entered
  (a 1 s heartbeat with a lag of 50 ms: 116 states, for a minute or a month; 301 without the option for the minute). Not
  with a second periodic timer that comes soon after, nor with a lag of 0 while something else can happen: there the
  cost still grows with the deadline. The next entry has the details.
- **Acceleration** (0.2). `viz check --accelerate` (off by default) skips whole
  periods of a timer that re-arms itself for the same duration and changes nothing else, while nothing else can happen
  (no message, fault, other timer or timeout, and no bound of a timed property): a 5 s poll inside a deadline has the
  same number of states whatever the deadline. When something else can happen in the period (a client that may send at
  any time) and the timer lag L is not 0, the periods P are explored one at a time up to the ⌈P / L⌉-th after the
  firing, and all the later ones together, as one zone: a 1 s heartbeat with a lag of 50 ms has the same number of
  states inside a minute or a month. The later ones are taken together only when no other deadline comes before there
  are more than four of them, and only when they start within the durations of the program (after those, the periods are
  one zone without it). A second periodic timer is such a deadline: two heartbeats of 1 s with a lag of 300 ms cost the
  same with and without the option, and the cost grows with the deadline (391 states inside 10 s, 3,631 inside 80 s; an
  open item, O6 of the document below). The result is the same whenever both searches conclude; `states` and
  `transitions` differ. A verdict that the search without acceleration reaches within the state budget is never lost:
  when the accelerated search stops at a limit after skipping periods or taking them together, the search without
  acceleration runs with the same budget. Its verdict is then the output, byte for byte, without the key `acceleration`;
  if it stops too, the output is its own (`reason`, `code`, counts), and `acceleration` has a `note` that says that the
  accelerated search stopped first, and why. So a check that ends `inconclusive` may take the time of two. A violation
  found after either is reported by the search without acceleration, which then runs: it is that search's,
  counterexample included, byte for byte. If that search reaches a limit first (the state budget), the counterexample is
  the accelerated search's own, with every period as its own steps, which `viz run` replays as any other; it may be
  longer than the shortest one, or of another violation of the program, and it is marked: `acceleration` has
  `counterexample: "accelerated"`, and its `note` says why the other search stopped. One with more than 100,000 skipped
  periods, or whose skipped periods take more than 100,000,000 characters of steps, is not given: the result is then
  `inconclusive` with the code `limit.accelerated_trace`, and its reason names the violation found. When the search met
  such a timer, a result other than a counterexample has `acceleration` too: `jumps`, the chains of periods skipped;
  `tails`, the firings whose later periods were taken as one zone; `stepped`, the firings explored one at a time because
  something else could happen in the period and the lag is 0 or another deadline comes too soon, or the later periods
  would start after every duration of the program, which are not accelerated yet; and a `note` that says so, and why,
  when there are any. The option changes nothing on a program without time, without such a timer, or with a clock of
  dates (`now(D)`, a timer at a date, a window of a date field). The definitions and the proof are in
  docs/design/item7-proof.md.
- **Two stored instants compared** (D2). Every constant of such a comparison, positive and negative, is a constant
  of G*. Each successor zone is split, before the extrapolation, on the difference of each pair of instants held in
  variables: below each constant, equal to it, or between two; each piece is a successor, and after the
  extrapolation it is intersected again with its piece's bounds. The constants come from every comparison of two
  instants that are not `now` (variables or a message's fields). The extrapolation's constant is then 4 × B + the
  lag, where B is the largest of the lag, the bounds of `time[A..B]` windows, the contract timeouts, the `within`
  and `for` windows, the values of `duration` types and the durations written in handlers (3 × B + the lag without
  such comparisons). A program without such comparisons is not split, and its counts are those it had before. The argument that this is exact is docs/design/at14-proof.md.
- `test/differential/run-timed.ts` compares the checker with a region-graph explorer on random timed programs
  with constants up to 3 ms, about half of them comparing two stored instants: the same verdicts, and on proved
  programs the same reachable discrete states. With `--reorder` the programs take messages out of order: the same
  verdicts, with an explorer that lists every message of a queue.

## Dates (0.1)

```
type Day = date 1d in @2027-01-01 .. @2028-12-31 zone -03:00
message Book(d: Day)
var last: Day                                   // starts as none
if last != none and d <= last + 7d { … }
send cli!Due(add_months(d, 1), weekday(d))
```

- **The type.** `date G in A .. B zone O`: units of the duration G (`1d`, `1h`, `30min`, …) from A, the first unit,
  to B, the last, both included. A and B are date literals; B is a whole number of units after A. When G divides a
  day, A starts on a boundary of G in its day (so every midnight is a unit boundary); when G is whole days, A is at
  midnight. O is a fixed offset from UTC, `+HH:MM` or `-HH:MM`, or the name of a zone (see "Named zones"), and is
  required: the units are counted in that offset's wall time. `date` and `zone` are words only here.
- **Literals.** `@2027-01-31`, or `@2027-01-31T09:30` (also with `:15` and `.250`), in the type's offset. A literal
  takes the type of the date it meets and must be on one of its unit boundaries; stored, sent or passed, it must
  also be inside the range. In arithmetic the date comes first: `d + 1`, not `@2027-02-01 + 1`. A comparison takes a
  literal on either side, `d < @2027-02-01` or `@2027-02-01 > d`, as long as the other side is a date.
- **Values.** A unit of the range, or `none`. A variable starts as none. A date is stored like an opaque value: it
  can be none in a variable or an entry, and sending none is a runtime error. Storing or sending a date outside the
  range is a runtime error that names it.
- **Operations.**
  - `d + n` and `d - n`: n units (an integer), or a duration that is a whole number of units: with `1d`, `d + 7`
    and `d + 7d` are the same date. A duration that is not a whole number of units is a type error.
  - `d1 - d2`: the number of units between two dates of one type, an integer.
  - `== != < <= > >=` between dates of one type, or with a literal. `== none` and `!= none` test for none; a date
    that is none in any other operation is a runtime error.
  - When G divides a day, the calendar (proleptic Gregorian, in the type's offset): `add_months(d, n)`, the same
    day n months later, clamped to that month's last day, with the time of day kept (Jan 31 plus one month is
    Feb 28, or Feb 29 in a leap year); `month_start(d)` and `day_start(d)`, the first unit of d's month or day;
    `weekday(d)`, an integer, 0 for Monday to 6 for Sunday.
  - The calendar covers more than the years 0001 to 9999 for its operand, so that intermediate dates have a value: the
    units whose wall time is from -271821-05-21T00:00 up to, not including, +275760-09-13T00:00 (the instants a
    JavaScript `Date` holds, less 31 days at the start). A calendar function of a date outside them is the runtime
    error `runtime.calendar_out_of_range`, whatever reads the result, in the checker, `viz run`, the runtime and the
    generated code. It comes after both arguments are evaluated and after the test of none, and before the result of
    `add_months` is looked at: that result is in the years 0001 to 9999, or the error is
    `runtime.months_out_of_range`.
  - Intermediate dates may lie outside the range (`add_months(d, 1) - d`); the range is checked where a date is
    stored or sent. Arithmetic on the integer results is the arithmetic of "Arithmetic".
- **In traces and on the wire.** A trace writes a date as its literal, `"@2027-01-31"` (or `"@2027-01-31T09:30"` when
  the unit is shorter than a day), in `act`, in the action text, in the variables and in the arguments of
  externals; `viz run` reads it back. The runtime's API and the HTTP adapter take and give the same text without
  `@`, `"2027-01-31"`, in the type's offset. A value out of the range, off a unit boundary or not a date is a
  bad message (HTTP 400). Inside, a date is its unit index: 0 for A.
- **The checker** sends every unit of the range in a date field. The cost grows with the number of units, as for a
  wide `int`.
- **Windows.** A message field may take a window of units from today: `message Start(end: Day[1..366])` takes a
  date 1 to 366 days after `now(Day)` (bounds may be negative or 0). The window is checked when the message
  arrives at the component: a date outside it is rejected with an explicit error to the sender, as an instant
  outside its window (`Delivery.reason` `"window"`, HTTP 409), and the handler sees only dates inside. A window
  reads the clock of its type (see "The clock of dates"). It applies to the fields of messages the component
  receives: not to a variable, a key, or a message the component sends.

### The clock of dates

```
var begin: Day
timer Renew
on cli?Start(p, e) { begin = now(Day)  start Renew at e }
on cli?Cancel { if now(Day) < end { send cli!Refund(round_div(price * (end - now(Day)), end - begin, floor)) } }
```

- **`now(D)`** is the unit of D that holds the step's instant, read once per step like `now`. It does not need a
  `time` block; a timer does, as for any timer.
- **Several clocks, one instant.** A program may read the clocks of several date types (`now(Day)` and `now(Hour)`,
  in different offsets). They all read the step's instant, though in different offsets their local dates and weekdays can differ: a run lives where their ranges
  overlap, and ranges that do not overlap are a type error. Each clock has its own boundary step; boundaries at the
  same instant (midnight is also an hour) come in the order the types are declared.
- **When it advances.** A hidden clock measures the time since the current unit began. When it reaches the unit's
  length, a boundary step makes `now(D)` the next unit. The boundary step is urgent: any other step happens before
  it, so a step at exactly midnight (with days) sees the new day, and a step at 23:59:59.999 the old one.
- **The start.** A run starts at any instant of the range: the checker explores every instant, one choice per
  stretch between two boundaries of any clock. A counterexample writes its first instant as `start` on its first
  step, `"start": "@2027-01-01T23:59:59.999"`, in the offset of the first clock's type (an explicit offset,
  `…-03:00` or `…Z`, is also read); `viz run --trace` starts there (by default, at the first instant of the
  range). Every step shows `today`, now(D) of each clock, `{"Day": "@2027-01-01"}`; at the exact end of the first range that
  ends, where nothing more happens, each clock shows the unit that ends there.
- **Timers at a date.** `start T at d`, with d a date of any type, fires at the first instant of unit d,
  within the lag. A date not after `now(D)` fires at once, within the lag. A date outside the range is a runtime
  error. A trace shows a timer waiting for its date as `"T": "at @2027-01-05"`. The timers of map entries take
  instants only.
- **The horizon.** Time does not pass the end of the last unit: runs stop there. No deadlock or obligation is
  reported because of the stop, and a timer due after it never fires; a response owed with nothing armed is still a
  deadlock. A proof names the range: `"range": "runs inside @2027-01-01 .. @2027-01-10, the range of Day"` (with
  several clocks, every range and "where they overlap"). `viz run` refuses to let time pass the end of the range,
  and to start outside it (`outside_date_range`).
- **In the runtime.** The generated code reads `now(D)` from the runtime's clock, the step's one reading, with no
  boundary event; a timer at a date is scheduled at the first instant of its unit. A step whose instant is outside
  the ranges (before the first instant, or after the end of the last unit) is refused and the state kept: the
  delivery is a violation of kind `outside_date_range` (500 over HTTP), and a message refused there is not
  recorded, so its retry inside the ranges is not a copy. `Runtime.tick` outside the ranges keeps the state. Leaving
  the ranges is also an assumption breach, `outside_date_range`, reported once per stretch outside them (see
  "Breaches" under the runtime below), by the first step or `tick` that sees it.
- **The cost** grows with the number of units: the start adds one choice per unit (with several clocks, per
  stretch between boundaries), and a program whose only date is `now(D)` has a fixed number of states per unit. A date place in a message or a variable multiplies that by its
  own units.

### Named zones

**In 0.2.** `--engine bdd` takes these types, their values and their clock, as any date type.

```
type Hour = date 1h in @2027-03-01T00:00 .. @2027-03-31T23:00 zone Europe/Paris

service S {
  tz 2026f                                      // the release of the tz database the program is written against
  …
}
```

- **The zone and the release.** `zone Europe/Paris` names a zone of the IANA time zone database, with daylight saving
  and every other change of its offset. The service states the release of the database, `tz 2026f`, as soon as a date
  type names a zone (`type.zone_needs_tz`). VIZ ships one release, takes no rule from the host's own data (the runtime
  compares the two, below), and refuses a program that states another (`type.tz_release`): a new release of the rules is a visible change to the program. The names are
  the canonical ones, with their case; a name that only links to another zone (`Asia/Calcutta`) is refused
  (`type.unknown_zone`). Each type has one zone. `tz` is a word only here.
- **What a unit is.** A unit begins the first time the zone's wall clock shows its label or jumps over it, and ends
  where the next one begins. So `now(D)` never goes back, and a unit may last more or less than G. In Paris in 2027:

  | | 28 March, 02:00 becomes 03:00 | 31 October, 03:00 becomes 02:00 |
  |---|---|---|
  | `1d` | the day lasts 23 hours | the day lasts 25 hours |
  | `1h` | the hour 02:00 is empty: 03:00 comes after 01:00 | the hour 02:00 lasts two hours |
  | `30min` | 02:00 and 02:30 are empty | 02:30 lasts an hour and a half: the repeated hour is in it |

  When a clock goes back after it has shown midnight (St John's, 7 November 2010, 00:01 became 23:01), the new day stays
  current: it is the one that lasts 25 hours. When it goes back at midnight (Sao Paulo, 17 February 2019, 00:00 became
  23:00), the day before lasts 25 hours, since midnight was not shown yet.

- **An empty unit** has no instant, so `now(D)` is never one, but it is a value like any other: a date is a label, and
  `d + 1`, `d1 - d2`, comparisons, windows and the calendar count labels, in every zone. With `1h` units, `d + 24` is
  the same hour of the next day, and so is `d + 24h`, although 23 or 25 hours may pass until then. An elapsed time is a
  `time` or a `duration`, never a number of units: `start T after 24h` waits for 24 hours that pass.
  [examples/daily-cutoff](../examples/daily-cutoff) uses both; its wrong component is proved with `zone +01:00` and has a
  counterexample in Paris, on the day of 25 hours. A range whose units are all empty is refused (`type.date_range_empty`).
- **Timers at a date.** `start T at d` fires at the first instant of unit d; for an empty unit that is the instant of
  the jump, where the next unit begins. **At the end of the range** there may be no next unit: a range that ends inside a
  jump (hours `01:00 .. 02:00` of 28 March 2027 in Paris) ends at the instant of the jump, which is also the first
  instant of its empty last units. No step happens there, so a timer at one of them waits and never fires, like any
  timer due at the end of the range or after it (see "The horizon" above): an obligation that only that
  timer would meet is not reported, a deadline inside the range is, and a goal that only it would reach is unreachable.
  The timer fires when the range goes on past the jump.
- **The start of a run** is written with its offset when a clock names a zone,
  `"start": "@2027-10-31T02:30:00.000+01:00"`, with seconds for the offsets that have them (`+00:09:21`, Paris before 1911).
  `viz run` also reads a start without an offset, and refuses one that the wall clock never shows, or shows twice: the
  message gives the ways to write it.
- **A proof** names the rules it rests on: `"range": "runs inside @2027-03-01T00:00 .. @2027-03-31T23:00, the range of
  Hour, under the rules of tz 2026f for Europe/Paris"`,
  and as data, for every program that names a zone, `"tz": { "release": "2026f", "zones": ["Europe/Paris"] }`.
- **What the proof assumes.** The rules of the release are the ones the world follows during the range. A government
  can change its rules after a release, so a range in the future is where this can fail. The runtime compares the
  release with the host's tz data at each step (`tz_rules_differ`, below); it cannot see a change that the host's data
  does not have either, so keep that data updated. That the data VIZ ships is the compilation of the release is checked
  by VIZ's own CI, not by `viz check`.
- **In the runtime.** A generated module records each zone's name, the release and a hash of the rules its dates read.
  `new Runtime` computes them from its own data and throws `runtime.tz_mismatch` on any difference (`values`: `zone`, and
  the release or the hash of the `module` and of the `runtime`: the two releases when they differ, whether or not the
  runtime has the zone; else the two hashes, with `none` for the runtime's when that release has no such zone): check
  the program and generate the module again. The clock never reads the host's tz data. It is only compared: when the
  host gives a zone of the component's clocks another offset at the instant of a step, or does not know the zone, the
  breach `tz_rules_differ` is reported (see "Breaches"), and the step follows the program's release all the same. Such a
  breach says that the pinned rules, or the host's, may be out of date.
- **A new release of the database** comes with a new version of VIZ, which then refuses `tz 2026f`. Write the release that
  the message names, run `viz check` again, since the verdict can change, and generate the module again: the runtime
  refuses one of another version of VIZ (`runtime.module_version`) and one of other rules (`runtime.tz_mismatch`). When
  the `sha256` that the new module records for a date type is the one the old module had, the rules that type reads did not
  change, and each of its units begins at the same instant.
- **A stored instance across a new release.** An instance carries the hashes of the rules its clocks read. When the new
  module has the same ones, the instance goes on, and the new proof covers it, with the steps taken before. When they
  differ, the new version takes no step on it (`runtime.tz_stored_mismatch`; `values`: `entity`, `zone`, and the hashes
  `stored` and of the `module`, `none` where there is none): its dates and its timers were made under the old rules, so
  the new proof does not cover its state. One stored without the hashes, by a program with a named zone, is refused too.
  The refusal changes nothing stored. In the durable runtime the timers of such an instance are not armed, `onNotice`
  names it once when the run starts, the messages it had sent are still handed on, a retry of a request it took is
  answered, and any other request gets 503 with `Retry-After: 60`: it was not taken, and may be sent again. A sender of
  `serveDurable` keeps the message and sends it again after that time; one of `serveHttp` sends
  it again after longer and longer waits; if the host set `attempts`, they end the message as lost, but only when no
  earlier try of it may still be taken. To go on
  with the instance, run the version that stored it on that store, and give the new version a store of its own.
- The rules and their proof are in [docs/design/item4-proof.md](design/item4-proof.md).

## Ordered values (0.1)

```
type Stamp = ordered
message Report(at: Stamp)
var last: Stamp                  // starts as none
on cli?Report(at) { if last == none or last < at { last = at  send cli!Accepted } else { send cli!Stale } }
```

- **What they are.** Values of an infinite total order: integers, decimals, timestamps or version counters of
  another system. A value is compared with `== != < <= > >=` against a value of the same type, copied, stored, sent
  and used as the key of a map or set. There are no literals, no arithmetic and no range. A variable starts as
  `none`, compared with `==` and `!=` only; `<` on none is a runtime error; sending none is an error.
- **What the checker explores.** A program that only compares cannot tell apart two valuations with the same order
  pattern, so the checker explores patterns: the values present are renamed by rank, and the environment sends a
  value equal to a present one, or one in any gap between them (below all, between two neighbours, above all), as
  many new values per message as it has ordered fields. The verdict holds for every infinite total order.
- **In traces and on the wire.** A value is a number, or a string of a decimal number when no JSON number holds it
  exactly (`"0.10000000000000001"`), and for every whole number of 2^53 or more in size (`"18446744073709551617"`), which another
  reader of JSON may round; the order is the numbers', compared exactly (a JSON number is read as the
  number it writes, so `0.1` is below `"0.10000000000000001"`). A number is taken only when it is the one that its double is written as,
  the double's shortest decimal: `9007199254740993`, which no double is, and 2^60 = `1152921504606846976` too, whose double is written `1152921504606847000`, would be another value in the state,
  and a request that "Over HTTP" checks is refused for it (400). A string is always taken as it is, so a client sends such a value as one. `viz run` and the runtime read either; the runtime
  sends a value back as it would write it in a trace. Any other value is a bad message (HTTP 400).
- **In the generated code.** A value is a string (`string | null` in the handler's types); comparisons go through
  `ordLess` from the runtime, shared with the interpreter, so the order and the error on none are the same.

## Timelines (0.1)

```
type Height = timeline back 6 max 2      // it may go back by at most 6, at most 2 times per run
type Delta  = int[10..144]
message Offer(expiry: Height[40..2016], delta: Delta)  // expiry is 40 to 2016 above the current value
var expiry: Height                       // starts as none
on cli?Offer(e, d) { expiry = e  delta = d }
on cli?Beat { if expiry != none and now(Height) >= expiry - delta { send up!Close } }
```

- **What they are.** A timeline is an integer counter that the service does not control, such as a block height.
  `now(H)` is its value at the step. Between steps it moves forward by any whole amount; with `back R max N` it may
  also move back by at most R, at most N times per run (R and N at least 1). Without `back`, it never moves back.
- **Values** are integers on the counter, or `none`. They come from `now(H)`, `now(H) + n`, `now(H) - n`, copies,
  and message fields `H[A..B]`, which take a value from `now(H) + A` to `now(H) + B` when the message arrives.
- **Comparisons.** Each side is `now(H)` or a value, plus or minus one offset: an integer literal, or an `int`
  variable, parameter or field, written as it is: `now(H) + -3` and `now(H) - -n` are refused
  (`type.timeline_offset_form`); write `now(H) - 3` and `now(H) + n`. `now(H) >= expiry - delta` and `a >= b + d` are
  both allowed. A stored value is
  compared with `none` by `==` and `!=`; any other comparison with none is a runtime error.
- **Rules** (docs/design/f6b-proof.md, T1 to T4):
  - no timeline literals, and no arithmetic but one offset in a comparison or in `now(H) ± n`;
  - `e = f + n` is not allowed;
  - a timeline value is not a key of a map, set or conversation, and a property does not bind one;
  - `back R max N` needs R >= 1 and N >= 1.
- **In 0.1** the component does not send timeline values, an external does not take one, and a map entry does not
  hold one. Values of two timelines, or of a timeline and `time` or a date, are never compared.
- **In traces.** `{"type": "move", "line": "Height", "delta": 5}` moves the counter (negative: back). A delivery
  gives each timeline value of the message its offset in its window: `"lines": [40]` (default: the start of the
  window), or has `"late": true`: a value is outside its window and the runtime rejects the message. The counter starts at 0 in `viz run`; verdicts do not depend on where it starts.
- **A value outside its window.** The window is checked when the message arrives. The counter may have moved while the
  message was on its way: forward, so that the value is below the window, or back, so that it is above; and a sender that
  reads another node may be ahead of this one or behind it. So each delivery of a message with a timeline value may also
  find a value outside its window, whatever the window is and without a move of the counter: the message is rejected
  (outcome `rejected`, reason `window`), no handler runs, and a reply that it carried is gone. A component
  that must go on without the value needs a message that has none: the peer sends `End` after the reply, say, and the
  component goes on when `End` arrives (a deadline is no way out, since a program with a timeline has no `time`). On a
  port with `redeliver` a job may be outside its window each time and end in `~DeadLetter`. A copy that a `dedup`
  record would answer is rejected too; one that a request port's record answers is replayed. A copy of a reply is discarded,
  also when the reply was rejected: its retry with the same `Message-Id` over `serveDurable` is 200 with outcome `discarded`, and, where
  the port declares no `dup`, with the breach "a copy ... beyond the port's dup budget". To have it taken, send it with a new
  id. The same holds of an instant. (In 0.1 such a sender is outside VIZ: a component can send neither value.)
  A client may also go on after its message was rejected while an answer is on its way to it, so the component may send one
  message more: `queue_full`, if the queue has no place for it. Give the port a larger `queue`, or, if the client can go on so
  without end, let the contract make it wait for the answer.
- **In `viz check`.** Each timeline has its own zone over whole numbers, with every bound non-strict, as proved exact
  in docs/design/f6b-proof.md. A move forward is by any whole amount and a move back by 1 to R, within the budget of
  N. A counterexample gives each move its amount and each window field its offset, solved from the comparisons along
  its steps, and `viz run` replays it. Uniform scaling of the constants does not keep verdicts, unlike `time`: a gap
  between two thresholds may hold no whole number at one scale and one at another. A timeline and `time` or a date
  clock in one program are not checked in 0.1. A window bound or offset beyond 2^47, or more than 256 constants in
  the comparisons of two values of one timeline, make the result inconclusive. So does a violation whose counterexample
  needs a counter at or beyond 2^53 (`limit.beyond_exact`).
- **In the generated code and the runtime.** Values are whole numbers of the counter, which the runtime reads once
  per step (see "Timelines" under the runtime below); a move back beyond the budget is an assumption breach.

## Requests, reads and senders (0.2)

The forms a frontend's port needs: a contract says which reply answers which request and within what time, what the
client may read of the component's state, and a service says who may send and read. The design and its proofs are in
docs/design/item9-proof.md. `examples/cart` uses all of them.

`viz check`, `viz run`, `viz gen` and `new Runtime`, in process, take these programs (see "In the runtime" below), and
`serveHttp` those without request clauses ("Over HTTP"): a reply's record must outlive the process, and it keeps nothing
on disk (`runtime.rr_needs_durable`). `serveDurable` takes those without request clauses too ("In the durable runtime",
"Over HTTP"). It does not keep a reply's record yet and refuses request clauses (`runtime.frontend_forms`); a component that is the client of a contract with request clauses or reads (a
`requires` port) is refused by `viz gen` (`gen.frontend_forms`) and `new Runtime` too. None runs without the rules.

### Request clauses

```
contract Cart {
  message Add(item: Item, qty: Qty)
  message Added(total: Total)
  message Full
  message Busy
  protocol { initial Open  Open ? Add -> Adding  Adding ! Added -> Open  Adding ! Full -> Open  Adding ! Busy -> Open }
  request Add -> Added, Full within 200ms else Busy
}
```

`request Req -> R1, …, Rn within D else T`: each `Req` is answered by exactly one of `R1 … Rn, T`, at most `D` after the
component receives it; `T` is the reply the component sends when it can give no other in time. `within` and `else` are
required (`syntax.request_clause_form`). A contract with a request clause is a **request/response contract**:

- Every message the provider receives (`?`) is the request of exactly one clause, every message it sends (`!`) is a
  reply of at least one, and `T` is not among the `Ri` of its clause (`type.rr_request_clause`).
- A state either waits for a request (its transitions are all `?`, or it is final) or owes a reply (all `!`, at least
  one); the initial state waits (`type.rr_state_mixed`).
- A request leads to a state that owes its reply, a reply to a state that waits. One state owes the reply of one
  request; its transitions are replies of that request's clause, and `T` is one of them (`type.rr_alternation`).
- No timeout (`after`) and no `idempotent` (`type.rr_timeout_or_idempotent`): the component sends `T` itself, from a
  timer.

**The generated property.** For each clause of a `provides` port `p`, the service has the property `p.Req.answered`,
`after p?Req respond p!R1 or … or p!T within D`, checked and listed with the declared ones. On a keyed port it is
`for each k`, on the events of conversation `k`; in a `per` component the port's one conversation is the instance's. It is
timed, so the service declares `time { timer lag … }` (`type.needs_lag`), and a component that answers from a timer
counts the lag in `D`. On a `requires` port the contract is checked as any other: its provider answers when it does, and
no property is generated.

**The port.** A `provides` port with such a contract is `dedup` whether or not it says so. It may say
`serve within S`, the most real time the server takes to answer a request; the checker keeps it with the port and
proves nothing of it. `serve within` on another port, and `redeliver` or `dead_letter` on this one, are
`type.rr_port_side`.

**Fresh keys.** With `key fresh k: K` in place of `key k: K`, the client opens each conversation with a key that no closed
conversation of the port had. The checker's client never does otherwise, so a component may rely on it: `at_most 1
cli[k]?Pay` for each `k` holds without a variable that remembers the keys. In a `per` component the instance has one
conversation on the port in its life. An opening that was lost, or refused, does not use its key. The runtime
refuses an opening with a used key while it remembers it ("In the runtime"). `key fresh` in a contract without request clauses is
`type.key_fresh`; a `requires` port of such a contract is `type.rr_port_side`.

**Semantics.** On a `provides` port with a request/response contract:

- *A reply is taken when it is sent* (rule 5.4): the peer's protocol state moves with the component's, in the same step,
  and the reply joins no queue. Its `queue` is never full, and rules 2, 6 and 7 never meet a reply.
- *A refused request returns the peer to where it was*: when rule 4 rejects a request, an instant or a date is outside its
  window, or an opening is refused (`~Refused`), the peer's protocol state becomes the component's, and the refusal is
  recorded as a reply is.
- A copy of a request that was answered or refused changes nothing. The fault budgets of the port apply to its
  requests only.

### Reads

```
contract Cart { …  read Total: Total  read Line(item: Item): Count }
component CartImpl for Shop per c: CartId {
  var lines: map Item -> { qty: Count } max 2
  var total: Total = 0
  read Total = total
  read Line(i) = sum x in lines: lines[x].qty where x == i
  …
}
```

A contract declares a read's name, its parameters and its result; the component defines the read of each `provides` port's
contract once, with an expression (`type.read_definition`). Reads and messages share the contract's names. Two ports
whose contracts declare a read of one name and the same types share its definition.

- The expression is a function of the component's variables, the instance key and the parameters: no external, `now`,
  `now(D)`, `now(H)` or `new`, and no comparison of two instants or of two timeline values (`type.read_impure`); an
  instant may be compared with `none`.
- Parameters and the result have the types of a message's fields without a window, and are not instants or timeline
  values (`type.read_type`).
- **Checked in every state.** Every read is evaluated in every reachable state, for every value of its parameters. A read
  that fails there (a division by zero, a result outside its type or `none`) is a `runtime_error` whose detail names the
  read and its arguments. An opaque or ordered parameter takes each value of the variables, each new value an earlier
  parameter took, and one more new value (an ordered one in each gap), which gives every pattern of equality and order. A
  read with more combinations of arguments than the state budget, in a state the search reaches, is `inconclusive`
  (`limit.read_arguments`), and so is a state where the client has more choices than that of the arguments and senders
  of the reads the properties and goals name, together, or more than 67,108,864 whatever the budget. `viz run` has the same budget for the
  arguments of each read, evaluated in each state of its run; it makes no list of the client's choices (it shows a read
  once, with the types of its parameters, or draws one value of each), so neither limit on them applies to it.
- **The event.** `cli@Total(v)` is "the client of `cli` read `Total` and got `v`": the parameters, then the value. It fits
  where an event fits, and names no conversation (`type.read_key`), since a read is of the whole component. The client
  may read at any state; that moves the monitors and nothing else, and does not count as a possible action in the checks
  on a state. The checker explores only the reads that a property or a goal names.
  The runtime evaluates a read only when it is asked for one, and runs no monitor at it: `rt.read` and a read over HTTP give the value and
  record nothing. So a property that a read breaks is told by `viz check` and by `viz run`, and not at run time.
  And a property that asks for a read before another event (`cli@Total precedes cli!Ok`) is judged at run time as if no read had
  come: the runtime refuses that event, where `viz run` takes it. Not in a program that is proved: a run without its reads is a run
  of the model as well, so the property holds in it.

### Senders

```
type Role = enum { Customer, Support }
service Shop {
  provides cli: Cart max 4 from Role
  allow {
    cli?Add by Customer
    cli@Total by Customer or Support
    cli@Line by any
  }
}
component … { on cli?Add(item, qty) from who { … } }
```

`from T` after the contract of a `provides` port says that each message the component receives there, and each read, has a
sender of type `T`: an enum (roles) or an opaque type (an identity) (`type.sender_type`). On such a port `allow` lists
every message the component receives and every read exactly once (`type.sender_unlisted`), with its senders: values of `T`,
or `any`, the only form for an opaque `T` (`type.sender_value`).

- The peer chooses the sender with the message or the read, among those `allow` lists: a value of the enum, or an opaque
  value as for a field. A copy keeps its sender.
- A handler may bind it: `on cli?Add(item, qty) from who`. An event may name it: `cli?Add from Customer` matches that sender,
  and `cli?Add from who` binds it, where an event's fields are bound and an event it is compared with uses the name too; a
  name that is neither would match every sender, and is refused (`type.sender_value`).
- The sender type has no value named `any`, and no message the component receives there and no read has a field named `from`.
- In a trace the sender is the last value of the message or the read, shown as `from=…`.

### In the runtime

```ts
const d = rt.receive("cart-7", "cli", "Add", ["#milk", 2], { id: "r1", key: "#tab", sender: "Customer" });
d.reply;                                                     // { message: "Added", id, fields: { total: 2 } }, or absent while it waits
rt.read("cart-7", "cli", "Line", ["#milk"], { sender: "Customer" });
```

- **A request has an id**, the same on every retry; one without it is malformed (`BadMessage`). The first arrival runs a
  step. A later one runs nothing, whatever the clock reads: `outcome` is `replayed` with the same `reply`; `pending`
  while the request has none; or the refusal it got, with `replayed: true`. The runtime remembers a request as long as its
  id: with `retention`, by its count, and never drops one that waits. (`retention: { ids, records }` of `new Runtime` and `serveHttp`: for each port `ids`, how many of the ids seen are kept, the oldest dropped first and none that has a record, and
  `records`, how many `dedup` records are kept besides those that a copy within the budgets can need. A copy whose record has gone is not run while its id is kept, and is a new message once the id has gone too: so give `ids` a number that no copy comes behind. "Keys, conversations and instances", `dedup`, has the rule.)
- **A reply is given, not sent.** `Delivery.reply` is the reply to the request just received; `Delivery.replies` has
  every reply the step sent, each with its `port`, `key` and `request` (the id), also from `fire`, `timeout` and a
  backend's message. They are not in `sent`, not handed to `output`, and need no `settle`.
- **A client that leaves its contract** is refused, changes nothing, and is reported as the breach `client_deviation`, once
  per request id for each of its kinds: a request the protocol does not take in its state, the name of a reply included
  (`rejected`, `reason: "protocol"`; one with an instant, a date or a timeline value outside its window is `late` or
  `window` whatever the state is, and is not reported), and an id used again with another content, conversation or
  sender (`rejected`, `code: "runtime.id_reuse"`; never the other request's reply).
- **A used key**, under `key fresh`: a request that opens a conversation with the key of one that closed is refused
  (`rejected`, `code: "runtime.key_reuse"`), changes nothing else, and is reported as `client_deviation`, once per
  request id. The key is remembered while a request taken in its conversation is on record, or the instance's state
  holds it: without `retention`, for ever; with it, as long as its requests' ids. A key that is not remembered is taken
  as a new one, with no report. The proof assumes that no client does this: the checker's never opens a used key. A
  property that compares the two conversations of the key, such as `at_most 1` for each key, may be false of such a run.
  Give each conversation a new key, and leave `retention` out where you do not write the clients. With
  `retention`, a retry that comes after its request's id was dropped is a new request, so a late retry of an opening
  that was taken may be refused, and reported, as a used key: a client must not ask again past the retention.
- **The end of the range of dates.** A request whose `within` does not end before the range does is refused as a violation of kind
  `outside_date_range`, and reported once per stretch, by port and message; it is not remembered.
- **The sender** is given by the host, which authenticated it, to `receive` and `read` on a port with `from`. It is
  checked before anything of the instance is read. One that `allow` does not list for the message, as nobody is for the name
  of a reply, is a `RuntimeError` of code `runtime.sender_refused`, and leaves nothing, its id included; one that is no
  value of the type, or none, is the breach `sender_form`, and the call throws.
- **A read** gives the value on the state between steps (the initial state for an entity that has received nothing). It
  changes nothing, and calls nothing of the host but `instanceKey`, for the key of a `per` component's entity that has
  received nothing, and `onOccurrences` and `onBreach`, for a sender that is no value of its type. One made by a host
  callback during a step of the same entity is refused (`runtime.reentrant_delivery`); `onViolation` of a refused step
  and `onBreach` may read.

### In the durable runtime

```ts
const { value, version } = service.runtime.read("cart-7", "cli", "Total", [], { sender: "Customer" }); // service: what serveDurable gave
```

The runtime of `serveDurable` runs reads and senders as above, with these differences. The sender is checked before the store is read, also
for each message of `receiveUnit`, before any of them runs; one that is no value of the type is reported to `onBreach` with no id
and is in no commit. A read gives the value on the state of the last commit and its `version`, the number of commits of the
instance over every run (0: none). It writes nothing, and is refused when another run has taken the store over (this one then stops),
when the store does not hold what was committed (the instance is quarantined), and when the instance was stored under other
rules of a time zone (`runtime.tz_stored_mismatch`).

### Over HTTP

```ts
const shop = await serveHttp(generated, { externals }, {
  peers: { bank: "http://bank.internal" },
  authenticate: async (r) => (r.port === "bank" ? secretOf(r) : roleOf(r.headers.authorization, r.entity)),   // a sender, or null
  cors: { origins: ["https://shop.example"] },
});
```

`serveHttp` answers a program that has a read or a sender, and any program whose host gives `authenticate` or `cors`, as
this section says; every other program as "Generating code and running it" does.

- **A read** is `GET {base}/v0/{entity}/{port}/{Read}`, each parameter once in the query, in the wire form of a message's
  field (`?item=%23milk`), and no body. The answer is 200 `{"read", "value", "version"}`: `version` is the number of steps
  that the instance committed in this run of the adapter, which the header `Viz-Store` names, so two answers with one
  version saw one state.
- **The order of the checks.** A request gets the answer of the first check it fails: the path and the method (404, also for
  a message that the component sends; 405; and 400 for a target with a character that is not visible ASCII, which is percent-encoded, and in `serveDurable`
  for a name of an instance over 256 bytes of UTF-8); a page's `Origin` (403, `runtime.origin_refused`); its size and its shape (413,
  400; the body is UTF-8 and JSON, no object of it gives a key twice, and each
  number of an `ordered` field is the one that its double is written as: `9007199254740993` and 2^60 are sent as strings); `Viz-Contract` (409, `runtime.contract_mismatch`); `authenticate` (401, `runtime.unauthenticated`); `allow` (403,
  `runtime.sender_refused`). Only then is anything of the instance, or of an earlier request, read. None of these
  leaves anything.
- **`authenticate(request)`** gives the request's sender (`"Customer"`, or an opaque value, `"#ana"`), or a promise of it, and
  `null` to refuse it. It is given the method, the
  path, the headers, the body's bytes, and the entity, port and message or read: the place to say who may use which
  instance. It is asked for every request, also on a port without `from` (a backend's, say): without it, any client that
  reaches the server may answer in a backend's place. There, what it gives is a string, a number or a boolean, which the
  component does not see: it tells one caller from another. **The same caller must get the same value each time** (its name,
  not a time or a token that is renewed): its retries are known by it. A value outside the port's sender type, or none, is
  the breach `sender_form`; that, a value of another kind on a port without `from`, a throw, and no answer in 10 s are a
  500, and the request is not run. A service with `from` does not start without it.
- **`cors`**: the pages that may call, each origin as a browser writes it; none without the option. What is refused is a
  request that has an `Origin` not on the list: a browser sends one with every `POST`, that of a page of the server's own origin
  included, and with each request whose answer a script of another origin could read. It sends none with a `GET` from a page of the server's own origin,
  nor with one whose answer no script can read (an image's address, say): such a read is answered as any client's, so what
  keeps a read from those who may not have it is `authenticate` and `allow`, not `cors`. A preflight is answered with no other
  check. Every answer that the adapter gives to a page on the list has the CORS headers, whatever its status, and never allows
  credentials: a cookie is not sent. No answer of the adapter may be kept by a cache. A request that Node.js refuses before the
  adapter has it (400, 408, or 431 for a request line and headers over 16 KiB, a read's parameters included) has neither: to a
  page it is a network error.
- **`Viz-Contract`**, when a client sends it, is the hash of the contract it was made for (`contractHash(port)`, of
  `vizlang/runtime/http`), over what a client relies on: not the names of types, nor the senders.
- **An answer to a message** has `outcome`, and `reason`, `code` or the violation's kind, property and code when there are, and
  nothing else: not the step's events, its messages' ids, the protocol's state, a breach or a host's error, which may be of
  other callers. The statuses are those of the adapter's section. What the caller is not told goes to
  `onRequestError(e, request)`, by default standard error: an error of `authenticate`, of a step or of a hook the step called,
  and a breach or a refused step that no `onBreach` or `onViolation` was told of (see "A function of the host that fails").
- **A unit** (`POST {base}/v0/{entity}/{port}`: the messages that one step of a peer sent on one queue; its form and its
  answers are in the adapter's section) is asked for once, with `event` empty and its messages in the body; `allow` is asked
  for each of its messages before any of them runs.
- **A retry** with the same `Idempotency-Key` gets the first response, as in the adapter's section, but only for the same
  sender, the one that `authenticate` gave, on a port with `from` or without: another's request with that key is a request of
  its own, and no `Message-Id` is taken for a copy of another sender's. The key of another request, of another message or content, is 409 `runtime.id_reuse`. The
  adapter keeps the last 1,024 responses of each sender on each instance's port, and drops those of one unit together. (`Message-Id` alone does this for a message that was taken, on the ports that the adapter's section names.) The runtime's memory of a `Message-Id` is not
  kept by sender: it has a number of ids and `dedup` records for the port, which the messages of every caller fill, so a retry
  by `Message-Id` alone that comes after many others' messages may run again. A client that may retry late sends `Idempotency-Key`. Without `authenticate` nothing tells one
  caller from another: they share the keys, the ids and the 1,024 responses of the port, so one may get, or push out,
  another's. Give `authenticate` where callers do not trust each other.
- **`Conversation-Key`** is needed on a keyed port, but not on one keyed by the instance (a `provides` port of a `per`
  component), whose conversation is the entity's. One given there, with a message or a read, must be the instance's own key: another is 400, after
  `allow`, and nothing is run or told.

**`serveDurable`** answers the same programs in the same way (docs/design/item9-proof.md, 3.11), but for this:

- **A read** is of the last committed state, and its `version` the instance's count of commits over every run of the store
  ("In the durable runtime"). Nothing is read from the store before `allow`, and a request refused before it writes nothing.
- **A unit that is partly on record** is refused, and nothing of it runs (500 `runtime.recorded_not_run`, with a breach). The messages of a
  unit are on record from one commit, so no VIZ sender makes such a one. `serveHttp` keeps an answer for each message, and runs the rest
  of it (the adapter's section).
- **A VIZ peer** is asked for too: with `peerAuth` keys, `request.peer` is the store that its signature verified, and
  `request.headers` has only those that the signature covers (the string signed has `Viz-Contract` and `Authorization` when the
  request does). Under `"none"` nothing is verified, and `peer` is absent. A host that could not say who a peer is (a throw, no
  answer in 10 s) gives it a 503, so that it keeps its unit; a client gets a 500.
- **A fencing header with an `Origin`** is 403 `runtime.peer_unauthenticated`, for every program and under `"none"` too: no VIZ
  peer is a page. A VIZ sender keeps the unit.
- **Ids.** `Message-Id` and `Idempotency-Key` are one id (an empty `Message-Id` is none), on record in the store, and each caller's ids are its own when the host gives `authenticate`: no
  text given as an id names another's, and the id of a message of a unit that begins with a line feed is refused (400). A
  retry is answered from the record, as in the adapter's section. An id used again for another message or content, or in another conversation, is 409
  `runtime.id_reuse`, and nothing runs, on a port that the component requires too, and for a unit with one such id; it is compared while the first one's record is kept (`horizon`).
- **When a host starts to give `authenticate`**, the ids already on record are of nobody known. A request with one of them does not
  run, and is answered 409 `runtime.received_before`, with nothing of what became of the first: who asks may be another
  caller. The client then does not know the outcome of its request: it finds out by a read, or asks its user, and does not send the
  request with a new id before that, which may do it twice. A unit of a VIZ peer whose store the record names is answered
  as a retry.
- **When a host stops giving `authenticate`**, the start fails with `runtime.callers_unnamed`, before anything is run: the ids on record are by caller, and
  no client could be told any more what became of a request taken before. The store, and a run that serves it, stay as they were, unless the start could not see this before its fence: a commit marked the first such instance
  between its look at the store and the fence, the look failed three times, or the store is one of the host's that can be read only once it is
  fenced and has no `look`. Then that run is over. `unnamedCallers: true` goes on all the same, with a notice at each such start: a request with an id that is
  on record under any caller does not run, and is answered 409 `runtime.received_before`, but to the VIZ peer whose store the record names, which is answered as a retry; the first one refused in a run is told by `onNotice`. When the host gives `authenticate` again,
  each caller's ids are its own as before, and those received meanwhile are of nobody known. That a caller keeps its name, across starts too, is the
  host's to see to: under another name its retries are another caller's.
- **Answers written before the body is read** (404, 405, 413, a preflight, `runtime.origin_refused`) have no fencing header with
  `peerAuth` keys. A run that a later one fenced answers nothing, and closes the connection.

How many requests a caller may make is the host's to limit. Each costs its own size, and a message that is taken one step.

### Describing the service (OpenAPI)

`viz openapi [--adapter serveHttp | serveDurable] [--out FILE] [--json | --text] <service> <component>` prints the OpenAPI 3.1
description of the service over HTTP, as JSON, or writes it to `FILE`: a path for each message that the component receives and
for each read, with the exact form of each value (JSON Schema 2020-12), the headers, and the answers. With `--json` it prints `{"result": "described", "code": "gen.described",
"adapter", "document"}`, the description as a string (or `"file"` in place of `"document"` with `--out`). The same sources give the same description, byte for byte.

- **What it says is what the adapter does.** The adapter's checks of a request's form and the description are read from one table. A request has a
  right form when it is valid against the description and keeps each rule of `x-viz-rules`, and only then; what remains is who sends it (401), what that
  sender may do (403), and the state of the instance.
- **`x-viz-rules`** has, as data, what OpenAPI has no words for: the largest body, the encoding, a key given twice, the form of a query, which headers go together. Each rule has the status
  of its refusal. **`x-viz-numbers`** says how a number is read (as `JSON.parse` does): a number of an `ordered` type that is not the one its double is written as is refused, and is sent as a string.
  **`x-viz-http`** has the statuses that Node's HTTP server gives by itself, with no body, to what is not HTTP/1.1 or has more than 16 KiB of path and headers: a client concludes nothing from them.
  **`x-viz-answers`** has a row for each answer, with what a client may conclude from it on a first attempt and on a retry: `definite`, `transient` (ask again with the same id) or `unknown`.
  A unit of messages is answered 200 also when some of them, or all, were not taken: a client that sends units reads the outcome of each in `deliveries`.
- **The adapter.** Each of `serveDurable` and `serveHttp` gives answers that the other does not (412 for a VIZ peer whose run is over, say), so the description is of one of them (`x-viz-adapter`): the one named, else `serveDurable` for a
  service declared `durable` and `serveHttp` for any other. It is of the checks of this section. A program without reads and senders whose host gives neither `authenticate` nor `cors` is
  served as "Generating code and running it" says: every request described here is taken there too, but `Viz-Contract` is not read, and the answers have more members, such as the cause of a
  rejection in `error`.
- **A service that the adapter does not start** is an error, `gen.openapi_not_served` (exit code 2): one with a port with request clauses, one whose component is the
  client of a contract with request clauses or reads, and one with `log` that the adapter refuses (see "Logs").

## Semantics (what the checker explores)

The checker explores a state graph. This section gives the state and one rule per action: every successor of a
state comes from exactly one rule below, and nothing else changes a state. The rules are what the checker and the
reference explorer of the differential test both implement. The step function (`packages/vizlang/src/run/step.ts`)
implements them with one case per rule, and the reference explorer is breadth-first search over it.

### The state

- The component's variables.
- For each port, two protocol states: the **component's** (it moves when the component receives or sends on the
  port) and the **peer's** (it moves when the peer sends or receives). They differ while messages are in flight.
- For each port, two FIFO queues of messages in flight: **to the component** and **from the component**. A
  message made by a fault is marked as a **copy**. Copies do not count toward the `queue` limit.
- For each `provides` port, the last message its client sent (for the resend fault).
- For each port with `key fresh`, the keys of its closed conversations that are somewhere else in the state.
- The fault budgets left: one per fault of `faults { … }` (see "Faults"); an `any` budget is never spent.
- One monitor per property and one position per goal.

In the initial state, the variables have their initial values, every protocol state is `initial`, the queues are
empty, the budgets are full and no monitor is armed. An error while computing the initial values is a
`runtime_error`.

### Actions

Each rule applies to one port at a time, for every port of the service.

1. **The peer sends.** The peer of a port is the client of a `provides` port and the provider of a `requires`
   port. If its queue to the component has fewer than `queue` messages that are not copies, it may send any
   message that its protocol state allows in its direction (`?` on a `provides` port, `!` on a `requires` port),
   with any value of each field (see "Values"). The message joins the end of the queue to the component and the
   peer's protocol state moves. On a `provides` port, it becomes the client's last message. On a port with senders, the
   peer chooses the sender too, among those `allow` lists (see "Requests, reads and senders").
2. **The peer receives.** The first message of the queue from the component leaves the queue.
   - If it is a copy, the port is a `requires` port and the message is `idempotent`, the provider discards it.
     Nothing else changes.
   - Otherwise, if the peer's protocol state allows it, that state moves. If not, the peer ignores the message.
3. **The runtime discards a copy.** On a `requires` port, if the first message of the queue to the component is a
   copy, it leaves the queue. Nothing else changes. On a `provides` port, a copy is delivered like any message
   (rule 5), because a network copy and a client resend are the same message.
4. **The runtime rejects a message.** If the first message of the queue to the component is not discarded by rule
   3 and the component's protocol state does not allow it, it leaves the queue and is rejected (an explicit
   error to the sender, outside the model). Nothing else changes, and no event happens.
5. **The component receives.** Otherwise the first message of the queue to the component is delivered, in one
   atomic step:
   1. It leaves the queue, the component's protocol state moves, and the event `port?Msg` happens (see
      "Events").
   2. If the component has no handler for it: `missing_handler`.
   3. The handler runs. Each call to an external predicate returns `true` or `false`; every combination of
      results is a separate successor. An integer assigned or sent outside its range is a `runtime_error`. The
      search lists at most 12 results of one run (calls a `pure` external answers from its memo do not count): a
      run that needs a 13th is cut (0.2, D6). The cut action counts as enabled at that state, no other run of it
      there is listed, and the search goes on elsewhere; a search that met a cut and found no violation ends
      `inconclusive` (see "Checker output"). This is a bound of the search, not of the program: `viz run` and the
      runtime answer every call.
   4. Each `send port!Msg(args)` of the run, in order: if the component's protocol state of that port does not
      allow it, `send_outside_protocol`; otherwise that state moves. Then, if the queue from the component
      already holds `queue` messages that are not copies, `queue_full` (but the last answer to a broker, an `Ack` or a
      `Nack` after which the component has nothing to send in that conversation, needs no place). Otherwise the message joins the end of
      that queue and the event `port!Msg` happens.
   5. The variables take the values the run left.
6. **The network loses a message (fault).** If `loss` is above 0, on a `provides` port, any one message of either
   queue, a copy or not, leaves it. `loss` goes down by 1.
7. **The network duplicates a message (fault).** If `dup` is above 0, on any port, a copy of any message of
   either queue that is not itself a copy joins the end of the same queue. `dup` goes down by 1.
8. **The client resends (fault).** If `dup` is above 0, on a `provides` port whose client has sent a message, a
   copy of the client's last message joins the end of the queue to the component, even if the original was
   already delivered. `dup` goes down by 1.

With the 0.1 faults (see "Faults"), rules 6 to 8 use the budget of their kind that covers the port, and:
- **Out of order.** Rules 2 to 5 may take any message of the queue, not only the first, under `order none`, or
  with a `reorder` budget left on the port: taking one that is not first spends one fault. The step's `act` has
  `index`, the message's position (1 for the second). On a `requires` port and, for the messages to the component,
  on a `dedup` port, a copy can be told apart: one that arrives before its original is the message, and the
  original, still in flight, becomes the copy. Elsewhere nothing tells the two apart: the copy is one more message,
  and the original keeps its place among the `queue` messages until it arrives.
- **Requests, reads and senders (0.2).** A port with a request/response contract changes rules 4 and 5.4, and the client
  of a contract with reads has one more action (`{"type": "read", "port", "read", "values"}`): see "Requests, reads and
  senders".
- **Loss on a `requires` port.** If the network loses an original whose copy is still in flight, the copy is the
  message now (it is the first of the two to arrive).

### Events

An event is `port?Msg` (rule 5.1) or `port!Msg` (rule 5.4), with the message's field values, or (0.1, F7) the
outcome `p(args) is v` of a call to an external predicate, in the order of the handler, or the read `port@Read` of a
client. At each event every
property monitor and every goal moves, in declaration order (see "Properties" for what each form checks). A
property that fails is a violation of kind `property` at that event, and the step stops there.

### Checks on a state

These apply to every reachable state, after its successors are computed.

- **Reads.** A read of the component that has no value in the state, for some argument: `runtime_error`. In a program with
  reads, and in one with `time`, all these checks come before the state's actions, as in `viz run`.
- **Obligation.** If no action other than a fault or a client's new message (rule 1 on a `provides` port) is
  possible, and an `after A respond B` has seen an A without its B: `obligation`.
- **Deadlock.** If no action other than a fault is possible, and on some `provides` port the component's protocol
  state has outgoing transitions and all of them are sends (`!`): `deadlock`. On a port with `redeliver` a new message is possible only
  where the port has a place, and the end of a message that had its last delivery is possible ("Brokers").
- **Goals.** After the whole graph is explored, each `goal` must have reached the end of its sequence in some
  reachable state. Otherwise: `unreachable_goal`.

### Search

- The search is breadth-first, so a violation found has a shortest trace (on a service with a port with `redeliver` it can be
  longer: the search takes some answers to the broker first, and replaces a message that it forgot by the one that was sent).
  Successors are computed in a fixed order
  (ports in declaration order, rules in the order above), so the result is the same on every run.
- **State budget.** The search stops with an `inconclusive` result when it has found more states than its
  budget: `--max-states N`, 10,000,000 by default. That
  result is about resources, not about the component: it gives the budget (`max_states`), says how to raise
  it and names the variables whose values keep growing. The budget can run out in the middle of the
  successors of one state; the search then keeps no more states, but still checks that state, and a
  violation it shows is the result, the same one a larger budget gives. There is no time limit, and no result
  depends on the machine. The budget does not count the runs of one step: past 1,000,000 of them, or N when it is given
  and larger, the search stops as `inconclusive` with the code `limit.step_runs` ("What the checker explores with
  collections").
- **Parallel search.** `viz check --workers N` (off by default) expands the states of the
  search without time on N worker threads, and merges what they find in the order of the serial search: the result,
  the counts, the counterexample and the output are the serial ones, byte for byte; only the time and the memory
  change. One exception: a state whose expansion is at the edge of the main thread's stack may finish on a worker
  (whose stack is about half main's depth, so this is rare) and give a verdict where the serial search ends with an
  internal error (docs/limitations.md). N is a whole number from 1 to 64; 1 is the serial search. The search with time, the
  forms of 0.x and `--engine bdd` stay serial.
  The design and its proof are in docs/design/item11-parallel.md.
- **Entities.** One component instance stands for one entity. The runtime routes by identifier; there are no ids
  in the model.

## Values

The checker never samples. It keeps the number of states finite in three ways, chosen from the program:

- **Opaque values.** A component can only move, store and compare them with `==` and `!=`, so what matters
  in a state is which of its opaque values are equal, not their names. The environment sends either a
  value present in the state (in a variable, a message in flight, a property monitor) or a new one, and
  the checker treats two states that differ only by a renaming of their values as one state.
- **Integers used like opaque values.** The checker follows how integer values flow through the program:
  assignments, sends, received fields, comparisons and the values that properties bind. A group of places
  whose values are only moved, stored and compared with `==` and `!=`, with each other or with constants,
  is handled like an opaque type. The constants of the program keep their value, and the ranges of the
  group still count: the constants and the bounds of every range in the group cut the numbers into
  regions, values are renamed only within a region, and a new value exists in a region only while it has
  an unused value. A value that leaves a range is still a runtime error.
- **Other integers.** When a group is compared with `<`, `<=`, `>` or `>=`, or used with arithmetic, the
  environment sends every value of each field's range. This is exact, and it costs states in proportion
  to the range; when the state budget runs out, the `inconclusive` reason names those fields.

A counterexample shows the values of one real execution: each new opaque value gets a name not used
before in the trace (`#1`, `#2`, `#3`…), and integers show the values sent.

### Engine E4: wide integer ranges (0.1)

`viz check --engine bdd` checks with engine E4, which keeps the integers of a state as a set, in binary decision
diagrams (BDDs, built in, with no dependency), instead of listing them value by value. A range such as
`int[0..1000000000]` costs the bits of its values, not their number.
- **Same semantics.** E4 runs the step function of `viz run`, with the integers of each state replaced by
  placeholders. The handlers run over bit-vectors: `+` and `-` are circuits, and each comparison, each range check
  and each check that an external's argument is an exact integer is tried both ways, each under its condition. The
  verdict is the default engine's. The differential test compares
  both on random programs (`test/differential/run-e4.ts`, with `--opaque` on programs with opaque values, with `--dates`
  on programs with dates, with `--clock` on programs that read their clock, and with `--edge` on ranges at 2^53 - 1 and
  -(2^53 - 1)).
- **Opaque values.** They are not in the sets: a skeleton (a state without its integers) keeps them, renamed as in the
  default search ("Values"), so two states that differ only by a renaming have one skeleton. A peer's message takes, in
  each opaque field, a value present in the state, a new one that an earlier field of the message took, or one more new
  one. `==` and `!=` between opaque values are decided on the skeleton. The proof is in
  [design/item5-proof.md](design/item5-proof.md) (PO7).
- **Dates.** A date is the index of its unit, so its range costs bits, not units; `none` and the values of `duration`
  types stay in the skeleton, as an enum's do. The arithmetic, the comparisons and the range checks are those of
  integers. A calendar function is a table, made with the calendar itself and checked at every date of the interval its
  argument can take (for `add_months`, for every number of months of its interval too); its errors are the default
  engine's, a date beyond the calendar included. The calls that a check's tables take are counted before they are made:
  beyond `--max-states`, the search stops as `inconclusive` (`limit.e4_calendar_calls`). Tables that only runs after a
  cut read (rule 5.3), which the search does not list, are not in that count; their calls are bounded by as many again.
  A program with a clock of dates can take two searches, each with these two bounds: a check makes at most 4 times
  `--max-states` calls. The dates of a named zone are values like the others. The proof is in
  [design/item5-proof.md](design/item5-proof.md) (PO8).
- **The clock of dates**, in a program without `time`. The boundaries of all the clocks are one list, and a state holds
  the number of those passed: one more integer of the sets. A run starts at any instant ("The clock of dates"), and
  `now(D)` and the windows are read from that number. The list is bounded as the default search bounds the starts of a
  run (`limit.date_stretches`). A proof has the same `range`, and a counterexample the `start` that the default search
  writes.
- **Counterexamples.** A failure is found at the first breadth-first level where it is possible. Its witness picks
  values in the failing set and a predecessor at each level before. `viz run` replays it, so the counterexample has
  the usual format, with concrete values, such as `Set(n=500000001)`. At one level, E4 reports a check on a state
  before a step's failure.
- **Output.** The result has `"engine": "bdd"`; `states` counts skeletons.
- **Subset.** The forms of 0.x: integers, enums, bools and opaque values, `+` and `-`, plain ports, faults, externals
  that are not `pure`, dates and values of `duration` types, and properties that bind no integer and no date field (they
  may bind opaque ones). `now(D)` and the windows of received fields are taken in a program without `time`. Any other
  program is refused, with an error that says why; it is checked without `--engine`.
- **Cost.** Sets that relate many integers can grow large. The search stops as `inconclusive`, with `"engine":
  "bdd"`, beyond 4,000,000 BDD nodes (checked as each node is made), beyond 64 integer places in a state, or beyond
  `--max-states` skeletons (the same default as the other engines).

## Checker output

`viz check [--max-states N] [--timing] [--engine bdd] [--workers N] [--accelerate] [--brokers MODE] <service> <component>` prints one JSON object on stdout. The exit
code is 0 for `proved`, 1 for a violation, 2 for an error (a syntax or type error, an unreadable file, a
usage error, an output that cannot be written), 3 for `inconclusive` (a limit was met, which `reason` and `code` name: the state budget, the runs of one step, a handler run that was cut, …) and 4 for an internal error (a bug in
the checker, never a verdict on the component). The output is the same, byte for
byte, on every run and every machine; `--timing` adds `ms`, the time the check took, after `transitions`
(proof), `states` (violation) or `max_states` (inconclusive).

- `{"result": "proved", "states", "transitions", "properties", "goals"}`, and `faults` when the service declares a
  fault budget above 0 (see "Faults"), `range` when a program reads a clock of dates, and `tz` when it names a time
  zone (see "Named zones"). A service with the forms of "Requests, reads and senders" adds `requests`
  (`[{"port", "request", "replies", "else", "within_ms", "property"}]`, with `serve_within_ms` when the port says `serve
  within`), `reads` (`[{"port", "read", "params", "type"}]`, each parameter `{"name", "type"}`) and `senders` (`[{"port",
  "type", "allow": [{"event", "by"}]}]`, `by` a list of senders or `"any"`), each present only when it is not empty.
  `assumes` (`[{"assumption", "ports", "text"}]`) lists what the proof rests on and the program does not say: for a service with a port with
  `redeliver` or `log`, the duties of the broker and of its adapter (see "Brokers") and of whoever connects the log (see "Logs"), and for a
  `per` component that requires a port, what its peer does (see "Keys, conversations and instances")
- Every result of a `durable` service that lacks part of its profile has `warnings`, a list of texts (see "Durable
  services"), and so has every result of a service where `viz check` found, from a contract, that two services can come
  to wait for each other (see "Contract timeouts" in "Time"; no warning is no proof that they cannot), and every result of a
  service with a port whose broker can send a message again without end once its window has passed (see "Brokers"; nothing is
  said of a window that reaches back), and every result of a program that reads a log and can send the `Ack` of a message with a window in
  a later step than the one that took it (see "Logs"), and every result of a `per` component with a property `for each` value that its instances can break
  together (see "Keys, conversations and instances")
- `{"result": "violation", "kind", "detail", "property", "steps", "states"}`, where
  `kind` is one of `property`, `send_outside_protocol`, `queue_full`, `missing_handler`, `runtime_error`,
  `too_many_conversations` (0.1, see "Keys, conversations and instances"), `deadlock`, `obligation` or
  `unreachable_goal`, and `property` names the property for the kinds
  `property` and `obligation`. Each step in `steps` gives the `action`, the `events`, the `externals`
  chosen (`call` and `result`), and the state after it: `variables` (in declaration order, in every
  step), `protocol` (the component-side protocol state of each port) and `in_flight`. Every step after
  the initial state also gives `act`, the action as data, which `viz run --trace` replays (see "Running a
  component").
- `{"result": "inconclusive", "reason", "states", "max_states"}`: the state budget `max_states` was
  exhausted after `states` states. When a handler run needed more than 12 external results (see
  "Semantics", rule 5.3), the result also has `cut`, the first such run (its action and its call), and no
  violation was found: a violation found anywhere is reported instead. Its trace is rebuilt from the initial state;
  when that needs more runs past a cut than the state budget, or a step with more runs than the search lists, the
  result is `inconclusive` (`limit.trace_rebuild`), and its `reason` names the violation found. The last step of a
  trace, and no other, can have more than 12 external results (those of a memo, marked `memo`, not counted): the search meets a runtime error in one entry of a collection first, and
  the run that `viz run` takes, in the order of insertion, makes the calls of other entries before it.
- Every result except an error has `external_call_bound` when some handler calls an external predicate (0.2): for
  each such handler (`port?Msg`, or `Timer?`), the most external calls one run of it can make, the sum over its call
  sites of the product of the capacities (`max N`) of the loops and aggregates around each site, an `if` counting
  its condition and its larger branch. The arithmetic is exact: a bound above 2^53 - 1 is a decimal string.
- With `--brokers native` or `--brokers reference` (0.2), every result except an error has `search`: `{"brokers"}`, the
  mode, and for `native` also `ports`, one entry for each port with `redeliver` or `dead_letter`, in the order of the
  service: `{"port", "searched_by", "layers", "not_built", "failed"}`. `searched_by` is `reference` while `layers`, the
  reductions the search made on the port, is empty, and `native` otherwise; `not_built` lists the reductions whose
  conditions hold and that this version does not have (`C`); `failed` lists each condition that fails,
  `{"condition", "reason"}`, with `condition` one of `NB`, `bound` and `c1` to `c5` (see "Brokers"). Without the option the
  search is the reference one and there is no `search`. With `reference`, or when no port has a reduction, the rest of the
  output is the same as without the option.
- `{"result": "error", "errors": [{"phase", "message", "line", "column", "file", "code", "rule"}]}`: syntax errors have
  `phase` `syntax`, type errors `type`; `file` is `service` or `component` when known. Lines and columns count from
  1, columns in UTF-16 code units.
- `{"result": "internal_error", "message"}`, exit code 4: the checker failed, with details on stderr. It is
  printed whenever the process can still write; when memory runs out, Node ends the process with its own
  code (134 on most systems) and nothing is printed.

Codes (0.2). Every object the command line prints has `version`, the version of viz that printed it, as its last
key. Every error,
runtime error (`kind` `runtime_error`), `inconclusive` result, warning and stop has `code`, a stable dotted name
listed in [codes.md](codes.md) (and shipped as `vizlang/codes.json`); codes are only added, never renamed, removed or
given another meaning. A guard that no program reaches, a bug of the checker if it fires, has no code. An error also has `rule`, the section of this reference its rule is in (`spec.md#anchor`),
and, when its message has parts a program may need, `values` (for example `{"contract": "D"}`). An error may have
`fix`, `{"text"}` and, only when the fix is certain, `"edit": {"line", "column", "length", "text"}`: replace `length`
code units at that place with `text`. A runtime error has `code` and `values` after the keys above; an
`inconclusive` result has `code` (`limit.*`) after `max_states`; the warnings have `warning_codes`, one
`{"code", "values"}` for each text of `warnings`, in the same order. The codes add keys; no key above changes.

A usage error prints `{"result": "usage_error", "message", "code"}` on stdout, and a file that cannot be read or
written `{"result": "file_error", "message", "file", "code"}`; both keep their text on stderr and exit with 2.

**An output that cannot be written in full** ends every command with 2, whatever its result, and one line on stderr: `viz: cannot write the
output: ` and the code of the system's error. It is so when the reader closes the pipe before the end, as `head` does in `viz run --seed 1 --steps 1000 … | head`
(`EPIPE`; on Windows also `EOF`), and when stdout is a file that takes no write, or only a part of it (`ENOSPC` when the disk is full).
The exit code is that of a file that cannot be written, and not that of the result: to a caller that has not the whole output, 0 would say that all is
well, and 1 that the component has a violation. In two cases nothing tells the command that its output is lost, so the code is that of the result:

- *What is still in the pipe when its reader closes.* A pipe gives the error only for what is written after that. So a short output that nobody read, as
  that of `viz gen … | head` can be, or the end of a long one, is lost with no word.
- *A stdout that is closed from the start* (`>&-`). The command finds the null device in its place, as with `> /dev/null`, where nobody wants the output, and
  nothing tells the two apart. It prints nothing.

`--help` and `--version` print text. `--text` (on `viz check`, `viz run`, `viz gen` and `viz openapi`) prints the same result as
text for people, with the same exit code; the JSON stays the default.

## Running a component

`viz run [--trace FILE] [--seed S] [--steps N] [--max-states N] <service> <component>` runs the component one action at a
time, by the rules of "Semantics", and prints the run as JSON in the format of a counterexample: `steps`,
each with `action`, `act`, `events`, `externals`, `variables`, `protocol` and `in_flight`. It never reads
the clock, so the same input gives the same output, byte for byte.

- `--trace FILE` replays the steps of FILE first: a result of `viz check` or `viz run`, or a list of steps.
  Each step gives `act` and, if its handler calls external predicates, `externals` with each `result` in
  call order. A step without `act` (the initial state) is skipped. Replaying a counterexample prints its
  steps again.
- Then, without `--seed`, the run stops: `{"result": "stopped", "reason": "end of trace", "steps",
  "enabled"}`, where `enabled` lists the actions possible next (a peer's send lists its `fields`), those that a trace
  may take: the end of a unit of dates is none, since time that passes takes it. A step that would make an instant past
  2^53 ticks is listed, and refused when it is taken.
- With `--seed S`, the run goes on with actions, values and external results chosen pseudo-randomly from
  S, for at most `--steps N` steps (default 100), and stops with `reason` `step limit` or `no action enabled`.
  It does not draw the reads that no property or goal names, which change nothing: at a stop, `enabled` lists them too.
  With a clock of dates, time also passes to the end of a unit, and the run stops at the end of the range, where
  every step that would change something is refused: `enabled` lists none, but the moves of a timeline, which nothing
  can see any more.
- A handler that calls an external predicate whose result the trace does not give stops the run with
  `reason` `external result needed` and `needs` (the step, its `act` and the `call`).
- A violation, at a step or in the checks on a state, ends the run: `{"result": "violation", "kind",
  "property", "steps"}` (and `message`, `where`, `code` and `values` for a `runtime_error`; `where` is the line, such as
  `"line 4"`, when the error has one, as `viz check` prints it).
- A state with a read of more combinations of arguments than `--max-states N` (default 10,000,000, as for `viz check`)
  ends the run, unevaluated: `{"result": "inconclusive", "reason", "steps", "max_states", "code":
  "limit.read_arguments"}` ("Requests, reads and senders").
- A trace that cannot happen (an action that is not enabled, a value outside its type, more external
  results than calls) gives `{"result": "error", "message", "steps"}`, with the steps run before it.
- Every `stopped` result and every such error also has `code` (0.2, see "Checker output"): `stop.end_of_trace`,
  `stop.step_limit`, `stop.no_action` or `stop.external_needed`; `trace.invalid`, `trace.start` or `trace.decimals`
  (also for a seeded run when each step it could draw, with the values drawn, would pass the exact integers).

`act` is one of these objects (rule numbers from "Actions"):

| `act` | rule |
|---|---|
| `{"type": "env_send", "port", "msg", "values"}` | 1, the peer sends; `values` in field order, opaque values written `"#1"`, `"#2"`, … |
| `{"type": "env_receive", "port"}` | 2, the peer receives; with `index` (0.1), message `index` instead of the first; on a port with `redeliver`, with `"late_ack": "taken"` the broker takes an `Ack` whose delivery's time had ended (`lose` of that `Ack`), and with `"late_ack": "passed"` the first message, past such an `Ack` (a `reorder`) |
| `{"type": "deliver", "port"}` | 3, 4 and 5: the first message to the component is discarded, rejected or received; `index` as for rule 2 |
| `{"type": "lose", "port", "queue", "index"}` | 6; `queue` is `to_component` or `from_component` |
| `{"type": "dup", "port", "queue", "index"}` | 7 |
| `{"type": "read", "port", "read", "values"}` | the client reads the component's state (0.2, "Requests, reads and senders"): `values` are the parameters, then the sender on a port with senders; never a `key` |
| `{"type": "resend", "port"}` | 8, the client resends its last message |
| `{"type": "redeliver", "port", "key"}` | the broker sends again the message whose `Ack` it has not taken, or gives it up after the N sends of `dead_letter N`, with the event `~DeadLetter` ("Brokers") |
| `{"type": "advance", "ms"}` | time passes by `ms` (0.1, "Time"), in ms, with decimals |
| `{"type": "timer", "timer"}` | a timer fires, once due |
| `{"type": "timeout", "port", "msg"}` | a contract timeout fires, once due, and delivers `msg` |

With time, a `deliver` of a message with instants may have `times`, the offset of each instant after arrival in
ms (default: the start of its window), or `late: true` (also for a timeline value, see "Timelines"): an instant is outside its window and the runtime rejects
the message (a copy that a `dedup` record answers is replayed instead). `viz run` keeps a virtual clock that only `advance` moves; its ticks are as fine as the decimals of
the trace. The option `scale` of the API sets them, a power of 10 per ms. With one below 1 a tick is 10 ms or more, and the
run is refused (`trace.invalid`) when a duration of the program (the lag, a window, a timeout, the bound of a property, a
value of a duration type or a duration in a handler) or the end of a unit of its dates is no whole number of ticks: a timer
of 4 ms would fire with one of 1 ms. An `advance` or an offset of the trace that is none is refused at its step.

On a keyed port every `act` but `read` has `key`, the conversation's key, and a step may have `watch` (see "Keys,
conversations and instances").

Exit codes: 0 when the run stops, 1 for a violation, 2 for an error (as for `viz check`, with an output that cannot be written, and a trace that
cannot happen), 3 for `inconclusive`, 4 for an internal error.

## Generating code and running it

`viz gen [--out FILE] [--runtime MODULE] [--json | --text] <service> <component>` writes the component as a
TypeScript module, on stdout or to `FILE`. With `--json` it prints `{"result": "generated", "code": "gen.generated",
"module"}` instead of the module (or `"file"` in place of `"module"` with `--out`); with `--text`, a line.
It holds the type of each contract's messages (`PaymentMessage`, …), an `Externals` interface with one method
per external predicate, the service as data (ports, protocol tables, properties), and the component: its
variables with their initial values and one function per `on`. Each function does what the checker's
interpreter does for that handler: the same order of evaluation, the same bound checks, the same runtime
errors. The module imports only the runtime, `vizlang/runtime` (or MODULE), and is the same, byte for byte,
for the same sources and the same version of vizlang. A component that is the client of a contract with request clauses
or reads (on a `requires` port) is refused (see "Requests, reads and senders").

- **The version** (0.2, PO17). The module exports `version`, the version of vizlang that generated it (also in
  `generated.version` and in its first line). The runtime takes only a module of its own version: `new Runtime`
  (and `serveHttp`) given a module of another version, or one that records none (an older module), throws a
  `RuntimeError` with the code `runtime.module_version` (`values`: `module`, `runtime`). The generated code calls the
  runtime's helpers as the generator of its version wrote them, so after an upgrade of vizlang generate the module
  again (`viz gen`) from the same sources.
- **The order of a `for` and of an aggregate.** The generated code visits the entries of a collection in the collection's order (the
  order of insertion), the canonical order: it is one of the orders `viz check` explores, so every run of the code is
  a run of the model. It does not take `viz run`'s `order` (the `order` of `act`, "Maps, sets and loops"); a trace
  that picks another order for a loop or an aggregate whose body does not commute is a run of the model, not of the
  generated code.
  The statement that the generated code computes `viz run`'s step function (PO17) is made for the canonical order.
- **Agreement with the checker** (0.2, PO17). Each handler of the module gives what the interpreter gives on the same
  variables, message, external answers and clock: the same variables (compared strictly: never `-0` for `0`), the
  same sends and timers, the same external calls in the same order, and the same runtime error, with its message,
  code and line (`where`). Operands are evaluated in the interpreter's order before a value is refused: an
  external's arguments one by one (an argument beyond 2^53 is `runtime.beyond_exact` before the next is evaluated),
  both operands of a date operation or a comparison of instants or timeline values, and every argument of a calendar
  function, before a none among them is refused. The runtime's `Violation` of a `runtime_error` has `where`, when
  the error has a line (the HTTP adapter's peer still sees the kind, property and code only).
- **Validation** (0.2, PO17). Before it writes or prints a module, `viz gen` parses the text it wrote back, with a
  parser of the subset of TypeScript it writes (no TypeScript compiler is involved), and checks that every handler is
  the image of the component's handler under the rules of docs/design/po17-proof.md (one rule per construct, each
  backed by a lemma of docs/design/po17-lemmas.md), and that the module's data (the service, the variables, the
  initial values, the timers, clocks and timelines) are the component's. A module that fails is not written and not
  printed: `viz gen` prints `{"result": "refused", "code": "gen.validation_failed", "message", "findings"}`, each
  finding with `rule` (`R1` to `R69`, with a suffix for the form, such as `R9.plain`; `subset` for text outside the
  parser's subset), `handler` (the handler's key, or null for the module's data), `line` (the line in the component,
  or null) and `message`, and exits with code 4. A refusal is a bug of `viz gen`, never of the component.

The runtime (`vizlang/runtime`) runs a generated module for many entities:

```ts
import { Runtime } from "vizlang/runtime";
import { generated } from "./payment.js";       // written by viz gen

const rt = new Runtime(generated, {
  externals: { /* one function per external predicate, returning a boolean */ },
  output: (m) => { /* carry m to the peer of m.port; then */ rt.settle(m.entity, m.port, m.ref ?? m.id); },
});
const d = rt.receive("order-17", "cli", "Authorize", [120]);   // d.outcome, d.events, d.sent
```

- **Hooks.** Each function of the options is called as a method of the object the host gave (an external, of
  `externals`; a counter, of `counters`), by the runtime and by the HTTP adapters, so it may read `this`. The object may
  have it in any way: as its own field, as a method of its class, inherited, or through a getter. It is read each time
  it is to be called, so one that the host takes away is called no more, and one it puts in place is called from then on
  (`fresh` alone is read once, when the runtime is made). What a hook was told does not go where it would go without the
  hook (`onError`, standard error); what it was not told does, or to the next hook (a breach the durable runtime found
  with no `onBreach` is in the call's own result, and goes to an `onBreach` after the next restart).
- **Routing.** One instance per entity identifier, created on its first message; one message at a time
  per instance. The entity is the runtime's routing key; there are no ids in the model. **An entity's name is an address: it
  goes to the logs (every report of the adapters names it), into the ids of the messages the instance sends, which its
  peers see, and into URLs. It must not be personal data**, nor must the key of a `per k` component, which is the name with
  `#` in front: use an identifier made for the purpose, a random one (a UUID) that the host, or a table of its own, maps to
  the person or the account; not an e-mail address, a document's number or a phone number, nor a hash of one, which can be
  guessed. The personal data itself, where the component needs it, is in the fields of the messages. A call that runs a step
  or changes an instance's state (`receive`, `fire`, `timeout`, `tick`, `settle`), or a `read`, made by a host callback while
  another call on the same entity is going on, is refused: it throws a `RuntimeError` of code
  `runtime.reentrant_delivery` (`values`: `entity`, `entry`) before it reads or records anything, so the
  instance, the ids it has seen and its timers are unchanged; had it committed, the going-on step would then have
  committed a state computed before it, and erased it. The window: from the start of the call until the
  instance's state is final (the step committed and its timers were passed to `schedule` and `unschedule`, or it
  was refused, or the call threw), every such call is refused, from an external's adapter, `fresh`, `clock`,
  `counters`, `schedule`, `unschedule` or `onViolation` for a late response; while a committed step hands its
  messages to `output`, `read`, `receive`, `fire` and `timeout` are still refused (the messages of the last three would reach the
  transport before the rest of the step's, out of the queue's order), and `settle` and `tick` are taken. After
  that, `onViolation` for a refused step and `onBreach` may deliver to the entity, unless the call itself is
  nested in one of these windows (a `tick` taken from `output`: its `onBreach` is still within the hand-off). A stale `fire` or `timeout` (of a
  replaced or cancelled generation) changes nothing and is discarded at any time, in these windows too. A host that
  wants to deliver to the same entity defers it until the call returns (a queue, or `queueMicrotask`). An adapter that lets the error
  out refuses its own step with that code, as any adapter's error does. A call on another entity is taken at any
  time.
- **A function of the host that fails.** No function that a host gives as an option ends the process. One that returns a promise is
  not waited for (but for `authenticate`), and a rejection is written to standard error with the function's name and what it was called
  about: it changes nothing of the step. What a function called after the step committed throws (`schedule`, `unschedule`, `output`,
  `onOccurrences`, `onBreach`) changes nothing of it either: the rest of the step's work is done, every other message handed and timer
  armed. An option that is a getter, and throws as it is read, is a function that throws. How the host learns of that error depends on the call:
  - `Runtime.receive`, `fire`, `timeout`, `tick` and the other calls in process throw the first one at the end; every further one is
    written to standard error. An error that throws as it is read (a getter, a proxy, a list of breaches with functions of its own) is told with a text that says so, and changes nothing else. **An error thrown so does not mean that the message was not taken**: `rt.takenDespite(entity, error)`
    gives the step's delivery when a step was committed (its `outcome` may be `rejected`: the protocol refused the message in that step), and
    `undefined` when none was (the message was refused, deferred, or rejected or discarded before a step), in which case the message may be given again. To give
    again a message that was taken, without an id, runs its step twice.
  - `serveHttp` answers from the delivery, and gives the error to `onRequestError` for a request, to `onError` for a timer. The error
    names the function and what it was called about, and has the one thrown as its `cause`. So also for an `onViolation` that throws. A call that the host makes itself on `server.runtime` has the
    delivery too: what `schedule` or `unschedule` throws at it goes to `onError`, with the timer it was called with, in a turn of the event loop after the
    call, before `close` resolves: a host that takes a step there again, while its `schedule` is down, keeps no request waiting. `close` waits for the reports of the steps that the host takes meanwhile too (in an `onLost` or in `onError` itself; `serveDurable` takes one after `close` only with `stop: false`), so a host that takes one at each report, for as long as its `schedule` is down, keeps `idle` and `close` waiting. What another function throws, and each of them for a host with no `onError`, goes to standard error.
  - The durable runtime throws the first error at the end, with the others, after it gave the delivery to `ack`.
  - `serveDurable` does as `serveHttp` for `schedule`, `unschedule`, `onBreach` and `onViolation`, with and without `authenticate` or `cors`: each error
    is told once, with the function and what it was called about, and a call on `server.runtime` returns the delivery. A wake of an instance that the adapter
    makes, and the settlement of a hand-off, are as such a call; the line on standard error then names them. What one of them throws at the restart, which is no step, is
    told as the restart's error. A function that is called about a hand-off (`onUnknown`, `onDeferred`) has its error told with the hand-off, and
    `onStoreBreach` with the breach.
  - An `onNotice` or an `onOwed` that throws is written to standard error in every case. A refused step that `onViolation` was called with is not told to `onRequestError` as well.
  - Of a port with a broker, a report (`deadLetter`) and a settlement (`settle`) are facts, and are taken whatever a function called after them throws, `onViolation` for a
    dead letter that breaks a property included. `takenDespite` gives the delivery of a report that made the event or ended the message that is held, and nothing
    for one that is `ignored`, for a message answered as before without a step, or for a settlement: none of these need be given again, and each may be. A
    `clock` that throws at a report, or an `onViolation` for a late response, leaves the report to be made again, whole. Where a delivery shows that the message before it was given up, that
    dead letter is made before the delivery's own step: when that step throws, the dead letter stays, and what a function threw at it is on standard error.
  - A notice at which `onNotice` threw, or whose promise it rejected, is on standard error with its error, and is not told again: one that the durable runtime
    stored with its step counts as told, as a breach does whose `onBreach` threw. Only a run that ended before the next commit of the instance has it told again, by the next run.
  - A timer at which `schedule` threw is due in the runtime, and may be armed by nobody. In process and over `serveHttp` the next step
    of the instance asks `schedule` for it again, with a new generation; in the durable runtime the next restart does. One whose step waited for room at a
    broker (`deferred`, `receipt`) is asked for by the next settlement on a port with a broker and by the next step too, in each of them. Until then the
    host, which has the error, may arm it itself: the timer is what `schedule` was called with, and the error of `serveHttp` and of `serveDurable` names it and says who asks again.

  A function called before the commit (`clock`, `counters`, `fresh`, an external, or `onViolation` for a late response) that throws in
  process ends the step, which is not taken.
- **The protocol gate.** A message the component's protocol does not allow in its state is rejected
  (rule 4): the handler does not run, and the sender gets an explicit error.
- **Copies.** On a `requires` port, a message whose id the instance has already received is a network
  copy, and is discarded (rule 3).
- **A unit of messages.** `rt.receiveUnit(entity, port, [{ msg, values, id }, ...], { key, sender })` takes the messages that one step of
  the peer sent on one queue. Each is taken in its order, as `receive` takes it, and all of them as one:
  - `{ outcome: "taken", deliveries }` has the delivery of each message. One that is rejected, or refused past `max`, is turned away for itself, and the next one follows it.
  - `{ outcome: "refused", deliveries, turned }`: a message was deferred, or its step refused for a violation. It is `turned`, the last of `deliveries`, and nothing
    of the unit is kept but what was observed (the counters, the dates, the breaches told). So it is when a step throws, and then the error is thrown. The same unit may be given again, whole.
  - Until the step of the last message is made, `rt.snapshot`, `rt.exportInstance` and `rt.version` give the instance as it was before the unit. `rt.read` is refused (`runtime.reentrant_delivery`), as within any step. The host is given no message, timer or report of a step.
    Then it is given all of them, in the order of the steps.
  - Each message has an `id`, and no two the same one; on a port with a broker it may have `delivery`, `enqueued` and `receipt` too. `key` and `sender` are of the whole unit. A port with request clauses takes none. The instance is copied once for each unit, not for each message.
  - `rt.unitDespite(entity, error)` is for a unit what `takenDespite` is for a message ("A function of the host that fails"): the answer of a unit that was taken, though a function of the host called after it threw.

  **What a host must not do.** It does not give the messages of such a unit one by one, by `receive`, and answer its peer once for all of them. A message can be deferred, or its step refused, when those before it are taken
  already: the peer, told that the unit was not taken, gives all of it again, and what was taken runs twice, on a port where the runtime does not know the ids (a `provides` port with neither `dedup` nor a broker). Where the peer may ask again, the host
  keeps the answers by the ids of the messages, as the adapters do. A function of the host that is called for one message of the unit (an external, `fresh`, the clock, a counter) does not count on those before it being taken: the unit may still be refused. A call
  that it makes on the same instance is refused, as within any step ("Routing"); one on another instance is taken, and is not undone with the unit.
- **Monitors.** Every property is checked at every event. A step that breaks a property, sends outside the
  protocol, overflows a queue or hits a runtime error is refused as a whole: the instance keeps its state,
  nothing is sent, and the violation is returned (and passed to `onViolation`). In the durable mode the violation has `copy`, the id of
  the step's message, when a message with that id was taken before (or came earlier in the same unit) and no `dup` of the port is left: the model has no such copy.
  For a component that `viz check` proves, the place to look is then the message's sender; for another the violation may be its own, which a new message would meet too, so
  run `viz check` first. A refusal with another cause than the message or the component's step has no `copy`: the clock outside the ranges of the date clocks,
  or an external whose adapter is missing, fails or gives no right answer. `copy` is no breach, and nothing is committed or counted for it (Theorem 1',
  Lemma N). With a `dup` left it is not there: `viz check` tries that copy too. The in-memory runtime never gives it, since it keeps no
  ids on a `provides` port without `dedup` and counts no copies on any: there a violation of a component that is proved, on a port whose
  client may repeat a request, may also come from a copy, and `dedup` on the port, or `dup N` for `viz check` to try the copies, is what to do about it.
- **In flight.** A message the component sent stays in flight until the transport calls `settle(entity, port, id, how)`
  (`how` is `"taken"`, the default, when the peer took it, `"lost"` when it was lost; `id` is the message's `ref` when
  it has one: a `dedup` replay's copy carries the id of the reply it repeats, and `ref` is its own); the contract's
  `queue` bounds the messages in flight on a port. The runtime follows each peer's protocol state from what it sees
  (the messages it takes, and the settlements): a message from a peer that the peer could send only after taking
  earlier messages still in flight settles them before its step (a lazy receipt), as the semantics frees a queue's
  place when the peer takes the message, so a peer that answers before its acknowledgement arrives is not refused as
  `queue_full`. A later `settle` of such a message changes nothing. On a queue the network keeps in order (no `order
  none`, no `reorder` budget), a message settled as taken settles every earlier one of its queue first: the peer took
  them before it. The runtime settles only what every explanation of what it saw implies: a settlement says that the
  peer took a message, not when relative to the peer's messages still on their way, so it keeps, per queue, what the
  component sent and the points every explanation may have reached (docs/design/durable-l0.md, I6): the ways of the
  contract, and what a peer that keeps it may do and the contract does not show, such as its own contract timeout or
  its own `max`. With a `loss` budget the explanations include a message that its sender gave up and that arrives
  later, or never. On a port with both `redeliver` and `dedup`, whose broker may be a log that repeats any message without
  its `Ack`, no message settles anything: only the transport does. On a port with a `dup` budget, or whose queue to the component may be reordered, they include the
  network's faults it cannot see (C4f). On every port, a peer's message that some explanation could send only after taking a message still in flight, while another
  explanation sent it without, is taken, and settles nothing that the explanations do not agree on. What stays in
  flight then does not count against the component where the peer may have taken it: `queue` is compared with what is
  in flight less what the explanation that took the fewest has taken, also where the queue is out of order (there, a peer that
  acts only after it took the component's messages needs none of them settled first). With a `dup` budget a copy may stand for any message, so what is
  in flight counts until it settles. On a port with a `dup` budget, or out of order, the explanations are more than the runs that `viz check` tries, so a
  step that it takes may there still be refused as `queue_full` while messages are not settled (docs/design/durable-l0.md, lemma G, says when, and is open; a step that finds no room on a port with `redeliver`, in order or not, is `deferred` with the reason `receipt` instead while a message from before it is not settled there, whatever made it: a message of any port is sent again, and a timer stays due and is asked for again once something settles. It is refused as `queue_full` only where what it sends is too much by itself): nothing
  is changed by it, and once they settled the queue no longer stands in the way of the peer's message, sent again: the other checks, of the protocol and of the windows of time and timeline values, are made anew. On the other ports more than `queue` messages can wait for their
  settlement, up to a bound: with more than `queue + max(queue, 64)` in flight on the queue, the peer's message is not
  taken (outcome `deferred` with `reason` `"receipt"`, no event, its id not recorded; the sender delivers it again
  later) until some have settled (docs/design/durable-l0.md, C4r, 6.7 and lemma F; docs/limitations.md). Its step is
  then made as any delivery's: a message with a value of type `time` or a timeline value is checked against its window
  at each attempt, and one whose window has passed by then is rejected (`late` or `window`).
- **Keys.** On a keyed port, `receive(entity, port, msg, values, { key })` names the conversation, and each
  outbound message has `key`. A `per` component's instance key is the entity with `#` in front
  (`instanceKey` changes it). **Two instances never have one key**: an entry (a message, a read, a tick) for an entity
  that has no instance, and whose key is another entity's instance's (`a` and `#a`, or two names for which `instanceKey`
  gives one key), throws a `RuntimeError` of code `runtime.instance_key_taken`, over HTTP 409 with
  `"outcome": "rejected"` and that code. Nothing is run, made or recorded, and the key stays with the name whose instance was
  made first, across restarts, until the host removes it (`importInstance` of `null`, in process). `instanceKey` is asked once for each request to a name with no instance.
  Two instances with one key that the store holds already go on, and the host is told of them at the restart (`onNotice`; in process, standard error); a third name is refused. The runtime keeps a conversation per key, counts them against `max` and
  refuses an opening beyond it (outcome `refused`). An opening that finds `max + 1` conversations on the port
  (open ones, and closed ones with a message of the component still in flight) is taken or refused as `max` says: the
  closed ones do not count. One that finds `max + 65` on a port the component provides is not taken (outcome `deferred`,
  no event, nothing recorded, its id included), and the sender
  retries it later (docs/design/durable-l0.md, 6.7). The host is told of such a port, of a `requires` port with as many,
  and of a queue past its bound ("In flight"), through `onNotice`: the port and a count,
  never a key. (With no `onNotice`, `serveHttp` and `serveDurable` write it to standard error; a `Runtime` that
  the host makes itself tells no one.) It answers copies on a `dedup` port from its record
  (outcome `replayed`), and discards stale replies of a `key exchange`. `new` is `#` and a random UUID,
  or what the host's `fresh` gives (below). `for each` properties are not monitored by the runtime in 0.1; `viz check` checks
  them.
- **The values of `new`, and the duty of a host that gives its own.** `fresh: (type) => …` in the options takes the place of the
  random UUID. Every proof about `new` rests on this: a value that it gives starts with `#`, is given once, by all the instances
  together and also after a restart, and **is none that a peer sent before**, nor the key of an instance. That the values never
  repeat is not enough. With a count (`#id-1`, `#id-2`, …), a peer that sends `#id-1` in a field before the count comes to it makes
  `new` equal to what the handler holds: a program whose proof rests on the two being different then does what the proof
  excludes. So the runtime looks for each value of `fresh` in what it holds of the instance, and refuses a step that gets one that is there
  already (`runtime_error`, `runtime.new_not_fresh`), or that does not start with `#` (`runtime.not_opaque`): nothing of it stays, the sender gets what it gets for any violation, and the
  message can come again, with the next value of `fresh`. The step of a timer or of a contract's timeout has no sender: after a
  refusal for a value that is there `serveHttp` and `serveDurable` fire it again, with the same generation, after a pause of `retryDelay` (200 ms by default, at
  least 1 ms), and so on while `fresh` gives a value that is there, until the timer is cancelled or set anew, or the adapter closes. So it is taken once at most.
  `serveFolder` does as `serveDurable`, also where that step had to wait for room in a log or on the disk before it was refused. A message of a log comes again after any refusal, both of these among them: after the `retryDelay` of its
  port, with what is behind it of its key waiting for it, and the host is told (`log_stalled`).
  Each try runs the handler again, and asks the externals that it calls again, as a message that comes again does. `onViolation` hears of each
  refusal; where there is none, `onError` or standard error has the first, and every 32nd after it. A host that calls `fire` or `timeout` itself
  has the refusal as its answer, and can make the same call again. Where `fresh` or an external *throws* in such a step, the host is told, and
  `serveHttp` does not fire it again; `serveDurable` does so only at its next start, or after an error of the store or of the clock. The runtime holds the state, the jobs that a broker is to send again, and those
  that it may still report as given up. The proofs need no more, but in two cases, which the host answers for: with `redeliver`
  and `dup` on a port, a copy of a job that is over can bring a value that the runtime no longer holds; and after a change from the
  default to a `fresh` of the host's own, or from an older version, or to a program that adds `dead_letter` to the port, the fields of the jobs that the broker may still
  report as given up are not known, until the next message of their key. What the runtime does not see either is a
  value that the instance had once and lost, or that another instance has: a peer that remembers it takes two things for one.
  So let the values be random (122 bits, as in a UUID,
  make a clash as unlikely as it is by default), or of a form that no peer can send before they are given. The default keeps
  the duty but for that probability, which is an assumption of every proof (NV, docs/design/item5-proof.md, 4.3), and is not looked for.
  `fresh: "model"` and `{ avoid }` give the names of `viz run`, and give a name again once it left the state: they are for tests.
- **Time** (0.1). The runtime's one source of time is `clock` (whole ms; default `Date.now`), read once at the
  start of each step. It asks the host to fire each armed timer and contract timeout through `schedule`
  (`{entity, timer | port, msg, key?, generation, at}`); the host calls `fire(entity, timer, generation)` or
  `timeout(entity, port, msg, generation, key?)` once it is due, and one of an older generation (cancelled or
  re-armed since) is discarded. A deadline (of a timer or a timeout) passed beyond the lag is an assumption
  breach, never a verdict, reported once per arming (see "Breaches"). An instant in a message is a whole ms of the
  runtime's clock, checked against its window at arrival (outcome `rejected` outside it). `tick(entity)` lets time
  pass and returns the timed responses owed beyond their bound, and the breaches it found in its own `breach`. A clock
  that reads less than the instance's last instant is refused (the call throws a `ClockWentBack`), by a tick with nothing changed; by a step too, but the
  step has looked at the host's tz data first ("Named zones"): what it found is kept and reported, and nothing else
  changes. Outside the ranges of the date clocks, before them included, the reading is not compared with that instant:
  the tick returns the breach `outside_date_range`, and a step is refused with it. `unschedule` tells the host that a
  scheduled entry is no longer armed. A message rejected for an instant outside its window has `reason: "late"` (else
  `"protocol"`, with `state`). The HTTP adapter fires timers with `setTimeout` (in steps, past the 24.8-day limit of
  `setTimeout`) unless `schedule` is given, keeps one handle per timer, reports a timer's error to `onError`, and puts
  `breach` in its responses. A clock that cannot be read for a timer (it throws, gives no whole ms, or, as the
  timer fires, went back below the instance's last instant or below the timer's deadline) is such an error: the timer is
  kept, not fired, and tried again after a pause of `retryDelay` (200 ms by default, at least 1 ms), until the clock can
  be read or the adapter closes, so it is fired once, and reported at most once in each pause. One that cannot be read
  when a step arms a timer cuts nothing of the step: it is reported after the step, once for each timer whose
  reading fails, whatever happens to the timer meanwhile, and not after `close`. (One
  of the step's own reading refuses the step, and is reported after a `close` too, also by a clock that throws one
  object at every reading; but one of a timer's own step is not, once the adapter is closed: its reading may be what
  closed it.) A timer whose step is cut before it is done is fired again after the same pause, and nothing of that step is kept, where the error is
  one of the engine that no function of the host threw (a `RangeError`, a full stack say), wherever it comes; or any error
  while the step is written, one of the host's `retention` getter included (`serveHttp` reads it then). `serveDurable` does so by the wake that `onOwed` tells of
  (below), and a step that was committed is not made again. `onError` is told of the engine's error at the first time, and at every 32nd time after
  it until the timer has its step; each error is counted by its text, so another one that comes in between is told at its own first time. (No more than 32 different texts are kept for a timer: at the next one all of them are forgotten, so an earlier one that comes again after it is told as at a first time. An error that each try of one unit of a hand-off throws is written to standard error so too.) Any other error is reported once and the timer is not fired again: one that another function of the host throws, also a
  `RangeError`, and a `TypeError` before anything is written. An error of the engine inside the component's own code is an answer, a refusal with `runtime_error`. Whether an error is the clock's, the
  entry that read it says: one that a hook of the host lets through from an entry on another instance is the hook's, and
  the step it ends is not made again.

  A timer's callback that finds the deadline still to come is no error, and nothing is reported. It may be right (a
  `setTimeout` that ends a ms early, a part of a wait beyond its limit) or the clock may be low, once or for a while,
  and the reading does not say which. So no reading alone decides a long wait. The next one comes after what is left by
  this reading, or sooner: at the first instant still to come at which an earlier reading put the deadline, or when the
  timer has been held twice as long as now, whichever is first, but no sooner than one pause. When such an instant comes
  and the clock is not yet at the deadline, that reading was high or this one is low: the time held is counted again
  from there. From the instant at which the clock reads right and goes on so, a timer is then fired no later than its
  deadline or one pause after that instant, whichever is later; when several readings in a row had been wrong by then,
  no later than after as long again as they were, and a pause (and as late as `setTimeout` itself is). One low reading
  so costs a pause, and a clock wrong for an hour that hour at most. A timer far ahead has its clock read a number of
  times that grows as the logarithm of its wait, not as the wait, and as many again after each reading that is high. A
  clock that stands still just before the deadline is read at waits that double too; one that moves there is read at
  most once each time it moves. The adapter of the durable runtime does the same.
- **Breaches** (0.2, PO11; the proof is docs/design/po11-proof.md). A breach is a monitored assumption found false:
  a deadline passed beyond the lag, a timeline moved back beyond its budget, the clock outside the ranges of the
  date clocks, a host whose tz data differs from the program's release ("Named zones"), a client that leaves its contract or
  a sender that is no value of its type ("In the runtime", under "Requests, reads and senders"), a pure external answering two
  ways under `checkPure`, or more messages lost than the port's `loss` allows (`message_lost`, below). Each is reported exactly once, whatever
  found it (`receive`, `fire`, `timeout`, `tick`, `settle`): a deadline once per arming, a timeline once per reading that
  moved it back, the date ranges once per stretch outside them, a date clock in a named zone once per stretch in which
  the host differs (one report names the zone of all that start together), and a pure external once per pair of calls
  that disagree. The report goes to `onBreach(entity, breach, delivery?)` when it is set, and in every case in the
  call's own result: `Delivery.breach`, `tick`'s `breach`, or, when the call throws after it found breaches, a
  `StepError` with the list (`breach`) and the value the step threw (`cause`); with no breach, a thrown value leaves
  unchanged. What a settlement finds (`ack_refused`, say: "Brokers") is in the result of no step. `onBreach` has it, without a `delivery`, or else standard error, under both adapters, and `runtime.settle` returns it, as `breach`. A step refused for the date ranges or for purity is still refused (a violation). The HTTP adapter puts the
  list in its response (`breach`), also with the status of a step that threw; for a timer or a timeout it fires itself,
  the breaches go to `onBreach`, or else to `onError` (a `StepError` with no `cause`), or else to standard error (in the
  durable mode, always to `onBreach`: see below), and a timer's error goes to `onError` or standard error in every case.
  A step of such a timer or timeout that is refused (a violation, nothing changed) goes to the runtime's `onViolation`,
  or else to `onError` (a `RefusedStep`, with the violation) or standard error. It is not made again, but for the cause
  `runtime.new_not_fresh` ("The values of `new`", above). The message of a `RefusedStep`, the one
  standard error gets, has the violation's kind, property and code only, as a peer's 500; the violation's own message is
  in its `violation`. An `onError` that throws (or cannot be read), or returns a promise that rejects, is not called
  again for that report: the adapter writes both to standard error, and the process goes on. In the durable mode
  (`serveDurable`) every breach is recorded by a commit, and each report through `onBreach` carries
  its id, `onBreach`'s fourth argument: a breach committed and not reported before a crash is reported again after it
  with the same id (at least once across a crash, exactly once within a run, docs/design/po11-proof.md section 9), so a
  host can drop repeats by the id. The id is the key of the commit that recorded the breach; for an occurrence a unit
  refused whole found, it is derived from the occurrence's identity, and what the unit's attempt observed of the clock,
  the host's tz data and the counters is kept, though nothing the unit did is: a retry of the unit, and any step or tick
  after it, reports nothing again, and the next episode is reported under its own id (a pure external that answers two
  ways is the exception: each attempt asks it again, so each mismatch is a new occurrence, with an id of its own); for
  what the runtime finds about a request before any step (a retry beyond the response horizon, a unit partly taken
  before, a copy whose `dedup` record left the retention, also one a unit's earlier member dropped: the unit is then
  refused whole), from the instance, the port, the conversation, the sorted message ids and the kind of finding, so
  every request and every run that finds it has the same one; such a request is not run, and throws a `StepError` with
  the finding and its id. The other carriers have no id: `Delivery.breach`, `tick`'s `breach` and the `breach` of an
  HTTP response carry the list only; in process, `commitOf(answer)` gives the id of the commit that recorded a returned
  answer, and a `StepError` has `ids`, the id each of its breaches was recorded under, index for index with `breach`
  (each found by its occurrence, not its text, which two occurrences may share; every one defined: the runtime throws a
  `StepError` only once each of its breaches is recorded; undefined is the 0.1 runtime's, which records nothing), and
  `id`, the id of its attempt's own commit when that commit recorded any of them, else the one its first breach was
  recorded under, when every one was recorded. `serveDurable` gives the runtime an `onBreach` of its own when the host
  gives none, which writes each breach to standard error with its id; so every breach is reported and marked reported,
  and none also goes to `onError`. On standard error, in both modes, a breach that names the timer of a map's entry has the
  entry's key left out (`timer 'm[...].t'`), and one of a conversation has the key of that left out (`key ...`), since a key may be personal data; `onBreach`, `onError` and the answer give it
  whole. A line there that would have a control character, an instance's name or a message's id that a client chose, say, is
  written as the text of a JSON string (`\u001b`, `\\` for a backslash and `\"` for a double quote) and says so at its end. The message of an
  error that the runtime makes is written so too, since a host prints it: a string that a function of the host threw, with a line break in it, say, reaches `onError` as an error whose message is
  one such line. The other texts that a hook is given (a notice, a breach, the reason of `onLost`) are as they are, and so is the message of an error that the host made.
- **Lost messages** (0.2, D-FT-10). A message of the component that settles as `lost` is counted against the `loss` of its port, and is the breach `message_lost` when it is one more than that allows: at the first one, on a port with no `loss`.
  The checker found no run with that loss, so what it proved does not cover what comes after it. The run goes on, nothing is refused, and the verdict of `viz check` is the same. What to do: give the port a `loss` in `faults` and check the program again, or repair
  the peer (or its URL in `peers`) that refuses the message. Counted too, on a port with `redeliver` and no `dup`: an `Ack` that the broker refused though the step sent it that took the delivery, a refused `Nack` of the last delivery whose `Ack` was taken (with no `loss` the two are
  `ack_refused` and `nack_refused`), the sends that never arrived (past the `loss`, `broker_sends_lost`), and an `Ack` with no word after which the broker sent the message again or gave it up (past the `loss`, `answer_in_time`). With a transport of your own, which settles two answers in any order, also a `Nack` that it
  settles as `lost` and that was sent after an `Ack` which the broker took, if a delivery came after the `Nack`. Not counted, since a run without a loss explains each of them: a message that its receiver rejected in a unit that it took, one that a contract timeout discarded, a copy that a replay sent again,
  a message beside the answers to a broker that may have come once the broker was done with their job, and
  a message that `serveHttp` gives up as it closes while a try of it may still be taken. The count is a lower bound.
  **A port with no URL in `peers`** (`serveHttp`, `serveDurable`, `serveFolder`): a message on it counts as delivered only when the answer to a request has it in `events`: the step of that request sent it on the same port, in the same conversation. The client has to read it there.
  Each other message of the port is lost: one of a timer's step, of a step on a message of a log, of a step that the host takes by a call of its own, of a request on another port, or of another conversation, and one whose request ended with no answer, and has none if it is sent again (it has no `Message-Id`, say). So is each one where the answers have no `events`, with `authenticate`, `cors`, reads or senders, and where the sender is a durable service of VIZ, which reads the outcome alone. Give the port a URL there. An `Ack` or a `Nack` always needs one.
  `onLost` is called for each lost message all the same, and for each one that has no URL, also where the answer has it.
- **Timelines** (0.1, F6b). The runtime reads each timeline's counter from `counters` (by the type's name, a
  function returning a whole number below 2^53) once at the start of each step: that reading is now(H) for the
  whole step, and an instance starts at its first reading. The counter may have moved several times since the reading before, so
  the runtime counts the fewest moves back, each by at most R, that give a fall, and takes them from the N that the instance has. A fall that
  needs more than are left, or any on a timeline without `back`, is an assumption breach, returned in `breach` (the step still runs on the new
  reading). Such a counter has moved back more than declared
  ([proof](design/f6b-proof.md), Lemma 5), and each later fall is a breach too. A counter that went back and up again between two steps is not seen: no proof rests on it, since
  the component has read only what a counter within its declaration gives. A timeline value in a message is the counter's absolute whole number, checked against its window
  H[A..B] from the step's reading (outcome `rejected`, `reason: "window"`, outside it, with no event, as every
  rejection). Inside, an instance holds its counter and every timeline value less its first reading, as the
  semantics starts each counter at 0, so that a value is checked to be exact where the semantics checks it; it
  translates at the boundary: a reading and a value of a message arrive absolute, and the events and `snapshot`
  give absolute values. A reading more than 2^53 - 1 away from the instance's first one, which no `move` of the
  semantics reaches, and a step that would store a timeline value beyond 2^53 - 1 as an absolute number, are refused
  (the step throws and changes nothing; over HTTP a 500). The generated code compares timeline values as whole
  numbers, exactly.
- **The trace** (0.2). The option `trace: (line) => void` is given the trace of the run, which is every step that the runtime made and what each of them read: see
  [the trace of a run](#the-trace-of-a-run). It gets each line before any effect of its step (a message handed to `output`, the `Delivery` that is returned, the report of a refusal), so it
  returns only once the line is durable. `traceFile(path)` makes such a function, for a new file.
- **Pure externals** (0.1, F7). An instance keeps the result of each call to a pure external, as the memo of the
  semantics, and answers a later call with the same arguments from it, without calling the adapter. An entry leaves
  when an opaque or ordered argument of it, other than `none`, is no longer in the instance's state, which holds, as the semantics' does,
  the last message the runtime took from each client. A message on its way to the runtime is not in it, and neither is a copy
  of one: where a copy waited in the queue, the semantics has kept the results for its values, and the runtime asks
  again. So a pure adapter must answer alike also in different steps, as it promises. If it does not,
  what `viz check` proved still holds, but there may be no run in which that message is a copy, and nothing tells it. With `checkPure: true`
  the runtime calls a pure external twice with the same arguments and refuses the step as a `runtime_error` when
  the results differ, which is also a breach (see "Breaches"); the conformance suite runs with it. It compares only those two calls, one right after the
  other: an adapter whose answer changes between steps (true twice, then false twice) passes it, so it is a test of
  the promise, not a proof of it.
- The checks on a state (`obligation`, `deadlock`) and the goals are about whole runs; the runtime does
  not check them. `viz check` does.

The HTTP adapter (`vizlang/runtime/http`, `serveHttp`) carries every message, in both directions, as one
`POST {base}/v0/{entity}/{port}/{Msg}` whose body has one key per field (what a program with reads or senders, or a host
that gives `authenticate` or `cors`, has otherwise is in "Over HTTP", under "Requests, reads and senders"):
- Incoming, on a `provides` port, `Idempotency-Key`: a second request with the same key for the same entity
  and port (on a port that needs `Conversation-Key`, below, for the same conversation) is not delivered again; the first response is replayed, with `Idempotent-Replayed: true`.
  Another message or another content under that key is 409 `runtime.id_reuse`, and is not delivered; a value written in another form (`12.5`, `"12.5"` and `"12.50"`, or `"2027-01-02"` and `"2027-01-02T00:00"`) is the same content. A request that is no message of the port is 400, under a key already used too. `Message-Id`, where a request has that alone (an empty one is none), does the same on
  a port with neither `dedup`, nor a `dup` budget, nor a broker, but only once the message was taken (200): one that was rejected or refused may only have come
  early, and is delivered again when it is sent again. Of these responses the last 1,024 are kept for each port of an instance. On a port with one of the three, a
  second request with the id is answered as "Keys" and the budget say, and as the broker's section says of a delivery. There another message that a broker sends under an id used before is not refused:
  it runs, and the host is told `message_id_reused`. A request with both headers must have them equal, else 400. On a
  `requires` port, `Message-Id`: a message with an id already received is a copy, and is discarded. The id of a
  message whose step is refused (500) or throws before it commits is not kept, so a retry with the same id is
  delivered again (a delivery to the same entity during the step is refused, see "Routing", so the id is still
  the last one recorded, and is forgotten); a step that throws after it committed (a host's `schedule` or `output` callback) keeps it. Over `serveHttp` and `serveDurable` such a step is answered by its delivery, as any that was taken. The
  `Idempotency-Key` of a `provides` port keeps only the response of a step the runtime took (200, 409, 429): the
  500 of a refused step, of any code, and the 503 of a deferred message are not kept, as the 500 of a step that
  threw is not, so a retry with the same key is delivered again.
- On a keyed port, `Conversation-Key`: the conversation's key (required, but on a port keyed by the instance, a `provides` port
  of a `per` component, which needs none and reads none). On a `requires` port with
  `key exchange`, it carries the exchange id the runtime sent.
- Responses: 200 (`received`, `discarded` or `replayed`, with the `events` and the ids `sent`), 409
  (`rejected`, with the protocol `state`), 429 (`refused`: an opening beyond the port's `max`), 503 with
  `Retry-After: 1` (`deferred`: an opening that finds `max + 65` conversations on the port, or, with `"reason":
  "receipt"`, a message whose step finds too many messages of the component not settled, on its own queue or, of a broker's port, on one that it sends on; not taken: send the same
  message again,
  with the same `Message-Id`, after that time, and nothing later of that conversation before it is taken. A client that
  gives it up and goes on has lost a message, and its port must declare `loss`), 500
  (`violation`: the step was refused; the sender gets the violation's `kind`, `property` and `code`, and in the durable mode `copy`, see "Monitors"; its
  message and values, which can come from the component's state, go to `onViolation` only), 400 (a message the port does not have, a missing or extra field, a
  value outside its type, a keyed port without `Conversation-Key`), 413 (a body over the option `maxBody`, any safe
  integer of at least 1 byte, by default 1 MiB, `MAX_BODY`, another value refused when the adapter starts; in either mode: not buffered past the cap, the rest of it read and dropped, 64 MiB of it at most and for 30 seconds after the answer at most, and the connection closed after the answer, and after those to the requests before it on that connection, so that the client can read them), 404 and 405. An error inside the adapter ends no process, in either mode: the request is answered 500, or
  its connection is closed where nothing true can be answered, and the host is told (`onRequestError`, by default standard error).
  No answer has the text of an error that a function of the host threw (an external predicate, the clock, a counter, `instanceKey`), nor of one of the
  store: the 500 of such a step is `{"outcome": "error", "error": "the step failed"}`, with its `breach` where the step found some, and the host is told the error,
  once: to `onRequestError`, by default standard error; `serveDurable` without `authenticate` and `cors` writes an error of the store or of the clock to standard error in every case.
  What the runtime itself says of the request has its own text there: a message that the port does not take (400), and a refusal of the runtime. An error that a function of the host lets through, or that a store of its own throws, is the host's, and not the runtime's word on the request, whatever its class: a refusal
  of a message that the function itself delivered, to another instance or another runtime (a `BadMessage`, a `StaleGeneration`, an `IdReuse`, a quarantine), is not of the request, which gets the 500, never the 400, 409, 412, 422 or 503
  of that refusal, by which a sender would stop its run or give its message up. A `RuntimeError` that an external predicate lets through (that of a delivery to an entity whose step is going on, `runtime.reentrant_delivery`, or an `OtherRules`) refuses the step as any runtime error in it does:
  the 500 of a violation, of kind `runtime_error`, with the error's `code` and without its text. The host is told that step in every way to serve: `onViolation` is, or without it `onRequestError` (a `RefusedStep`), by default standard error. What `fresh` throws refuses the step so too, whatever it is but `null` or `undefined`, which end it as an error of a step does. (Another refused step, without `authenticate` and `cors`, is told to `onViolation` alone.)
  Two are this run's own by whatever way they come: its stop, after which nothing is sent and which `onRequestError` is not told, and a store breach that it found of the request's instance. A body whose reading fails in the engine (one longer than its longest text, under a `maxBody` that lets it in)
  is answered 400 `{"error": "the body could not be read"}`, and the host is told. The `breach` in an answer has the text that `onBreach` has, but for a pure external that answered two ways: what it
  answered is for `onBreach` alone. A request the runtime refuses
  because a step of its entity is going on (`runtime.reentrant_delivery`) gets the 500 of a step that threw
  (`"outcome": "error"`): nothing changed and its `Message-Id` and `Idempotency-Key` are not recorded, so the
  sender's retry is delivered. (Requests never nest: a step runs synchronously, and the server takes the next
  request after it; the refusal comes from a host callback that calls the runtime itself.)
- **A unit of messages** is one `POST {base}/v0/{entity}/{port}` with the body `{"messages": [{"message", "id", "fields"}, ...]}`:
  the messages that one step of a peer sent on one queue. A service that `serveDurable` serves sends them so when they are several. Each message is taken
  in its turn, as if it came alone, and all of them as one: nothing else of the instance runs between two of them
  (`rt.receiveUnit`, above; docs/design/durable-l0.md, L0-F16 and L0-F27).
  - *The answer* is 200 `"taken"`, with the answer to each message in `deliveries`: a message that is rejected, or refused past
    `max`, is turned away for itself alone, so whoever sends a unit reads each. A message that is deferred, or whose step is
    refused for a violation, turns the whole unit away, and is the last one in `deliveries`: 503 `"deferred"` with `Retry-After: 1`, or 500
    `"refused"`. Nothing was kept of the messages before it, so of each of them the answer has the `outcome` alone.
  - *What a durable sender concludes from these words.* An answer of this adapter has no fencing headers, so the sender knows by the words that nothing was taken: `"deferred"`, of a unit and of a message alone; and in a 500 `"refused"`, of a unit
    whose last delivery is a violation, and `"violation"`, of a message alone. (`serveDurable`, whose answers have the headers, says `"refused"` of a unit in both cases.) The next try is then no copy, no breach of `dup` is told, and nothing is
    settled lost. A message that is deferred is sent again when the receiver asks. One whose step was refused is sent again after `retryDelay`, and then after waits that double, up to 1,024 times that, for as long as it is refused, and its queue waits behind it. The third such
    answer is told to the sender's host by `onNotice`, once for a unit in a run, with the name of the unit: `settleUnit` ends the wait. The word of a 500 is taken only on a port on which no durable receiver has answered by then. Anywhere else, and for any other
    500 (`"error"`, of a step that threw, too), the outcome is not known: the unit is handed again as one that may have come, and counted.
    That such a try is no copy holds within one run of the sender. Its store does not say how the last try was answered, so after a restart the first hand-off of a unit that is still in flight is counted, as of any unit that an earlier run may have handed, and a breach of
    `dup` is told where none is left, though each try was turned away. (Open, with the ways to close it: docs/design/durable-l0.md, L0-F27, "Open: a restart while a unit is turned away".)
  - *A retry.* Of a unit that is taken, the answer to each message is kept under its id, also of one that was rejected or refused past `max`, and on a port that the component requires too. (On a port with a broker, one that made no step is not kept: `"ignored"`, `"refused"`, or an answer of the port's own record. Sent again, that message is asked of the port again, and may be taken then.)
    Of a unit that is turned away no answer is kept: sent again, it runs again, and may be taken. A unit whose messages are all on record is
    answered from there, with `Idempotent-Replayed: true`. Of one that is on record in part, the rest runs, in its order. The answers of one unit are dropped together, so none of
    them is on record while another's was dropped. On a `provides` port without a broker, a message that is not on record, before one that is, may have been taken before, and its answer dropped: a sender that keeps the order of its messages sent it first.
    So nothing runs, and the answer is 500 `runtime.recorded_not_run`, also to a client that puts a new message before one on record. An id that is on record for another message or content
    is 409 `runtime.id_reuse`, and nothing runs.
  - *Its size.* A unit is one body: one over `maxBody` is 413, and nothing of it is taken. Its sender settles all its messages lost
    after its tries, and tells its host with `onNotice`. So give a receiver a `maxBody` above the largest unit that a step of its peer can send, not only above the largest message.
    The answer to a unit that is taken has what each message did, with the values, so it can be larger than the unit. A durable sender reads an answer up to its own `maxBody`, or up to 64 KiB more than the body of its request, where that is more. So it
    reads each answer of a unit that was turned away, unless what the last delivery says is itself larger than that. Of a larger 200 the status settles the unit as taken, and `onNotice` tells the host, once it is settled, that what became of each message was not read (of a message alone,
    such an answer says that it was taken): a larger `maxBody` of the sender reads it. With `peerAuth` keys the answer of a VIZ receiver, which has the fencing headers, cannot be verified unless it is read whole, so a larger one is none: the unit is handed again, and
    `onNotice` tells each such answer. An answer with none of these headers has nothing to verify: on a port that is not bound to a VIZ peer, such as one that `ports` declares `"outside"`, a larger 200 settles the unit by its status, with keys too. (What is left open, and the way to close it: docs/design/durable-l0.md, L0-F27, "Its size".)
    *What bounds the memory.* The sender has one request under way for each queue that has a message to send, and keeps of its answer no more than that: whatever a receiver sends, the answers take at most `maxBody` for each such queue, or 64 KiB more than the sender itself sent there.
  - A port with `dead_letter` takes none (404: a unit has no place for the count of each delivery).
- **A message of a durable runtime**, which its headers `Viz-Store` and `Viz-Generation` show, is answered 200 with what became of it in the
  body, also when it was rejected or refused past `max`, and that answer is kept under its id (on a port with a broker not one that made no step, as in a unit). Such a sender settles its message by that body; by the 409 or the 429
  it would send the message again, and settle it lost. Every other client gets the 409 and the 429. The adapter
  checks nothing by the two headers: it has no store, and no run of a sender is fenced off here.
- Outgoing: each message the component sends is POSTed to the peer of its port with `Message-Id` and
  `Idempotency-Key` set to its id, and `Conversation-Key` on a keyed port. **The adapter goes on to the next message of a queue
  only once no try of this one can still be taken as a new message** (docs/design/durable-l0.md, L0-F19). That holds if its
  receiver keeps the id on record until every earlier request with it has come or can come no more. Until then it sends the same
  message again, after `retryDelay` (200 ms), then after waits that double, up to 128 times that. What an answer proves:
  - *The message is settled*: a 2xx, whoever gives it; and an answer that the receiver gives from its record of the id
    (a 409 `rejected` or 429 `refused` with `Idempotent-Replayed: true`, or a 500 `runtime.recorded_not_run`).
  - *This try was not taken*: any other 4xx, a 307 and a 308 (they ask for the request elsewhere, and are not followed), a 500 `violation` and a 503 `refused`. When
    every try so far was answered so, or never left (no connection was made: no address found, none that answers, or no TLS, as Node's own `fetch` reports it; where it does not, the try counts as one that may be taken), nothing of the
    message is on its way. Then a 409 `rejected` or a 429 `refused` of the receiver's protocol settles it, and a 307, a 308 or any other
    4xx, a 401, 403, 404, 413 or 409 `runtime.instance_key_taken` say, settles it as lost, and `onLost` is called at once.
    A 408, 425, plain 429, `violation` or 503 `refused` may change, so the message is sent again.
  - *Nothing*: any other 3xx (a receiver may answer 303, 301 or 302 to a request that it took) or 5xx, a time that ran out (`timeout`, also while it connects), a connection that broke, a 409 `unknown`. That try may be
    taken yet, so from then on only an answer of the first kind ends the message, whatever refusals come. The host is told
    through `onNotice` at the first refusal that does not change, or after three tries, and again every 32 tries. Once it
    knows what became of the message, `settleMessage(id, "taken" | "lost", reason)` ends the tries, and the queue goes on; the adapter cannot check that word.
    A later message of the peer can say it too: one that the peer sends only once it has taken this one (its answer in a
    contract of a request and a reply, say). Then nothing more of this one is sent, the queue goes on, and the host is
    told nothing, as after a 2xx.
    So can the host, with `runtime.settle(entity, port, id, "taken" | "lost")`, a replay's copy by its `ref`: no try more is made, on any port, and one that waits
    for its answer is ended, as by `settleMessage`. It differs in three things: it takes a message that waits behind another too;
    neither `onLost` nor `onNotice` is called, since the host knows already; and it changes nothing while the instance is taken out.
    `"taken"` covers the messages before it on a queue kept in order too, but no copy of a replay, and said of such a copy it covers that copy alone: the peer took them first, or, with a `loss` budget, one of them may have been
    lost. They are sent no more either, also one that was never sent, and nobody is told of them. `"lost"` says nothing of them, and they are sent on.
    A try that already went out may still be taken after either call, also after `"lost"`, and after the messages behind it. With no `loss` budget that can cost
    one of those: the peer rejects it, since the one before it has not come, and then takes the late one. A rejection settles a message, so it is
    lost, and nobody is told. So a host does better to wait until no try can still come.

  A host that takes an instance out (`runtime.importInstance` of `null`), or puts another state in its place, says nothing of
  what the peer has: what the instance had sent is sent on, by the rules above, and `idle` waits for it. If the peer is down and the
  instance does not come back, that ends when the message is lost by those rules (after `attempts`, or for a URL that cannot be
  used, when no try can still be taken), or by `settleMessage` or `close`. A message that a contract timeout had discarded, and whose send has
  not ended, is sent on too while the state put in place last has it in flight, and no more once a state without it is put in place.
  **A state is right to put back only if nothing came to the instance since it was exported.** Else the peers know of steps
  that the state does not have: a question asked again with another content, say, may take the answer to the first one for its own. So:
  - *Before*: the host waits for `idle`, and for its own late work for the instance (`idle` does not wait for a promise that `onLost`
    returns). Then it exports the state and takes the instance out in one turn, with no `await` between the two.
  - *While it is out*: no message comes to it, over HTTP or from the host, and none of its timers and contract timeouts comes due. Nor does anything come
    to another name with its instance key, which is free meanwhile: two instances with one key would go on after the return.
    The adapter holds nothing back: a message that comes all the same is taken by a new instance, which the state put back replaces,
    and a timer that comes due does not fire later. A host that cannot rule these out leaves the instance in place.
  - *After*: that same state is put back. If a message of it was answered or lost since the export (the host did not wait for
    `idle`), the state still has it in flight, and it is not sent again: the host calls `runtime.settle` for it, as taken
    or as lost (a later message of the peer may show that it was taken, but not that it was lost). So it is with one that a contract
    timeout had discarded, if its send ended before a state from before that timeout is put in place. Before the state is in place,
    that call changes nothing.

  All this is for a state put back under its own name in the same adapter. Under another name, in another adapter or in a later process, nothing
  that the state holds goes on by itself: a message it has in flight is not sent, and a timer or a contract timeout it has armed does
  not fire (a timer that a later step starts again, for another instant, does). `serveDurable` does both after a restart. Where the state comes from a program with another `dead_letter`, `dup`, `loss` or order of a port with a broker, that broker's queue has to be empty first ("Brokers").

  The words of an answer (`rejected`, `refused`, `violation`, `deferred`, the codes) are believed whoever gives them. `peers`
  is read at each try, so a peer may move; the new URL must be the same receiver's, with its record of ids, since a try sent to the
  old one may still be taken there. If it is another receiver, settle the message first. A URL to which no
  request can be sent (no http or https URL, a user or password in it, a port that `fetch` refuses) loses the message at once, and
  `onLost` is told the cause; so does none at all. After a try that may still be taken, the message waits for a better URL instead, and the host is told.

  `attempts` (none by default) gives a message up after so many tries, as lost, only when none of them can still be taken; one
  that can is sent on. This is so on a port with a `loss` budget too. A 503 whose
  body has `"outcome": "deferred"` does not count in `attempts`: the message is sent again when the receiver asks (the body's
  `retry_in`, in ms, else `Retry-After`, 100 ms at least for either; else `retryDelay`), for as long as it is deferred, and those behind it on its queue wait (docs/design/durable-l0.md, 6.6); the host is told after three, and again every 32. A message that a contract timeout of the
  component discarded is not sent again: by the contract it may arrive at any time, or never. While a peer is
  down a queue so holds what the contract's `queue` allows, a step that would send past it is refused
  (`queue_full`), and the other queues go on. What waits is in memory: it is lost with the process, and a try of it may
  still arrive (`serveDurable` keeps it).
  **A receiver outside VIZ** answers 2xx once it has the message, also when it refuses it for a reason of its own, and drops
  a later request with the same `Message-Id`; it answers 4xx only when it did not take the request and nothing will, and 5xx when it does not know. It does not answer a request that it took with a redirect: a 307 or a 308 is believed to say that it was not taken, and another 3xx proves nothing, so the message is sent on. What stands in between (a proxy, a gateway) does not answer 2xx by itself, nor a 307, a 308 or a 4xx to a request it passed on. One call of `fetch` sends the request at most once: a host that replaces Node's `fetch`, or its dispatcher, by one that tries again breaks this. One queue
  (an entity's port, and on a keyed port one conversation; a `key exchange` port is one queue) is sent one message at a time, in order: a message
  is POSTed once the one before it on its queue is settled, whatever its retries. The proof assumes of the network, and of the receiver, that a request which the runtime gave up (no answer in time, a connection that broke, a process that ended) does not take effect after a later one of its queue. No sender can make sure of that, since a proxy or the
  receiver may still hold the request. Such a late request is a copy of a message that was taken already, unless a contract timeout discarded it, or the host or the operator settled it by their own word. So a receiver that drops a repeated `Message-Id` meets the assumption for the rest. `peers` that cannot be read (a getter
  that throws) is a try that failed. A message on a port
  with no peer URL is settled at once (as lost, but for one that the answer to a request has: "Lost messages", in "Breaches"), before the call that sent it returns (near the end of the stack, where there is no room for that: in the next turn of the event loop). A settlement that the runtime cannot make then either, since the host's `retention` throws when it is read, say, is told on standard error (then at every 32nd try more) and made again after `retryDelay`, until it is made, the host settles the message itself (`runtime.settle`: `onLost` is not called then), or the adapter closes; the messages behind it on its queue wait, and so does `idle`. `onLost` is called in a turn of the event loop after
  that call, so it may deliver a fallback to the same entity, and one whose fallback is lost too keeps no request waiting; the fallback is checked against the instance as it is
  then (a delivery the host made in between may have moved it on). `idle`, `settled` and `settleMessage` resolve once `onLost` has been
  called for the messages lost, so what such a fallback delivered has been taken then; they do not wait for a promise that it returns, and its error is written to stderr. An `onLost` that sends again at every call what is lost again keeps `idle` and `close` waiting, and `settled` too when it asks the same request again on a port with `dedup`, whose replay has the id of the first. After `close`, no timer is armed and no request is started: a step run then (an
  `onLost` queued before `close`, an in-process delivery) leaves its timers to the host, and a message it sends is
  lost (settled, and passed to `onLost`). A message that waits for its next try when the adapter closes is not kept waiting:
  it is settled as lost and passed to `onLost`, once, and so is each one behind it on its queue. One whose try is in
  flight goes on until its answer or its `timeout`. The promise of `close` resolves once all of them are settled and `onLost` has been called for each lost one, those that `onLost` sent meanwhile included, so a host
  may exit then. It does not wait for a promise that `onLost` returns: a host whose `onLost` has work to end waits for that itself; `why` says when a try of one may still be taken. `idle` before `close` waits without end while a peer is down: a host that has to end gives it a time limit of its own, and keeps what `onLost` is given.
  (`serveDurable` ends its waits in the same way; it settles nothing at `close`, and the next run hands the units again.)

In either mode, an adapter that cannot listen (its port taken, say) rejects, with nothing left running. Once it listens,
an error of its server (the `server` it returns) is the host's: without an `error` listener, Node throws it, uncaught;
with one, the adapter serves on.

The durable mode of the adapter (`serveDurable`, item 1 of 0.2, opt-in; docs/design/durable-proof.md F4 and Q8, and
docs/design/durable-op6.md 2.2 to 2.4) serves the same wire with the durable runtime, over a store. What differs:
- The response is written after the step's commit and its check; a run that has stopped (fenced by a newer run, or
  closed) answers nothing, and closes the connection.
- **A store that a later version wrote.** When what is stored of an instance needs something that this version does not know, the
  start fails with `runtime.stored_needs` (`values`: `entity`, and `needs`, the names it does not know, or null when they
  cannot be read), before anything is run. A name is a member of the stored payload, or the path of another field (`outbox.fence`). The store
  stays as it was, and a run that serves it goes on, unless the start could not see this before its fence: it was written between the
  start's look at the store and the fence, the look failed three times, or the store is one of the host's that can be read only once it is
  fenced and has no `look`. Then that run is over. What the instances have stored is not changed in any case: the messages that the service
  owes stay in the store, and a version that knows the names goes on from there. What was not taken is with its sender: a sender of `serveDurable`
  keeps the message and hands it again; one of `serveHttp` sends it again until it is answered, for as long as its process runs (with `attempts` set, it gives the message up as lost after them if no try of it can have come: every connection refused, say); a client has no answer, and sends its request again with the same id.
- `Idempotency-Key` is the message id (with `Message-Id`, both only if equal, else 400): a repeated request on a
  `provides` port whose step committed, also in an earlier run of the store, gets the step's response rebuilt from
  its commit record, with `Idempotent-Replayed: true`; nothing is run or committed. A retry whose commit left the
  response horizon gets a 500, and is not run; so does any other request with an id the instance has recorded and no
  record that answers it (below, Q10's bounds). The 500's `code` is `runtime.recorded_not_run`: it does not say that the
  request was not taken. A request that was rejected (409), or refused past `max` (429), is on record too: its id, in
  the same conversation, gets the same answer, whatever the state is by then, also once its commit has left the response
  horizon (for as long as the id is kept, below): **a client that wants to try again what was rejected, or refused past
  `max`, sends a new request, with a new id**. (Not after a 409 `runtime.received_before`, which does not say what became of
  the first: see `authenticate`, above.) The same id in the same conversation asks only what became of the first one, whatever
  message it comes with (where the adapter keeps a hash of each request, as in "Over HTTP", another content is refused).
  On a port that takes no `Conversation-Key`, a `provides` port with `key exchange` among them, an id counts for the whole port.
- Every request and every response carries `Viz-Store` (the store's id) and `Viz-Generation` (the generation of the
  run that sends or answers; with `peerAuth` keys, below, the answers written before the body is read, as 404, 405 and 413, carry
  neither); a request from a durable runtime also carries `Viz-Fence` and `Viz-Fence-Store`, the
  generation of the receiving store its instance has taken and that store's id. The headers of a pair go together,
  and a generation is a positive integer, else 400. A request of a store at a generation below the one the instance
  has taken of that store gets 412 (`"outcome": "fenced"`), and changes nothing; a sender that gets 412 stops its run,
  unless the answering run is itself at a generation below the one the sender has taken of the receiver (a stale
  answer: the unit's outcome is unknown). A request that a commit answers raises the receiver's fence, one
  that is rejected too, or a unit of which no message is taken. Only one that the step takes (or discards or replays as
  a copy) lets its `Viz-Fence` lift holds.
- The messages a step sends on one queue are handed as one unit; on a port with `redeliver` each is a unit of its own, so that an answer has the names of its delivery. A unit of one message is POSTed as above, and a
  VIZ receiver takes such a request, when it carries the fencing headers and an id, as a unit of one. A unit
  of several is one `POST {base}/v0/{entity}/{port}` with body `{"messages": [{"message", "id", "fields"}, ...]}`. Its
  messages are taken in order and in one commit, each as if it came alone: one that is rejected, or an opening past
  `max`, is turned away for itself, and the next one follows it. (A `serveHttp`, which has no store, takes them as one step of the instance: its section, above.) The answer is 200, `"outcome": "taken"`, with the
  delivery of each message in `deliveries` (of a unit of one, the delivery itself), also when none of them was
  received. That is the answer to a unit whoever sends it, since a part of it may have been taken: **a client that sends
  units reads the outcome of each message**, and concludes nothing more from the 200. Its request with one message, with no
  fencing headers, gets a 409 or a 429 for a message that is not taken. The sender settles
  the unit, and `onNotice` tells its host of the messages that the receiver turned away. *A unit is refused whole*,
  and nothing of the component changes, when a message of it is deferred (503 with `Retry-After`) or its step is
  refused for a violation (500): `"outcome": "refused"`, with the deliveries up to that message, which is the last and
  gives the status, also when one before it was rejected. Of each message before it the answer has the `outcome` alone, since nothing of it was kept. So it is when the step of a message throws, but then the unit
  has no such answer: 500 with `"outcome": "error"`, the `error` `"the step failed"`, and no `deliveries`, so the answer does not say which
  message it was. In each case what the attempt observed of the clock, the host's
  tz data and the counters may be committed. A peer outside VIZ that gets
  units must do the same: take them in one commit, turn a message away for itself alone, and answer 2xx; one that
  refuses a unit whole for one of its messages loses the others. **A peer that takes one message in each request**, and has no path for a unit, answers it 404 or 405:
  the sender settles it lost after its tries, and its notice says what such an answer can mean. A VIZ receiver that `serveHttp` of a version before this one serves is such a peer: upgrade it before a service that
  sends it several messages in one step on one queue is served by `serveDurable`. (L0-F28 of docs/design/durable-l0.md, an open item, has the way for the peers that stay so.) A unit is taken only on a 2xx answer (a redirect is not followed); it is tried up to 3 times, each try bounded by the timeout from its start, the
  connection included; a unit whose tries all had an answer that does not take it is lost, and `onNotice` says so, with the last answer (once in a run; a run that
  starts while that settlement is still the instance's last commit says it again) (but for the answers of a
  VIZ receiver that keep it in flight, below, and but for a unit that an attempt with no known outcome, or an earlier
  run of the service, also one that stopped cleanly, may have handed: it stays in flight, and is handed again until it
  is taken), and at the first try
  with no such answer its outcome is not known: it stays in flight, and the runtime hands it again after
  `retryDelay`, counted from that attempt. No wake hands it sooner, one the host asks for (`wake`) included; a step
  taken meanwhile does, and the wait then starts again. An error of the store or of the clock, or one of the runtime itself (as said of a timer's step, above) from the commit on, at any entry (a request, a
  timer, a settlement, a wake, or the restart once every instance has passed its check) is reported (to `onError` for a
  timer, else on standard error, also when the client got a 500 or no answer), and the instance is woken after
  `retryDelay`, again while the store goes on failing: its timers are then armed, its breaches reported and its units
  handed. The same wake follows a `copies` of the host that throws before a hand-off, and a timer whose step is refused
  meanwhile is armed again by that wake, not at once. (This is for work in this repository, since the package does not export the class: a `DurableRuntime` alone wakes no instance itself, also not after `onUnknown`: a host with its own transport is told by `onOwed`, and calls
  `wake` once, later, each time: never at once, which loops with no pause while the store is down. For the pause after an unknown outcome it calls the hand-off's `hold(true)` in
  `onUnknown`, which keeps the unit from every hand-off but a step's until the function it returns is called, and then
  `wake`: without it, every wake hands the unit again. If it tries a unit again itself, it asks the hand-off's `live()` right
  before each try, and right before it begins to wait for the next, and gives up without an answer when that is false. (If a request that it sent before is then answered `fenced`, it says so all the same: the run stops.) When a try made no connection, so that nothing was sent, it can answer `unsent`: the unit waits as after `unknown`, and that try is no copy. A function it sets as the hand-off's `ended` is called
  once when that happens before its answer (after it only where the operator settles the unit, the run stops, or the instance is quarantined, with the unit in flight still), so that it can end a pause: on its own, after the entry that ended the attempt, so it may call
  `wake` there; an error it throws goes to `onNotice`. While each try of a unit so far was turned away, or never made, so that none can have arrived, it can say so in the hand-off's `away`:
  `why`, in words for the host; `seen`, the store and generation of each run that answered these tries with its fencing headers; and `bare`, whether an answer of one came without them (by default, when `seen` names none). It
  takes `away` off (`undefined`) as it sends the next try. If a later message of the peer settles the unit then, the runtime tells the host by `onNotice` which messages nobody hands again. With no `away`, of this attempt or of one before, it tells nothing of that. It keeps what the attempts before said, and judges every answer when the unit is settled: one of a run that is stale by then says nothing.) The adapter never tries a unit again after a try with no answer
  itself, since the receiver may have taken it: a unit handed again is a copy, which the runtime counts first (below).
  An answer counts as one that does not take the unit only when it proves it: a 307, a 308 or a 4xx, or any answer of a durable receiver (with its fencing headers) but the 500 `runtime.recorded_not_run`; a 5xx of a receiver outside VIZ, or another 3xx (a 303, say), may come after it took the unit, and counts as no answer (after such a 3xx the waits double, and `onNotice` names the unit for `settleUnit`), as does that 500 (reported through `onNotice`; its unit is not handed
  again in that run, and its queue waits). `serveHttp` gives that 500 too, with no such headers: its unit, of one message or of several, waits so where no durable receiver has answered on its port. There the 500 of a `serveHttp` that refused a step (`"refused"` of a unit, `"violation"` of a message alone) proves that it took nothing, as its 503 `"deferred"` does (its section, above). A unit that an earlier attempt may have handed is never settled lost: while
  its receiver goes on refusing it, it is handed again after `retryDelay`, then after waits that double up to 1,024
  times that, reported once per unit in a run. The operator ends such a wait, when what the receiver did is known, with
  `settleUnit(entity, { unit, as, reason, log })` of the durable runtime (`server.runtime`): it settles the unit at the
  head of the queue, by its name (the adapter's notice gives it, with the ids of the unit's messages; it is
  `HandOff.unit`, the same whatever a reply has settled of the unit, and gives of its conversation a hash, not the key),
  as `"taken"` or as `"lost"`. The runtime cannot check that word (a false one loses a message, or repeats it): it logs it with its reason,
  counts it (`monitors().operatorUnits`; a message that an earlier version left in flight with no outbox entry, which a notice names, is settled so by its id, as `"lost"` only), and refuses `"lost"` while an earlier run with no stop record may still hand
  the unit (`operatorStop`, once that process has ended). It ends the attempt under way: no request of the unit is sent after it, and a
  wait between two tries ends at once. If the store throws at the commit of the command, whether the unit is settled is not
  known: its next request is sent only if a read of the store shows that it is not. A full disk in a folder with a log is no such
  error: there nothing was written, which the error of the command says, and nobody tries it again, so the command is given again
  once there is room. A durable receiver never refuses an input past its take point
  (the commit of the input begun, or the input found in its response index): there only the step's own answer is
  written, and any other failure (a check after the commit, say) closes the connection, so that its sender sees no
  answer.
- Authenticated peers (docs/design/durable-op6.md section 11). The fencing headers are taken only from a VIZ peer
  that signs its request. The option `peerAuth: { key, peers, ports? }` gives this store's Ed25519 private key, each
  peer store's public key by its store id (`Viz-Store`), and optionally, per port, the store its peer URL reaches (the
  port is then bound to it) or `"outside"` (never bound). These three are plain objects; another field, a `Map` or a
  private key given for a peer is refused with a `TypeError`. A port bound only by what it learned takes the verified
  answer of any store of `peers`: with more than one, name each port's store in `ports`. A request with a fencing header passes only if it has no `Origin` and its
  `Viz-Signature` (64 bytes in base64) verifies with the key bound to its `Viz-Store` over the request's string
  (`requestString`: the method, the path as sent, the four fencing headers, `Viz-Try`, `Message-Id`, `Idempotency-Key`,
  `Conversation-Key`, `Viz-Contract` and `Authorization` when the request has them, and the body's bytes, length-prefixed; `Viz-Try`, 32 lowercase hex digits, holds 128
  random bits that the sender draws for each try, so that a signed answer is of one try only); else it gets 403
  (`"outcome": "refused"`, `"code": "runtime.peer_unauthenticated"`), checked before the body is parsed and before
  anything of the instance is read, and nothing is recorded; the receiver reports it through `onNotice`, once in a run
  per store and cause (for stores not in `peers`, a bounded number of times). A `Viz-Signature` without fencing headers
  gets 400. With keys every answer written once the body is read is signed over the answer's string (`answerString`: its
  status, `Viz-Store`, `Viz-Generation`, `Retry-After`, `Idempotent-Replayed`, the request's string and the body). The
  sender signs its hand-offs and verifies each answer that carries fencing headers (use `https:` between the peers: on
  plain `http:` a party on the path can send a refused request again, and give the sender the refusal of a unit that was
  then taken); one that does not verify, or, on a port bound to a VIZ peer (named in `ports`, or learned from a verified
  answer; not one learned under `"none"`, which the store tells apart), any answer not verified, one without fencing
  headers included, is no answer: the unit's outcome is unknown, it is handed again (counted as a copy), and the adapter
  reports it through `onNotice`. A 503 or a 403 `runtime.peer_unauthenticated` of a VIZ receiver (verified; under
  `"none"`, with its fencing headers) keeps the unit in flight, outside the tries, never lost: it is handed again at
  the body's `retry_in` (ms) or `Retry-After` (a 503; whole seconds or an HTTP date, in any other form `retryDelay`), or
  after `retryDelay` (a 403, reported). A 503 whose body has `"outcome": "deferred"`, of a receiver that sends no
  fencing headers (`serveHttp`), on a port not bound to a VIZ peer, keeps it too: it is tried again at the same instant,
  outside the tries, and is no copy, since the answer says that the unit was not taken (within one run: the first hand-off after a restart is counted, docs/design/durable-l0.md, L0-F27). If the peer deferred or refused each try, and then sends what it may send only after it took the unit, it breaks its contract, and that message of it settles the unit: the unit is
  not sent again, so what it said is lost to the peer, and `onNotice` names its messages (once in a run, and again after a restart if no commit of the instance came since; docs/design/durable-l0.md, 6.6, which also says when it cannot). When the message settles a part of the unit only, the tries that go on carry the whole unit, and there is no notice; after a 503 or that 403 of a VIZ receiver only the rest is sent again, and `onNotice` names the part. A unit that a contract timeout of the component discards meanwhile is not sent again either, with no notice: the component
  has the timeout. A hand-off whose header values
  HTTP does not carry as they are is never written, and its unit is lost after its tries, with a notice that names the
  cause and the unit's messages (never the value of a `Conversation-Key`, which may be personal data): a
  `Conversation-Key`, or the id of a unit of
  one message (which holds the sending instance's name), with a space or tab at an end, a control character or a
  character beyond Latin-1 (U+00FF). **Without `peerAuth` every request with a fencing header gets 403, and the sender
  takes no answer with fencing headers**: two durable services that exchange hand-offs configure keys, or `peerAuth:
  "none"`, which takes the fencing headers from anyone (a forged one can raise a fence or lift a hold, and each store
  id that a client makes up leaves a number in the instance for good) and says so in a notice at the start; it is set on
  both sides or on neither (a sender with keys, or without `peerAuth`, takes no unsigned answer). A fence taken under
  `"none"` stays in the store after a switch to keys, a forged one too: the real peer's hand-offs then get 412 and its
  run stops, until it is started with a generation above that fence, which the 412 names. With keys, the store's id and
  public key are written in a notice at the start (`onNotice`, or standard error without it), for the peers'
  configuration.
- Retention by age (docs/design/durable-proof.md 3.2, 3.7, L9a) is built in the durable runtime as an internal option
  that no host can set (`serveDurable` refuses an option `aged` with a TypeError). On a
  port that has it, a request none of whose ids is recorded is answered 503, nothing committed or recorded, when it
  finds the port full of entries not past their expiry, or while the reading is at most the port's drop bound plus
  its expiry (`B + E`: an id the port dropped may still arrive). A single message gets `{"outcome": "deferred",
  "reason": "retention", "retry_in": ms}`; a unit of several messages gets `{"outcome": "refused", "retry_in": ms,
  "deliveries": [...]}`, its deferred delivery `{"outcome": "deferred", "reason": "retention", "retry_in": ms}`; both
  with `Retry-After` in whole seconds, rounded down. A unit with more ids than the port's capacity, none of them
  recorded, gets 422 (`"outcome": "refused"`, `"code": "runtime.unit_over_capacity"`), which a VIZ sender takes as
  a refusal, but only once the reading is past `B + E`: until then it is deferred (503) as above.
- An instance stored under other rules of a named zone ("Named zones"): a request that no record answers gets 503 with
  `Retry-After: 60` (`"outcome": "refused"`, `"code": "runtime.tz_stored_mismatch"`), nothing committed or recorded. A
  VIZ sender takes it as a deferral.
- A timer's step has no caller: its breaches go to `onBreach` (the host's, or the adapter's own, see "Breaches"),
  never to `onError` as well; without `onViolation`, its refusal goes to `onError` (or standard error), as with
  `serveHttp`.
- Copies that a receiver acts on (Theorem 1', docs/design/durable-proof.md 4.7). On a `provides` port without
  `dedup`, the runtime keeps the ids taken and, of each queue, the last messages: a message whose id was taken before runs its
  handler as a copy, and is a breach when more than N other messages of its queue were taken for the first time since (N is below; a copy out of place; not under `order
  none` or a `reorder` budget of the port, whose copies may come after later messages, but in another conversation than
  the original, or, on a keyed port, when the original's commit has left the response horizon, so that its conversation
  is no longer known) or when no
  `dup` budget of its port is left (each copy spends one; so does a copy the runtime answers from a `dedup` record
  or discards on a requires port, its id taken before or earlier in the same unit, but not a broker's redelivery on a port whose broker redelivers, nor a copy whose delivery changes
  nothing: rejected, or refused for a violation, which then has `copy` when no `dup` is left, see "Monitors"). Such a breach is in the copy's delivery (`breach`), as any other of
  its step; a message the protocol rejected was not taken, so it is no copy when it comes again (on a `dedup` port
  too). N is 0 with `queue 1`; else `queue` - 1 + min(`loss`, `dup` - 1), with the port's budgets; where the two ends take strict turns, at most `dup` - 1 (Lemmas CP
  and CP2 there). Once a port has forgotten a message of which a copy may still come, as a keyed port may after `idHorizon` others, `queue` - 1 is added to `loss` (Lemma CP3). Only a message taken for the first time counts as a later one; a copy does not, so a message is among the last
  of one queue at most, and what is kept of the queues is at most the ids kept. A unit handed again (after a restart, or after an
  attempt whose outcome is not known; one that made no connection does not count) to a receiver that may act on copies is counted, one `dup` of its port per
  message, by a commit before it is handed; a copy beyond the budget is a breach, and the copies of one unit beyond it
  are one, with one id (`f-…`), reported once in a run. Which receivers may act on copies
  is the option `copies`; by default (decision Q16) every receiver but a VIZ peer, one that has answered a hand-off on
  the port with its fencing headers: a VIZ peer answers a copy of a unit it took from its response index and acts on
  none. On a port with `redeliver` an `Ack` or a `Nack` is not counted, since the broker's adapter applies one that is sent again to nothing ("Brokers"). Another message is; and if it may have been handed before and is handed while a later message of its step waits, it is *a copy out of place*, a breach whatever the `dup` budget, unless the contract is `order none` or `copies` says that the adapter ignores a message that it has taken. A receiver not heard from yet is counted, and one that takes a unit without fencing headers is no longer
  taken for a VIZ peer. A unit goes uncounted only when every earlier attempt of it was handed by the same run and
  answered with the fencing headers of one VIZ peer (the one that last took a unit on the port, when there is one; a
  deferral of the first unit vouches for the store that gave it); what a reply settles in part leaves a unit handed
  again all the same; after an attempt with no such answer (a lost answer, or an attempt
  of an earlier run), each later hand-off of the unit is counted, since a receiver outside VIZ may have taken it. The count misses no copy the runtime hands; a unit the receiver never took may be counted
  too. It assumes that on a port whose `dup` budget the runtime's copies spend (the port it hands copies on, and every
  port that shares a budget with it) the network does not duplicate the component's messages, so that the runtime is
  the only source of their copies (EA6, the owner's decision): the HTTP adapter
  meets it by construction (each try is one request on one connection, and nothing below the runtime sends a request
  again), a proxy that replays requests breaks it, and with any other transport the host is responsible for it. Q10's bounds: per
  port, the ids kept (`idHorizon`: any safe integer of at least 1, by default 4,096; the oldest dropped first) and
  the `dedup` records kept beyond those that a copy within the budgets can need (`recordHorizon`: any safe integer of at least 0, by default 64); a
  value of either outside its range (a fraction, a negative number, one beyond 2^53 - 1) is refused when the runtime
  is made; a copy whose record was dropped while its id is kept is a breach, and is
  not run; so is, on a keyed `dedup` port, a copy of an id taken in another conversation that finds no record in its
  own (`Runtime` and `serveHttp` run it as a new message). The ids of messages that were rejected, or refused past `max`,
  are kept too, up to `idHorizon` of them, each with its answer: a copy of one whose commit has left the response
  horizon gets that answer and is not run, and none is a copy that spends a `dup`. (A unit with such a message and one
  that was taken, or whose id is not kept, is a breach, and is not run.) Beyond the ids kept, a copy cannot be told.

### A service that keeps its state in a folder

```ts
import { serveDurable } from "vizlang/runtime/http";
import { generated } from "./counter.js";

const service = await serveDurable(generated, {
  folder: "data",
  create: process.argv.includes("--create"), // for the first start alone: node server.js --create
  peers: { cli: "http://localhost:9001" },
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void service.close(); });

const { why, error } = await service.ended; // "closed", or it ended by itself: "failed" or "fenced"
const free = why === "failed" || (error as { code?: string } | undefined)?.code === "runtime.store_taken_ended";
process.exit(why === "closed" ? 0 : free ? 1 : 2); // 1: start it again. 2: do not, another process may have the folder
```

The exit code is for what runs the service. Set it not to start the service again on 2: another run may have the folder, and the two would take it from
each other. A start that is refused ends with 1 too, and its error says what to mend first.

`serveDurable` with `folder` (0.2; docs/design/durable-folder.md) serves the component with its state, its answers and the messages that it owes in that
folder. What was answered is there after a crash or a kill of the process: the next start goes on from it, and a retry gets its answer. After a loss of
power too, on a disk that keeps what it says it has (on Windows, the first commits of a new file rest on the journal of NTFS). It is the one form of `serveDurable`: the store and the generation are the folder's, and an option `store` or `generation` is refused (a TypeError).

- **The folder** is one component's, on a disk of this machine. A relative path is of the working folder at the call. Its files are the runtime's: none is changed or deleted by hand but the one that a notice names. It is copied while the service is stopped, and it is not moved, replaced or deleted while it is served: the service then ends (`failed`, with an error whose code is
  `runtime.store_moved`) and leaves alone what is there now. A link to it that is pointed elsewhere counts from the next start.
- **The first start.** A folder that is not there, or that holds no store, is refused (`runtime.store_missing`), and nothing is made, not the folder either. If the service has run before, its state is elsewhere: the path is wrong, or a volume is not mounted, and to begin a new
  store there would take again every message that the old one answered. If the service is new, its first start is given `create: true`: it makes the store, and the folder too if it is not there (its parent must be), and the host is told (`onNotice`). Each later start is made without it. The start also puts the folder's own entry on the disk, for which the process must be able to read the parent, on a file system that syncs folders (not on Windows, nor where the folder is a volume of its own): where that cannot be done, a folder that the start would make is refused, and for one that is there the host is told to run `sync` if it has just made it.
  - *Where there is a store*, `create` changes nothing: it is opened as without it, and each other refusal below is the same.
  - *What is given up where `create: true` stays set for good:* exactly that refusal. A wrong path, an empty volume, or a store whose files were all deleted, or all but its lock files, then begins a new store, only a notice says so, and what the old one answered is taken again. So give it by hand or from the step that installs the service, not from a
    configuration that stays, nor from a look at the folder (`existsSync`), which says the same as `create: true`.
  - *A first start that was killed* before it had made its store leaves a folder with at most a lock file and temporary files. It had answered nothing. It is refused as any folder without a store, and is started again with `create`. Once the store is made, which is before anything is served, the next start is one without it, also when the first one failed later (its port
    was in use, say).
  - *Files of others*, with no store: `runtime.store_unusable`, with `create` too. `.keep` and the like, and what the system has at the root of a volume (the folders `lost+found`, `System Volume Information`, `$RECYCLE.BIN`, in capitals or not), count as none: the folder may be a volume of its own.
- **One process at a time.** A start on a folder that a live process serves is refused, and that process goes on. A process that was killed does not keep the folder. If two processes
  that cannot see each other (two containers) are given one folder, the later one has it and the earlier one ends (`fenced`): both never act.
- **The end.** `close()` ends the service and frees the folder and the port; what was not sent is sent after the next start. A process that ends without it loses nothing. `ended` resolves when the service
  has ended: `closed`, by the host (`close()`, or `service.runtime.stop()`), unless the run had ended by itself before, whether or not its host had heard of it, or ends so while it closes: then it is one of the other two; `fenced`, when a later run has the folder or a peer refused this one as an older run; `failed`, when the disk did, an error of the runtime's own came while it wrote, the folder was moved, something else deleted or changed the newest file of its log, or a stop by the host (`runtime.stop()`, or the one that `close()` makes) could not be recorded, on a full disk, say, and no later run has the folder (`error` says what; it and its `cause` can hold a name as it is, control characters too: escape them before a terminal or a log gets them). Then the port and the folder are free, and the operator is told
  (`onNotice`, or standard error). A connection that the host took from `service.server` (an upgraded one, a WebSocket, say) is the host's to close, and `ended` and `close()` wait for it: the folder and the notice do so for about a second, and the notice then says that the service has not closed yet, and that the port may be taken until it has. The service is not started again in the process: the host does that, or whatever runs the host.
  After `failed` it may be started again on the folder where that is now, once what `error` says is mended (on macOS, after the folder was moved, once this process has ended: its lock stays there, and names it). After `fenced` it is not to be started while the later run serves: the two would take the folder from each other. `error.code` says which it is, and a program goes by that, not by the text:

  | `error.code` | what it says | what a program does |
  |---|---|---|
  | `runtime.store_taken` | a later run has the folder, or has taken its lock and is starting (`generation`, not given for a run of a later version of vizlang) | it does not start the service again: that run serves, or is starting. If it does not come to serve, end its process first: a start beside it is refused, and names it |
  | `runtime.store_taken_ended` | a later run had the folder (`generation`), and has ended, and as that was read no other run was there | it may start the service again; if one has started since, that start is refused as any (`runtime.store_in_use`) |
  | `runtime.store_taken_unknown` | whether a later run goes on is not known: the files could not be read whole, asked again for about a second and a half, in which nothing is served; or a run has taken the lock, and cannot be known to live (on macOS none can: a lock there has only the pid of its owner); or a peer refused this run as an older one, and no later run is in the folder, which may then be an older copy | it does not start the service by itself: somebody looks first whether another process serves it, and whether this is the right folder. If none does, start it: a lock whose owner is gone keeps nobody out |

  Each has the `folder` in its `values`. The `error` of a `failed` end has no code, but for `runtime.store_moved`: its text and its `cause` say what is to be mended.
  Where the lock tells that a process lives, a start beside it is refused (`runtime.store_in_use`), and takes nothing.
- **How long the end takes.** `close()` waits for no peer and no client: a message being sent is cut off, and sent again after the next start; an open request is cut off with no answer, and its retry gets the one that was recorded.
  What is left is the last writes to the disk, a few milliseconds on most disks, and first the rewriting of the files, if it is under way. The service then keeps nothing open. What the host itself opened (standard input that it reads, a database), and the look-up of a peer's
  name that the system has begun, would keep the process alive: so the example ends it, which is safe once `ended` has resolved. A second Ctrl+C ends the process at once, as a kill does.
- **Another program.** The folder is of the program that took the last step in it, which its files name: its contracts, properties and variables, and the code of its handlers. The same module, generated again from the same sources, is the same program. Another
  one is refused, and its state is kept. When only the handlers changed, `replaces: "ID"`, with the id that the error gives as `stored`, goes on from that state: the host's word that every state of the old program is one that the new one may start
  from, which no proof covers. (A build tool that writes the functions of the module in another way gives another id too, and so may another version of vizlang.) Until the new program has taken a step, the folder is the old one's, which starts on it as before, however the new one ended. A start may take a step before it serves (it sends what was owed). From then on, going back takes `replaces` with the id of the new one, which a notice gives and the refusal has as `stored`. `replaces` stands for the handlers alone, after an upgrade of vizlang too. With another port, property, variable or timer, another word in a contract, or the same ones in another order, the start is refused, and the error names the first difference: a stored state is read by them. So it is with a handler that is the first to use `now(D)` or a timer at a date, since the state then has one clock more. Such a program needs a folder of its own (with `serveFolder`, another name in the same folder does it too, and the logs stay). Let the old one finish what it owes first (the messages that it has to send, and the answers that it waits for), since its state does not come along.
- **For the operator**, on `service.runtime`: `snapshot(entity)` reads an instance; `settleUnit` settles a message whose receiver does not say what it did (above); `stopRuns([generation], { reason, log })` says that the process of an earlier run has ended, after a
  kill: it writes that run's stop record, which `settleUnit` may ask for. On a full disk it throws, and says which records are written: called again once there is room, it writes the others. They are asked of the service that runs: one that has ended reads and writes nothing in any folder, and says so. An instance whose last commit is damaged takes no step (500, and `onStoreBreach` names a file `tail-…`): the operator moves that file away, once it is known what that commit answered, and starts again.
- **A log that ends within a record** may be told at the start. A kill or a loss of power in the middle of a write leaves that, and so does a disk that was full or failed: no step in it was answered, nothing is lost, and nothing is to be done. Only if something else changed the file since (a copy that was not whole, a repair of the disk) can
  answered steps be missing.
- **An older copy of the folder** lacks each step that was answered after it was made: those messages would be taken again. So it is put back only in the place of a store that is refused as damaged, and the damaged folder is kept.
- **The size.** The files are written anew as they grow, and that comes due when the log since the last time is over 16 MiB and over the size of what was alive then. Written so, the folder has about three times what was alive, and 32 MiB. That is no bound: the writing waits for a turn of the event loop of its own, and each step
  before that turn makes the log longer. Under a steady load of requests that is little (about a hundred messages, as measured); a host that calls `service.runtime.receive` again and again without a turn between has no limit, so a long loop needs an `await` that lets a turn come (`setImmediate`). All of it is in memory too. To write them anew takes room for all that is alive, beside what is there: without it the host is told (`onNotice`), the files grow, and it is
  tried again as they do; the service goes on until there is no room for a step, which ends it (`failed`). Nothing is answered while they are written, which takes longer the more is alive: up to 30 ms for each MB on the machines measured, so 1 s for 33 MB, each time that the files have grown by as much (at least 16 MiB).
  A file that is of no more use, and that another program has open (on Windows), is deleted later. An old file of the log that is held so keeps all those after it, one more each time that the files are written anew, and the folder grows past the size above until that program lets go of it; the host is told, and again each time that they have doubled.

The errors of the folder at the start are `RuntimeError`s with a `code`, before anything is served; each has the `folder` in its `values`:

| code | when |
|---|---|
| `runtime.store_missing` | the folder does not exist, or holds no store, and `create` is not true. One that a first start has, and has made no store in yet, is `runtime.store_in_use` |
| `runtime.store_in_use` | a live process serves the folder (`pid`, `generation`); or another run, of which no lock tells (in another container, or its lock file was deleted), took it at the same time, or wrote to it each time that the start read it |
| `runtime.store_other_program` | it has the state of another program (`stored`, `given`, `component`) |
| `runtime.store_damaged` | a part of what was acknowledged cannot be read, or a file of it is gone, or was cut after its run ended (`why`); or a lock file cannot be read, which is no damage of the state (`why` names the one file to delete) |
| `runtime.store_moved` | the folder was moved, replaced or deleted once the start had found it (also the error of a service that ends for it, `failed`) |
| `runtime.store_format` | a later version of vizlang wrote it, in a form of its files that this version does not know (`stored`, `known`): it is not damaged, no file of that version is changed, and that version runs it |
| `runtime.store_unusable` | it cannot be made, read or written; it has other files; it is on a network's file system, or on one without hard links; or the disk failed or is full (`why`) |

### Components and logs in one folder

```ts
import { serveFolder } from "vizlang/runtime/http";
import { generated as shop } from "./shop.js"; // takes orders, and appends each:       requires out: Append,   log on out
import { generated as mail } from "./mail.js"; // reads them, and sends a mail for each: provides jobs: Entries, log on jobs

const service = await serveFolder({
  folder: "data",
  create: process.argv.includes("--create"), // for a start that has something new
  logs: { orders: { room: { bytes: 64_000_000, policy: "refuse" } } },
  components: {
    shop: { generated: shop, logs: { out: "orders" }, port: 8080 },
    mail: { generated: mail, logs: { jobs: "orders" }, externals: { send } },
  },
});
```

`serveFolder` (0.2; docs/design/0.4-log.md) serves several components of one process from one folder, and the logs between them ("Logs"). Each component has a name there, and its state is on record under that name.

**What is there, and what is made.** A folder, a log or a component that is not there is made by a start with `create: true`, and by no other. A start without it that misses one is refused
(`runtime.store_missing`, `runtime.log_missing`, `runtime.component_missing`): the path may be wrong, or a name mistyped. On each start that made something the host is told each thing by its name.

**A log** has in `logs`:

- `age`: how long it keeps a message, in ms. `room`: `bytes` for all messages together, and a `policy` for when there is no room for one more: `"refuse"`, and the step that appends waits; or `"oldest"`, and the first ones leave, read or not. Both can be there, or none: `{}` has no limit. What every reader has done leaves for room first of all, and a log with neither keeps everything. A client that a full log refuses has no place in the queue: among clients nobody is promised a turn. Nor has any other message that comes by a port and whose step appends there: a request of another component of the folder, or the answer that a component waits for. It is sent again until it is taken, and while others append all the time that can be late, or never. `log_full` tells that there is no room.
- `largest`: the longest text of a message, in bytes as JSON has it (1 MiB, if it is not said).
- `takes`: the names of the messages that a new log takes. Without it: those that a component appends; and where none appends, those that each of its readers takes.

A log that is not in `logs` is as it is on record. What it takes does not change later.

**The binding.** Each port with `log on` has the name of its log in `logs` of its component; one without is `runtime.log_unbound`. Before the folder is changed, and before anything is served, these are asked:

- *What a reader is given is of its contract* (`runtime.log_type`). Each message that the log takes is one of the contract, with the same fields, and each value of a field there is one of the field here. The contract may have more. And each message that a component appends is one of the log, in the same way. The names of types do not count, but for a timeline; a window does not count, since it is counted from the delivery; two dates are compared by
  their clock, their range and their unit.
- *The conversation is over with its `Ack`* (`runtime.log_type`). A log hands over each message at the start of the conversation, also one that comes again, and goes on with the next one of the key after an `Ack`. So a contract that reads a log has the three properties with which `viz check` can answer `proved` for a port with `redeliver` ("Brokers"): the client sends in the initial state alone, the component never sends there, and each `Ack` leads back to it or to an end.
  Under any other contract a key could stop for ever. The text names the transition, as `viz check` does, and says what to write in its place.
- *Nobody misses a message without a word* (`runtime.log_needs_truncated`). A log with an `age`, or with `"oldest"`, is read by contracts with `Truncated` alone.
- *What was read can be appended* (`runtime.log_too_small`). A text (an opaque or an ordered value) that a component gets from a log is never longer than the log to which it appends values of that type takes it, or than a key, which has at most 259 bytes. So a component that copies from one log to another needs the same `largest` in both, or a larger one in the second. A text that comes in by another way, a request say, is refused there if it is longer.
  And `room` has a place for all that one step can append.
- *No circle waits for itself* (`runtime.log_circle`). A component waits for room in a log that refuses, the log for each component that reads it, and a component for the answer of another one that it calls in the same host. If such a way leads back to where it began, all of them can come to stand still. Who answers a call is read off the address in `peers`, by the place that it means and not by how it is written: its port, or that of `http` or `https` where it has none; and its host, which is this machine for
  `localhost` and each name below it, for the numbers of its loopback and of its networks, and for a name that is looked up and has one of these. A component answers there if it listens at that port and number (`port`, `host`). This is asked three times:
  - before the folder is changed, with each `port` that is in the options;
  - when every component listens, since one without a `port` is at one that nobody knew before. A start that is refused then has made what is new in the folder, and ends as any other that fails half way;
  - while the service runs, for each address that was not there before, as a component uses it. The service goes on then, and the host is told (`log_circle`).

  *No start depends on a name server.* A name is looked up only if its address has the port of a component, and the call would close a circle in case it comes back to this host. A start does that once, before the folder is changed; it waits for all such names together, two seconds at most, and never for one that came later. A name that is not known by then refuses nothing: the host is told of it, with the circle that it could be part of (`log_circle`), and it is looked up again as it is used, one try at a time. *Not seen* is a name that means another place later, while the address stays the same text; and a way through a program that is none of these components, such as a proxy, or a service that calls back. Those ways are for you to look at. If such a circle stands still, `log_full` and `log_lag` tell it, as far as it goes over a log.
- *Each instance goes on where it was* (`runtime.log_group`). A port that reads is a *group* of its log, by the name `component.port`, and what it has done is on record there. The group stays with the log, with the port and with the component. A port that is to read another log, a component that read a log once and was removed from it, and two ports of one component on one log are refused: an
  instance would get a message again, or miss one. Under another name the component begins with new instances.

**A port that reads** has the name of its log, or `{ log: "orders", ... }` with any of these:

- `retryDelay`: how long a message waits that was ended without an `Ack`, in ms, before it is handed over again (1000, if it is not said). Only its key waits.
- `stalledAfter`: after how many times without an `Ack` the host is told that the message does not go on (3).
- `from`: where a new group begins.

**A reader that comes late.** In a log that has had messages, the host says where a new group begins, `logs: { jobs: { log: "orders", from: "left" } }`: at the `"end"`, with what comes from now on; with what is `"left"`; or at the `"beginning"`, which is refused once a message has left. It may stay in the file, and says nothing later.

**Other limits.** A start with another `age`, `room` or `largest` changes them, and the host is told the old ones, the new ones, and how many messages leave by it. `largest` does not become less. If more than half of the messages that are not done would leave, the start is refused (`runtime.log_limits`), since a limit that was mistyped takes away what nobody can bring back: `7 * 86_400` is ten minutes, and not a week.
If it is meant, `loses: N` in the options of the log allows that N messages leave that are not done, and no more. In a log that nobody reads each message counts as not done.

**A folder that was copied back** lacks what was appended after the copy, and would give the same places to other messages. Say so with `restored: true`, for one start: each log gets a new identity, and a place from before is refused to readers outside. A start that is killed meanwhile is completed by the next one, with the option or without.

**From outside the components** a program has each log in `service.logs`:

```ts
const { orders } = service.logs;
await orders.append("Entry", "#cart-7", { b: "#two lamps" }); // { outcome: "appended", at }, or { outcome: "full", free, group, key }
let { records, next, end, gone } = await orders.read();       // from the beginning: { at, key, message, fields, time } of each that is there, and how many have left
({ records, next, end, gone } = await orders.read(next));     // and on from there
orders.report();                                              // what is in it, and for each group what it has not done, and what does not go on
```

- `append` puts one message at the end. With `outcome: "full"` nothing was appended: `group` and `key` say who is in the way. An append that got no answer, since the process was killed, may be there, and made again it is there twice. What has to be there once comes in by a port of a component, whose request has an id.
- `read` gives whole messages, `most` bytes of them together (1 MiB, if it is not said), and one at least. With `end: true` there is nothing more for now. It is no group: nothing waits for it, and no place of it is kept but by the caller. It gives each message that is in the log from the place on, also one that a notice or a report names, and passes over none without a word: `gone` says how many of those between the place that it was asked for and `next` have left, and is 0 where none has. Without a place it begins at the beginning of the log, so what left before the first message counts too. A log that removes messages has such gaps anywhere, since with `"refuse"` what is done leaves from any place. Where they are the messages say: one has its own `gone`, if so many that were directly before it have left. What is in the `gone` of the answer and of none of its messages has left after the last one. A log on which nothing is done in this run (`log_damaged`) is not read: messages can be missing there, and the error says why. To see what is there all the same, as before the damage is cleared up, say `read(place, { damaged: true })`. What it gives has the reason in `damaged`, and is no whole account of the log.
- `report` says how much is in the log (`records`), which offset the next append gets (`end`), which one comes after the last message that left (`start`; with `"refuse"` there can be messages before it), and how many steps wait for room to append to it, with since when the one that has waited longest does (`waits`: `count`, `since`). Where nothing is done on the log in this run, `damaged` says why, and what the report counts is what is there. For each group of readers (`groups`) it has
  - `left`, how much the group has not done, and `first`, the first message of that;
  - `held`, the instances that have a message in hand; and `marks`, for how many keys it will be told `Truncated`;
  - `stalled`, the messages that do not go on, as `log_stalled` tells them, but for those that wait for a place: `why`, how many `times` each was given, and since when;
  - `waits`, the messages whose step waits, the one that has waited longest first: `for: "room"` in a log or on the disk, or `for: "place"`, one of the `max` of its port. It has waited since `since` without a break, for the one or the other. One that had its turn and comes again, after a `Nack` or an error of the host, waits anew. Where it waits for a place, all of them are taken, or an older step that waits for room will need the next one. `log_full` tells of the first kind, and `log_stalled` of the second.

  Each message in `stalled` and `waits` has its place (`at`) and its `key`. With `mark: true` it is the `Truncated` that stands for the missing messages of that key, up to that place.
- A *place* (`at`, `next`) is a text with the identity of the log in it. One from before a restore is `runtime.log_place`, and is never read as another one.
- `await service.remove("mail")` ends the groups of a component that is not served any more: what they have not done waits for nobody then. It does not come back: under its old name the component is `runtime.log_group`. What it answers has ended, on the disk. If the disk is full it throws (`runtime.store_unusable`) and says which groups have ended before; called again, it ends the others.

**What the host is told** by `onNotice`, with the name first. A message is named by its place. Its key is not told, since it may be personal data; a report has it. What a component tells comes there too, if it has no `onNotice` of its own, with its name before it; it names instances, as with
`serveDurable`. A breach of one that has no `onBreach` is on standard error, with its name as well.

| notice | when |
|---|---|
| `made`, `restored`, `log_limits` | a start made something; gave the logs another identity; changed limits |
| `log_unserved` | at a start: a group is on record, and its component is not served. The log keeps what it has not done, or loses it |
| `log_damaged` | at each start, for a log of which the disk may have lost the last message: where its bytes are, and what to find out before they are moved away; or for one whose check finds that the store lost a part of it. Until then no message of the log is handed over, no step that appends to it is made, and a read from outside is refused if it does not say `damaged: true`; a start that would change the log is refused (`runtime.store_damaged`). What does not touch it goes on |
| `log_lag` | the first message that a group has not done is older than `lag`, an option of the log in ms (an hour, or 80% of an `age` that is shorter); or what it has not done takes 80% of the `room`. Told again at twice as much |
| `log_full` | an append was refused for want of room, or a step waits for it, with who is in the way. Of the steps that wait the one is named that has waited longest for that log, with what it asks for there; one that waits for a place by now, and for no log, is not. Where no step waits, what was refused is told: an append from outside, or that of a step on a message that came by a port. Told again after a minute, and then each time that it has lasted twice as long. It is over when there has been room for a minute and nobody was refused and no step waited: then the next one is told anew. Before that it is the same one, and the notice says "again and again": a log to which messages come faster than they are read has room for a moment after each that is done |
| `log_circle` | an address in `peers` that was not there at the start goes to a component of this host, and a start with it is refused (`runtime.log_circle`); or nobody can say where an address goes with which that would be so. Once for each such address |
| `log_removed` | messages left that a group had not done: how many, and by what. At most once a minute for a group, with the sum |
| `log_stalled` | a message does not go on, or the `Truncated` that stands for missing ones, once for each in a run: it was ended `stalledAfter` times without an `Ack`; or its step broke a property, or threw; or its body cannot be read; or it waits for its window longer than `lag`. What is behind it of its key waits, and nothing else. And where messages wait for a place of `max`: for each port of an instance the one that has waited longest, when that is as long as `lag`, and again at twice as much, with what it waits for: an older step that waits for room and will need the next place, or the messages that the component has in hand |
| `log_turn` | an error of the runtime or of the store, which is told with it, cut what the run does with the logs. What is on record stays so, and the run goes on with it. The third one ends the service (`failed`), if each came within a minute of the one before |
| `log_clock` | the clock of the machine is behind the last time on record; or it went ahead at once; or the process stood still |

**The clock.** Time in a log never goes back. A time in which the service was closed, or in which the process stood still, counts for an age. But a message that had time left when it began has some after it too: 15 minutes, or what it had if that was less. So the component gets its turn before the message leaves. A clock that is set ahead by mistake cannot be told from a machine that slept: both are `log_clock`, before anything leaves. If it was a mistake, close the service within that time and start it without an `age`, and nothing is lost. To set the clock right is
not enough, since the time of the log stays where it was. The time of a `close()` is put on record. If the disk is full then, the host is told so, and what the next start takes for the time at which the service ended.


| code | when |
|---|---|
| `runtime.component_missing`, `runtime.log_missing` | the folder has no such component, or no such log, and `create` is not true (`folder`, and `component` or `log`) |
| `runtime.log_unbound` | a port with `log on` without a log, or a log for a port without the word (`component`, `port`) |
| `runtime.log_type` | a port does not fit what its log takes, or nothing says what a new log takes (`component`, `port`, `log`, `message`, `why`) |
| `runtime.log_needs_truncated` | the log removes messages, and the contract has no `Truncated` (`component`, `port`, `log`) |
| `runtime.log_too_small` | a limit of a log is below what comes to it (`log`; `limit`: `room`, `largest` or `key`; `has`, `needs`) |
| `runtime.log_circle` | components and logs wait for each other (`path`: the names on the way, a log as `log NAME`) |
| `runtime.log_group` | a group does not go on so, or does not begin so (`component`, `port`, `log`; `why`: `removed`, `port`, `log`, `terms`, `place`, `unread`, `from` or `gone`) |
| `runtime.log_limits` | other limits that do not fit (`log`, `why`; `loses`: how many messages would leave that are not done) |
| `runtime.log_record` | the log does not take a message that `append` was given (`log`, `message`, `why`) |
| `runtime.log_place` | `read` was given no place of this log (`log`, `place`; `why`: `form`, `life`, or `end`, which is after the end of the log: in an older copy of the folder, or where the disk lost the end of it) |
| `runtime.log_form` | a form of a log that this version has not yet (`form`: `by_piece`, `layouts`, `share`, `lag_drop`, `compaction`, `type_growth`, `made_again`, `other_store`) |

### The trace of a run

A runtime can write down what it did, so that the run can be held against the component afterwards (0.2; docs/design/item2-proof.md). The trace has one entry for each step: the message or the timer, the instant, the readings of the counters
and the answers of the externals that it used, and what came of it: the outcome, the events, the messages sent, and the state of the component after it. It has one more for each step that was refused, with the violation, and for each word of a peer that took a message or lost it. It has no entry for a read, nor for a delivery that made no step
and changed nothing (a deferral, a copy answered from a record, a timer that was set for another instant). With the service kept in a folder:

```ts
import { serveDurable } from "vizlang/runtime/http";
import { traceFiles } from "vizlang/runtime";

const service = await serveDurable(generated, {
  folder: "data",
  create: process.argv.includes("--create"), // for the first start alone
  peers,
  trace: traceFiles("traces"), // a folder that is there
});
let timer: ReturnType<typeof setTimeout>;
const exports = () => {
  let more = false;
  try { ({ more } = service.runtime.exportTrace(50)); } catch (e) { console.error(e); }
  timer = setTimeout(exports, more ? 1 : 1000);
};
exports();
void service.ended.then(() => { clearTimeout(timer); });
```

- **Where it is.** The entry of a step is in the record of its commit, written with the state and before anything of the step leaves, so no crash can part the two. `exportTrace()` appends the entries that no export has yet to a file, puts them on the disk, and returns how many `entries` they were. It looks only at the instances with something new; in the first export of a run, at all. The process does nothing else meanwhile, so give it a limit, as above: a call then
  appends so many entries at most, from so many instances at most, and says with `more` whether one made now would append more: the limit cut it, or a step was taken while it went on. Go on while it does. `skipped` has the names of the instances that it may not read: one in quarantine (`onStoreBreach`), and the one whose step calls
  the function of the host that exports. They are no `more`, since a call made now could not read them either. Nothing of them is lost: the store keeps their entries, and the first export that may read the instance appends them (up to its limit: with more of them than that, the calls after it do the rest). For the one whose step is going on, that is the next call after the step.
  One in quarantine stays so until the run ends: see to its store, as `onStoreBreach` says, and the next run exports it. Until then the trace of that instance is not whole. The store keeps
  an entry, also over a restart: a run exports what the one before it left, after `close()` and after a kill. (A service that has ended exports nothing: the call throws. So the last export is before `close()`, or in the next run.) So a host that never calls it has a folder that grows with each step, and one whose export throws (a full disk, say) loses no entry: the next export has them, or the next run (see "The files"). An entry may be in the files twice: the store notes an export with the next step of the instance, and where the run ends before that step, the next run appends the entry again. It is the same line, and counts once.
  One export at a time: a call from a function of the host that an export is calling (`onStoreBreach`, or the trace's own file) throws a `RuntimeError` with the code `runtime.reentrant_export`, and appends nothing. Where the function catches it, the export that is going on goes on; where it does not, that export ends with it, and the next one appends what is left (where it was the trace's own file that did not catch it, see "A file of the host's own").
- **The files.** `traceFiles(dir)` makes one for each run that exports, `<store>.<n>.viztrace`, in the folder `dir`, which must be there, and closes it once the run has ended. The folder is the host's, and is not the service's own. All the files of a store together are its trace, in any order: each entry says its instance, and its place in it. A run that is killed as it writes leaves the last line of its file cut: a reader leaves that line out, since a later run exports the entry again. A write that fails is taken off the file, and the next export goes on with it. Where that fails too (the disk is away), the file may end in half a line, and takes no more: each export of this run throws, and the store keeps the entries. Once the disk is there again, end the run (`close()`) and start another, which exports them to a file of its own.
- **In process** (`serveHttp`, and `Runtime` of `vizlang/runtime`) the option is a function of a line, and `traceFile(path)` makes one for a new file, which writes and syncs each line before its step has any effect. It is open until you call its `close()`, which you do once the runtime is to take nothing more: a step after that is refused, since its line has nowhere to go. There is nothing to export, and nothing to go on from: the file is the trace of that one run.
  Where the file fails, the step is not made, and the message may be given again. A refusal that the file does not take is none either: `onViolation` is not called. But a breach that the step found is told to `onBreach` all the same, once, and the file has it with the next line that it takes.
- **A file of the host's own.** `trace` may be any function of these forms: of a line (in process), or of the store's id to an object with `write(line)` and `sync()`, and with `close()` if it has something to close, which is called once the run has ended. It is the one that the options had as the runtime was made. Each returns once it has done it. One that throws stops what it was for (in process the step, which changes nothing; of `exportTrace`, the export), and its error goes to the caller. One that gives a promise is refused so too, since a promise
  does not say that the line is there. What a file owes when it throws is that nothing of the line stays in it, since a line after half a line is damage that no reader takes. In process the function sees to that itself: it takes off what it wrote, or throws at each later line. Of an object, `cut()` does it: it is called after a `write` or a `sync` that threw, and takes off everything
  after the last `sync` that returned; the next export writes those lines again. An object with no `cut`, or one whose `cut` throws, gets no more lines from this run: its exports throw, the store keeps the entries, and the next run exports them to what `trace` gives it then.
- **What is in it.** The values of the messages and of the state, as they are: a trace with personal data is to be kept as the store itself is.
- **The form.** A file is lines of JSON. The first is a header: `viz-trace`, the number of its form, 1; the `runtime`, `in-process` or `durable`; the `store`, where there is one (not in process); the SHA-256 of the `service`, of the `component` and of the code that was `generated`; and the `options` that say what the runtime may do and how much it keeps (so export until there is no `more` before you start a store with a larger `idHorizon` or `recordHorizon`). Each line after it is an entry, of `form` 1. Its instance is `x`, and its version there is `v`, which counts from 1 with no gap; `hprev` is the `hstate`
  of the entry before it, so that one that is missing is seen, and one in another's place. In process `hstate` is the SHA-256 of the entry itself, so that one that was changed is seen too. In a store it is that of the state which the step left there: it says nothing of the other fields of its line, and a change of those is seen only where the steps are then none of the component. A later version may add a field that changes nothing of what is read from the others; whatever else it changes takes a new number, and a reader refuses a number, or a kind of entry, that it does not know. The fields are in section 2.2 of the document.
- **What it costs.** With a trace a step took a tenth to a sixth more processor time, its exports included, on a small service whose entries have 500 bytes; without, nothing that could be measured. The numbers are in section 5 of the document.
- **With no `trace`** nothing of this is written and nothing waits for an export. The steps that a store took so cannot be held against the component later, and each record says so (`short`). What an earlier run wrote with a trace, and did not export, stays in the store all the same, and takes its room there. To have that room back, run with `trace` again and export until there is no `more`: each instance that is not `skipped` then lets its own go within the next two steps that it takes (the first one notes the export in the store), and one that takes none keeps them. So give `trace` at the first start of a store whose run is to be checked.

The conformance suite (`npm run test:conformance`) checks the generated code in the runtime against
`viz run`, in process and over HTTP, on traces that cover every protocol transition and every handler
branch of the examples (see `test/conformance/`).

## Known limitations (0.x preview)

The full list, with what each limit means in practice, is in [limitations.md](limitations.md). In short:

- There is no "at least N" (no minimum count of events).
- `respond` (an obligation) without `within` is checked only when all clients are quiet.
- Value-bound monitors add states.
- There is no state reduction for duplicated messages.
- Amounts in properties are linear and bounded: no product of two amounts, and each `count` and `sum` declares a bound.
- No property is about several instances together.
