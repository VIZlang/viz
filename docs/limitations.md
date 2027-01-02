# Known limitations (0.2)

VIZ 0.2 is a preview. This page lists the limits of the language and of the checker that are known today.
Some are requirements that cannot be written yet; others are checks that are narrower than their name
suggests. The language reference is [spec.md](spec.md).

## Requirements that cannot be written

- **No "at least N".** There is no minimum count of events: no "at least N A before B", no "from the N-th
  time on", and no way to tell the first occurrence of an event from the second.
- **Amounts in properties are linear and bounded.** `always` compares sums, counts and first or last values
  (0.1), but a term cannot multiply two amounts, and every `count` and `sum` declares a bound: a total that can
  grow without limit (over conversations that close and open again) cannot be checked as such.
- **One fact per property.** Each property tracks a single fact about the past. A rule that depends on
  several past facts has to be split into several properties, and some such rules cannot be written.
- **Repeated answers.** `A precedes each B` needs a new A for every B, so it does not fit a requirement
  that asks to repeat B, such as answering a client's resend again.
- **Several B for one A.** A bound value is consumed by the first matching B. Letting several B events
  carry the value of the last A needs the pattern `A(x) or B(x) precedes each B(x)`, which relies on B
  being checked before A re-arms.
- **Alternatives that bind values** must bind the same names, with the same types, in every alternative;
  fields of different types cannot be joined.
- **No properties across instances.** In a `per` component, every property is about one instance, and the cutoff
  theorem ([proof](design/cutoff-proof.md)) carries the verdict for one instance to any number of them: a property proved for one instance holds for
  every instance, however many there are. A rule over all instances together, such as a limit on the leases of all
  orders, cannot be written. A `for each` over another key than the instance's is for each value within one instance too, and `viz check` warns where
  that can be misread (`warning.for_each_in_one_instance`). The way around it is a map in one component, whose `max N` then bounds the entities it
  holds: one more is `capacity_exceeded`.
- **Requests and responses are paired only by a request clause.** With `request Add -> Added within 200ms else Busy` in the
  contract (docs/spec.md, "Request clauses") each request has one reply, and `viz check` proves it. Elsewhere no property ties a
  provider's response to the specific request it answers.

- **Timelines have limits in 0.1.** `viz check` does not take a timeline and `time` or a date clock in one program,
  and is inconclusive on window bounds or offsets beyond 2^47 and on more than 256 constants in the comparisons of
  two values of one timeline. The model's integers do not wrap: code that computes on unsigned 32-bit heights agrees
  with it only while every result of its arithmetic, such as `expiry - delta` or a sum, stays within 0 to 2^32 - 1.
  The runtime holds each counter and timeline value relative to the instance's first reading, as the model starts
  each counter at 0 (docs/design/durable-l0.md, L0-F7): a reading more than 2^53 - 1 away from the first one, which
  the model's counter cannot reach, and a step that would store a timeline value beyond 2^53 - 1 as an absolute
  number, are refused (the step throws; over HTTP a 500). The first changes nothing; the second changes nothing but
  the counters, which keep their reading, as after any refused step (it is what the world did).
- **A named time zone is fixed in the program** (docs/spec.md, "Named zones"): each date type has one zone, and a zone
  chosen per instance is O1 of docs/design/item4-proof.md, section 11. `--engine bdd` takes
  the dates of a named zone and their clock, in a program without `time`.

## Checks that are narrower than they look

- **`respond` is checked only when all clients are quiet.** It finds a component that never answers once
  the clients stop sending. It does not find a slow answer, and a provider that keeps sending messages
  (in a loop, or spontaneously) can keep the obligation from being reported: a component that waits
  forever on such a provider violates neither `respond` nor the deadlock check.
- **`respond` has no exceptions** ("respond B unless C"), and it opens at every occurrence of A.
- **`respond` on a `provides` port** whose protocol state only allows sends adds nothing to the deadlock
  check, which already reports that case. A port with `dead_letter` is the exception. A component that never answers may not be a
  deadlock there: the broker gives the message up and sends the next one, without end. With `dead_letter 1` such a component is proved
  if it has no property. Ask for the answer: `for each k: after jobs[k]?Job respond jobs[k]!Ack or jobs[k]!Nack` gives the
  violation (`after jobs?Job respond jobs!Ack or jobs!Nack` in a component `per` key).
- **An old A can justify a late B.** In `A precedes each B`, an A stays available until a B consumes it,
  however much later that B comes.
- **Scopes judge the opening event.** In `after S until T: never E`, if S itself matches E, the property is
  violated at S.
- **Network copies of requests.** Without `idempotent`, a network copy of a request to a provider is
  processed as a new request, which can reopen a flow that had finished.
- **A reply is matched to its conversation by key only.** On a keyed `requires` port, a key can be used again
  once its conversation has closed (a timeout, for example). A reply that arrives late, or a retry of a reply whose
  step was refused (its `Message-Id` is not kept, docs/spec.md), then reaches the new conversation under that key,
  and is processed there if its protocol admits it. The check covers that delivery, since the environment may send
  that reply to the new conversation; what it cannot know is that the reply was meant for the old one. Where that
  matters, use a key for one conversation only: a late message then opens a conversation of its own, or is rejected.
  (The key must be new for both ends. A contract timeout at one end tells the other nothing, which goes on in the old
  conversation.) `key exchange` helps with a peer that sends back the exchange id of each request in `Conversation-Key`:
  the runtime discards a reply that names a closed exchange. It does not help between two VIZ services: a VIZ service
  names no exchange in its replies, so a late one is read in the exchange that is open, or opens one where the contract
  lets the peer open it. A field of the messages that says which request a reply is for lets the component see that it
  is an old one, but the protocol has moved by it all the same: it helps only where the contract still lets the right
  reply come after it.

## Cost of checking

- **Value-bound monitors add states**, because the monitor keeps the last bound value after it has been checked:
  `examples/payment` has 537 states with `same_amount`, and 419 without it.
- **No state reduction for duplicated messages.** With `dup` faults, some services grow too large to check.
- **Ordered or computed integers are listed in full.** Every value is explored, so nothing is missed. An
  integer field that the component compares with `<`, `<=`, `>` or `>=`, or adds to, is sent with every
  value of its range, and a wide range multiplies the states by its size. Integers that are only stored,
  forwarded and compared with `==` and `!=` cost no more than opaque values (see "Values" in
  [spec.md](spec.md)). When the budget runs out, the `inconclusive` reason names the fields sent in full.
  Engine E4 (`--engine bdd`) keeps them as sets instead, in a program of its subset (see "Engine E4" in
  [spec.md](spec.md)).
- **State budget.** The search stops when it has found more states than its budget (`--max-states`,
  10,000,000 by default) and returns `inconclusive`, with the budget in `max_states` and the variables
  that keep growing. This is a resource limit, not a limit of the language: with a larger budget the same
  check goes further, and a finite system always ends with `proved` or `violation` given enough memory. A
  state takes about 55 to 105 bytes, plus about 60 bytes for each distinct integer value when a wide
  range is sent in full. Variables that the requirements do not need add states. There is no
  time limit.
- **Parallel search (`--workers N`).** It covers the search without time only: a program with time, a program of
  the 0.x forms and `--engine bdd` are checked serially whatever N. Each worker holds a copy of the
  tables of the store and its own heap: about 40 to 70 MiB more per worker on the programs measured, so 8 workers
  can take several times the memory of the serial search. A worker's answer for a chunk of states is bounded (16 MiB,
  and the successors the remaining budget can take plus 4,096); past that, the main thread expands the rest of that
  chunk itself, with the same result. One expansion is not bounded: a state is expanded with all its actions listed
  first (a message of two `int[0..1000]` fields is a million sends, about 350 MiB), serially as in a worker, and N
  workers can each expand such a state at once (about 2 GiB with 4 workers, measured, against 0.4 GiB serially). If a worker stops, or makes no progress for two
  minutes, or worker threads are denied (Node's permission model), the search goes on serially from where it was, with
  the same result. The command ends its workers when it
  ends. (In this repository, a test that calls `check` many times keeps an idle pool between the checks, and
  `disposeWorkers()` of `src/check/oracle.ts` ends it.)
- **Very deep nesting.** The parser is recursive: an expression nested tens of thousands of levels deep (for
  example 100,000 parentheses) exhausts its stack. `viz check` then reports an internal error (exit code 4),
  not a verdict. The parallel search gives its workers about half the stack depth main has left, so that a state
  too deep for main overflows a worker first and main redoes it; frames differ in size between the tiers of the JIT,
  so an expansion within a few percent of main's limit may still finish on a worker and give a verdict where the
  serial search ends with exit code 4 (docs/design/item11-parallel.md, section 7.3).
- **Time (0.1).**
  - Comparing two stored instants (D2) splits zones: a program with many such constants, or a `duration` type with
    many values in them, has finer zones and more states. Its exactness is proved in docs/design/at14-proof.md.
  - A timer re-armed periodically inside a long deadline costs about deadline / period zones (a 5 s poll inside 24 h is
    about 17,000); a year of 1 s polls exhausts the default budget. `--accelerate` (0.2) skips the periods in which
    nothing else can happen, and with a timer lag it explores the others (clients that may send at any time) together
    from the (period / lag)-th on: with one periodic timer, the cost then does not depend on the deadline. It still does
    where clients may send at any time and the lag is 0, or a second periodic timer cuts the first one's waits short
    (two heartbeats of 1 s with a lag of 300 ms: 391 states inside 10 s, 3,631 inside 80 s, with and without the
    option), and for every timer of a program with a clock of dates (`now(D)`, a timer at a date, a window of a date
    field). A result that the search without the option reaches within the state budget is not lost with it: that search
    runs when the accelerated one stops, so a check that ends `inconclusive` may take twice the time. These are open
    items, with their proposed solutions: docs/design/item7-proof.md, O4, O6 and O3.
  - With `--accelerate`, a counterexample marked `counterexample: "accelerated"` is a real run of the program, replayed
    by `viz run`, but it may not be the shortest: the search that finds the shortest stopped at the state budget first.
    A larger `--max-states` may give the shorter one. One that skips more than 100,000 periods, or whose steps in them
    take more than 100,000,000 characters, is not given: the result is `inconclusive` (`limit.accelerated_trace`), and
    its reason names the violation found.
  - Durations near the largest (2^47 ms) with a few instants and timers at once (seven and one are enough in a program
    of the tests), or a violation that comes 2^53 ms after the start or later, can take the numbers of the checker beyond
    the exact integers: the result is then `inconclusive` (`limit.beyond_exact`), never a verdict. Dividing all durations by
    a common factor gives the same result, if the component has no clock of dates and adds no duration to a date; if not,
    hold fewer instants and timers at once. That the checker gives a result itself is an open item:
    docs/design/at14-proof.md, A1.
  - An instant cannot be sent, passed to an external or bound in a property.
  - The runtime checks the timed responses (`within`) when time passes (`tick`) and at each step, not between.
- **Faults (0.1).**
  - A message that comes too early under `reorder` or `order none` is rejected, or ignored by the peer, and does not come again:
    there is no form for a receiver that keeps it until its turn (see "What reordering changes" in the spec).
  - There is no `dup any`.
  - A lost message on a `requires` port without a timeout leaves the component waiting. A contract timeout
    (`S after D ! M -> F`, see "Time" in the spec) is the way out; it needs a keyed contract (`key k: K` or
    `key exchange`).
- **Keys (0.1).**
  - The runtime does not monitor `for each` properties; `viz check` checks them.
  - A `dedup` record holds the replies of the copy's own handler. A reply sent later, by another handler, is not sent
    again for a copy, but for one: on a port with `redeliver`, an `Ack` sent later is kept with the record.
  - The runtime replays a copy only from a record for the same port, conversation key and message id. The checker keeps a record as long as a copy can
    arrive, also after its conversation closed. Since 0.2.0 the runtime keeps every record that a copy within the fault budgets can need while its conversation lives, and the last 64
    others of each port ("The runtime's records" in the [spec](spec.md)). Open: a copy in a conversation that has closed, or on a port with `order none`, comes to no record once 64 newer ones of the others came. The checker
    answers it again; the runtime does not run it, and tells a breach. `retention.records` keeps more, and docs/design/durable-l0.md (Lemma D2) has the ways to close it.
  - A copy runs its handler again, if its protocol state allows it, when its id has left `retention.ids`, when it arrives after a restart of a runtime that keeps its state in memory (`Runtime`, `serveHttp`; `serveDurable` keeps
    its records in the folder), and, but for `serveDurable`, when it arrives in another conversation than its original. What is proved of the component holds of such a run too: to the component it is one more message of its client. What does not hold is
    that `dedup` handles a message once, and what the peer may assume: it gets a second answer, with an id of its own, which it can take for the answer to another message. So a property that you
    conclude of two services together, each proved alone, needs that these copies do not come.
  - In 0.1.0 to 0.1.3 the runtime keeps the last 64 records of each port and no other. A copy of any older message runs its handler again, with no breach: also one within the budgets, and in a conversation that lives.
  - The runtime infers that a peer took a message still in flight when the peer's next message implies it (a lazy
    receipt), and a step has the room of what every explanation has taken. With a `loss` budget it infers fewer receipts, since a
    message that was given up may still arrive, but the room of the queue is that of the ports below. Open: on a port with
    a `dup` budget, or whose queue to the component may be reordered, the explanations count the network's faults
    without their budget, and more messages of the peer on their way than its `queue` allows. So while messages are not settled a step that
    the checker takes can still be refused as `queue_full` (on each port with `redeliver`, in order or not, a step that finds no room waits instead, as `deferred`, until what was sent before it has settled): with a `dup` budget wherever the room needs a message that is not settled, and out of
    order where the peer could have sent more than `queue` messages at once, or where messages of an earlier conversation of the key could still be on
    their way by the contract (docs/design/durable-l0.md, lemma G, has the measure, and the design that would close it). The
    step changes nothing, and once they settled the queue no longer stands in the way of the peer's message, sent again: the
    protocol and the windows of time and timeline values are checked anew.
  - On the other ports, the runtime takes a peer's message although it cannot tell which messages in flight the peer
    had taken before it sent it, and leaves those in flight until they settle. Past `queue + max(queue, 64)` messages
    in flight on one queue it defers the peer's next message (outcome `deferred`, reason `receipt`; HTTP 503 with
    `Retry-After: 1`), and tells the host through `onNotice` (docs/design/durable-l0.md, 6.7). The sender must then
    send the same message, with the same id, before any later one of that conversation, for as long as it is deferred:
    the adapters of VIZ do. A client that gives it up and goes on has lost a message, so its port must declare `loss`:
    the runtime then counts on it that the message may still arrive, after later ones. Without the budget it does not,
    and may take a message of the component for received that the client never took (durable-l0.md, L0-F19, with the
    solutions for such a client). The same holds of a message given up after a try with no answer: `serveHttp` and
    `serveDurable` send it until its receiver answers (spec.md, "Outgoing"), so a conversation waits while its peer is
    down. (With `attempts` set, `serveHttp` gives up as lost a message of which no try can have come, as when every
    connection was refused.) A `serveHttp` whose process ends loses what it had not settled, and a try of it may still arrive. The
    deferral ends as the messages in flight settle. A peer whose messages are never settled waits, and so does one that
    acknowledges a message only once its own next message was accepted (C4w: over HTTP, answer the POST, or answer it
    when the other request gets the 503).
  - Two VIZ services on a contract with two loops can come to be in different ones, each keeping to its own model, with
    more messages sent in both directions than the other end takes. One event is enough: a contract timeout at one end,
    after which that end, or a late message of the other, opens the key again. Past the bound above each then waits for
    the other for ever (durable-l0.md, L0-F15, open): no message is lost, but that conversation stops, and keeps its
    place in the port's `max`. Each host is told through `onNotice`. That a component opens each key once does not
    prevent it. `viz check` warns of a contract on which it found such a run (`warning.two_loops`). No warning is no
    proof: the search has bounds, and goes on from one timeout (durable-l0.md, "The warning of the checker").
  - An instance that a version before these rules stored is corrected as it is read (durable-l0.md, 6.7, "Stores and
    versions"), but for one thing: an exchange that a contract timeout's handler opened again there has the id of the
    one that closed, and until it ends the late reply of the first is taken for its own, which is then rejected. So a
    service whose handler does that lets its queues drain before the upgrade. And where the store does not say where the
    peer is (messages of the two ends may cross, or come twice or out of order, or be given up within a `loss` budget,
    or the contract has a timeout or `key exchange`), the peer's messages settle nothing for it any more: each message
    to it waits for its own settlement, until the conversation ends, or for good on a port without conversations. To go
    back to such a version, let the queues drain first: it counts every message in flight against `queue`, and can
    refuse a timer's step for it.
  - What the runtime keeps of a peer is bounded: the states of its contract times the messages of the component that
    it may not have taken yet, in flight or among the last 64 settled, 8,192 places in all. Past that the runtime no
    longer tells apart the messages it had up to there: it infers no receipt from one of those alone, and they stay in
    flight until they settle. No message is lost for it.
  - A message with a value of type `time` or a timeline value is checked against its window at each attempt: one whose
    window passes while it is deferred is then rejected (`late` or `window`), not taken.
  - The sender must give the original and every copy the same message id (`receive`'s `id` option, or the
    `Message-Id` header over HTTP) and the same conversation key, and each distinct message an id of its own. A
    new message whose id and conversation match a record is answered with the earlier replies, and its handler
    does not run; a message without an id gets no record and finds none.
  - A client cannot resend its last message once its conversation has closed and nothing of it is in
    flight; a copy already on the network may still arrive and opens a new conversation (or is answered
    from a `dedup` record).
  - The states of a keyed program are in the compact store too: 124 and 127 bytes a state on two programs, measured before the last
    reduction of the store (docs/design/item11-sharing.md).
- **Brokers (0.1).**
  - `redeliver` and `dead_letter` apply to a keyed `provides` port. The contracts of `std/broker.viz` are copied
    into a service file: VIZ 0.1 has no imports.
  - The contract takes one message of a conversation at a time (`type.broker_second_message`). A partitioned log that is read again from
    its last committed offset, across keys, is not in the model (docs/spec.md, "Brokers"). One that is read key by key is: `log on p`.
  - The search may reach the limit of states, whatever it is, for a message with an instant or a value of a timeline on a port
    with `redeliver` when it has to search a second time (docs/spec.md, "Brokers"), and for a contract in which the broker may send a message while the last answers of a conversation are on
    their way (docs/design/f9-redelivery-proof.md, J2 and J3, with their solutions). The same holds for jobs with the keys of other jobs in
    their bodies, when only a job that the broker does not send would reach a goal or break a property (J6 there).
  - The broker's adapter has eight duties, and the broker one, which `viz check` lists with `proved` (docs/spec.md, "Brokers").
  - In durable mode the time of a step grows with the messages of the instance that wait at the broker after a refusal; no result depends on it. This and what
    else is open in the runtime's part (B1 to B16), with the solutions, is in docs/design/f9-redelivery-proof.md, 9.12.
  - **Logs (`log on p`, 0.2).** `serveFolder` serves a program with the word, with the components and the logs of one process in one folder (docs/spec.md,
    "Components and logs in one folder"). `serveDurable` refuses each one, and `serveHttp` one that appends. In process the host puts what `output` gives it into the
    log. `viz openapi` has no description yet of a program that `serveFolder` alone serves; what closes that is the description for `serveDurable`, without the ports that are at a log.
  - That two components with a log between them do together what each is proved to do is argued (docs/design/log-proof.md) and tested, and not proved by `viz check`, which takes one component. The
    code of the log is tested against its rules, and is not itself proved.
  - That a reader which keeps the rules of docs/spec.md, "Logs", is the broker of the model before a log of somebody else is open: it is argued, and
    searched with one key and up to three messages (`test/broker-log-reader.ts`), and not proved. What closes it is a proof for any number of messages that also covers what the
    runtime makes of each delivery (docs/design/log-proof.md, 9.1). A log in the store needs no such reader.
  - That a real broker behaves like its declared variant is an assumption, which no proof covers; the runtime has no
    adapter to a real broker in 0.1. A broker may deliver a message again before the component's replies have reached
    it: no reply is then taken for received, and each stays in flight until the transport settles it
    (docs/design/durable-l0.md, L0-F10).
- **The runtime (0.1).**
  - `Runtime` and `serveHttp` keep their instances, their state and their `dedup` records in memory: a restart loses them.
    `serveDurable` with a `folder` (0.2) keeps them on a disk ("A service that keeps its state in a folder" of docs/spec.md); it does
    not take a program with request clauses yet, and it cannot tell an older copy of the folder from the folder itself (docs/design/durable-folder.md, section 5).
  - The checker lists at most 12 results of external predicates in one handler run (calls that a `pure` external
    answers from its memo do not count); a run that needs more is cut, and the check ends `inconclusive` unless it
    finds a violation elsewhere (0.2, D6). `viz run` and the runtime answer every call, and `viz check` reports the
    most calls each handler can make (`external_call_bound`).
  - A generated module runs only in the runtime of the vizlang version that generated it (0.2, PO17): after an
    upgrade, every module must be generated again, even when its sources did not change; an older module is refused
    with `runtime.module_version`.
  - `viz gen` validates each module before it writes it (0.2, PO17): the validator checks the text against the
    rules of docs/design/po17-proof.md, and the lemmas (docs/design/po17-lemmas.md) are written proofs, reviewed but
    not machine-checked, with bounded checks. The validator, its parser of the generated subset and the lemmas are
    trusted, as are the JavaScript engine and the TypeScript toolchain that compiles the module. The validator sees
    the text only: a change to a helper of the runtime, or to the interpreter, is outside it. The lemmas' bounded
    checks and the conformance suite compare the interpreter with the generated code, so they find such a change only
    where the two stop agreeing; a helper both sides share (`imod`, say) can change on both at once and leave them in
    agreement. The helpers' own tests (test/arith.ts for the integer ones) check their results directly.
  - One message at a time per instance is enforced, not queued: a host callback that delivers to the entity whose
    step is going on (an external's adapter calling `receive`, say) gets `runtime.reentrant_delivery`, and the host
    must deliver again after the call returns. The runtime has no inbox per instance in 0.x.
  - The generated code runs a `for` and an aggregate in the collection's order only. That order is one the checker explores, so every
    run of the code is a run of the model; but a trace of `viz run` that gives another `order` for a loop whose body
    does not commute, or for such an aggregate, cannot be reproduced by the runtime.
- **Engine E4 (0.1).** `--engine bdd` takes the forms of 0.x, dates (their clock too, without `time`) and values of
  `duration` types, with properties that bind no integer and no date field; a state has at most 64 integer places, and
  the search stops as `inconclusive` beyond 4,000,000 BDD nodes, when its tables of the
  calendar functions would take more calls than `--max-states`, or when a run can start in more stretches of its date
  types than that.
- **Maps and sets (0.1).**
  - An entry's instant is stored as a time variable's is: `t + D` is not, and a timer starts at `now ± D` or at a
    stored instant without an offset.
  - Each entry's instants and timers are clocks of the zone: a map of N entries with an instant and a timer each
    adds 2N clocks, and comparing the instants of two entries splits the zone on each pair.
  - Maps do not nest, and a collection cannot be sent, passed to an external or written in a property.
  - A loop or an aggregate whose body does not commute costs up to n! orders for n entries, times 2 for each call to an
    external, inside one step, which `--max-states` does not count: 7 entries with a call each are 645,120 runs, about a
    minute. Past 1,000,000 runs of one step (or `--max-states`, when that is
    given and larger) the result is `inconclusive`. Give the collection a smaller `max`, or, for an aggregate, keep the
    answer in a field of the entry. The commuting test is syntactic, so a `for` that commutes for a reason the syntax does
    not show (two writes that happen to agree, a call that no property names) is explored in every order; an aggregate is
    when it calls an external that a property names, also when that property does not depend on the order.
