# A tour of 0.1

[Getting started](getting-started.md) checks two components written with the forms of 0.x. This tour goes through
what 0.1 adds, one feature at a time. Each section has an example in [examples/](../../examples) with two
components: one that the checker proves, and one with a realistic bug that it catches. One section is of 0.2. Run any of them with

```
viz check examples/<name>/service.viz examples/<name>/<component>.viz
```

and replay a counterexample, step by step, with `viz run --trace <file> <service> <component>` (see "Running a
component" in the [reference](../spec.md)). The reference defines every form used here.

## Keys and one instance per entity

[examples/order-lease](../../examples/order-lease) serves orders. A contract with `key order: Order` has one
conversation per key, and a component written `for Orders per order: Order` has one instance per order, with its
own variables:

```
component OrderImpl for Orders per order: Order {
  …
  on cli?Open(v) {
    …
    lease = new
    send up[lease]!Ask(first)
  }
```

`new` makes a value never seen before, here the key of a lease with the lender, and `up[lease]` sends in that
conversation. `max 2` on the lender's port bounds the leases open at once. `dedup` on the client's port answers a
copy of a request from the record of the first one instead of handling it again. The checker checks one instance:
by the [cutoff theorem](../design/cutoff-proof.md), a property proved for one instance holds for any number of instances. A
property across instances, such as a limit on the leases of all orders together, cannot be written in 0.1 (it would
need a map in one component; see "Known limitations").

The property `first cli?Open(v) precedes each up!Ask(v)` says that every lease asks for the value of the order's
first request. `component-latest-value.viz` asks with the latest value instead, and fails it.

The service's comment on `queue 2` is a lesson of its own: with `dup 1`, a duplicated answer can make the client send
its next request early, so the component may answer twice before the client takes the first answer. With `queue 1`
the checker reports `queue_full`.

## Time

[examples/charge-timeout](../../examples/charge-timeout) charges a card through a bank that may lose the request.
The bank's contract times out on its own, and the service puts a deadline on the answer:

```
contract Bank {
  key exchange
  …
  protocol {
    initial Idle
    Idle ? Debit -> Wait
    Wait ! Ok    -> End
    Wait after 5s ! Unknown -> End
  }
}

service Payments {
  …
  time { timer lag 50ms }
  property answered: after cli?Charge respond cli!Done or cli!Failed within 6s
  faults { loss 1 on bank }
}
```

`Wait after 5s ! Unknown` is a timeout: if the bank has not answered in 5 s, the conversation ends with `Unknown`,
which the component receives like any message. The lag is the most a timer or a timeout may fire late, and every
proof holds for it. `component.viz` answers `Failed` on `Unknown` and proves. `component-own-timer.viz` gives up on a
timer of its own instead: when the bank still answers after the timer, the component answers the client twice, which
the protocol does not allow.

Timers (`timer T`, `start T after D`), instants in messages (`time[A..B]`), comparisons of two instants, and
calendar dates (`type Day = date 1d in … zone …`, with `now(Day)` and `add_months`) are in the reference, under
"Time" and "Dates".

## Dates in a named time zone (0.2)

[examples/daily-cutoff](../../examples/daily-cutoff) promises that an order leaves within 24 hours. A van collects
every day at 16:00 in Paris, so the dates count hours of that zone, and the service names the release of its rules:

```
type Hour = date 1h in @2027-10-30T00:00 .. @2027-11-01T23:00 zone Europe/Paris

service Dispatch {
  tz 2026f
  …
  time { timer lag 1min }
  property promise: after cli?Order respond cli!Shipped or cli!Closed within 1441min
}
```

`component-next-van.viz` makes every order wait for the next van. With `zone +01:00` in the service the vans are 24 hours
apart, and it proves. In Paris the clocks go back in the night to 31 October 2027, the vans are 25 hours apart, and
`promise` fails for an order placed on the 30th just after the van has left. `component.viz` also starts a timer that counts
elapsed time, `start limit after 24h`, and gives the order to a courier when it fires first; it proves. See "Named zones"
in the reference.

## Arithmetic and amounts

[examples/prorated-refund](../../examples/prorated-refund) refunds the unused part of a 30-day period, in whole
units:

```
on cli?Cancel(used) { send cli!Refunded(round_div(price * (30 - used), 30, floor)) }
```

Integers are exact: `* / %`, `min`, `max`, `abs` and `round_div` with a rounding mode, and a value outside its range
is a runtime error. The property compares two sums over the whole run:

```
property refund_cap: always sum(cli!Refunded(r): r) bound 12 <= sum(cli!Paid(p): p) bound 12
```

`bound` is part of the property: an amount that leaves `-12..12` breaks it. `component-ceil-extra-day.viz` counts
the day of the cancellation as unused and rounds up, so a cancellation on the first day refunds more than the
price.

Maps and sets with a declared capacity, aggregates over them (`sum`, `count`, `exists`, `all`) and `for` loops are
in the reference under "Maps, sets and loops".

## External predicates in properties

[examples/guarded-release](../../examples/guarded-release) releases a resource only with permission. The permission
is an external predicate, `allowed(u, r)`, and a property can name its outcome:

```
property guarded: store!Release(r) only if allowed(_, r) is true
```

`B only if C` holds when every `B` has a `C` earlier in the same step, with the same values for the names both bind.
`component-cached-grant.viz` remembers the last resource it was allowed to release and skips the check for it; the
permission may have been revoked since, and `guarded` fails. An external declared `pure` is instead one fixed
function: two calls with the same arguments return the same result, and the checker keeps its results.

## Brokers

[examples/queue-worker](../../examples/queue-worker) consumes jobs from a broker, with the contracts of
[std/broker.viz](../../packages/vizlang/std/broker.viz). What the broker may do besides its protocol is declared with
the faults:

```
service Worker {
  provides jobs: Deliver max 1
  faults { redeliver on jobs, dead_letter 3 on jobs }
  property handled: never jobs~DeadLetter
}
```

The broker sends a job until it has the worker's `Ack`, three times at most: a `Nack` of the third, or no answer to it, moves the job
to its dead-letter queue, the event `jobs~DeadLetter`. `component.viz` has one instance for each job. It retries a failing job twice and then parks it, and
proves. `component-always-nack.viz` refuses every failing job, and `handled` fails.

A log keeps the messages of a key in their order, also once they are read. `log on p` (0.2) says that the peer of the port is one. A port
that the component provides reads it, and one that it requires appends to it. The contracts are in
[std/log.viz](../../packages/vizlang/std/log.viz). This component copies one log to another:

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

It proves. A message comes again until its `Ack`, as from a broker, and the append is a part of the step that makes it. So send both in one
step: if the `Ack` comes in a later one, the log can give the message again in between, and one message is appended twice. `Truncated`
says that messages of the key are missing. What runs such a program today is in [the spec](../spec.md#logs-02).

## Timelines

[examples/htlc-deadline](../../examples/htlc-deadline) watches a block height, the kind of counter a blockchain
gives. A timeline is an integer counter outside the component, which may move back within a declared budget:

```
type Height = timeline back 6 max 1
```

Here a reorganization may lower the height once, by at most 6 blocks. `component.viz` checks the height on each
`Beat` and closes on the first one at or above the expiry less a delta. The protocol allows one `Close` and no second,
and the checker proves that the watcher never closes twice, reorganizations included. (The protocol does not require
the first `Close`: a property about the deadline itself needs time, as in the section above.)
`component-assumes-growth.viz` treats a height below the deadline after a close as if the close had not happened, and
after a reorganization it sends `Close` twice.

## Ordered values

`type Stamp = ordered` is a value of an infinite total order, such as a timestamp or a version counter of another
system: it is compared with `== != < <= > >=`, copied, stored and sent, with no literals and no arithmetic. The
checker keeps the order of the values in a state, not the values themselves, so the verdict holds for every
infinite order. See "Ordered values" in the reference.

## Wide integer ranges

The default engine lists every value of an integer that the component compares by order or computes with, so a range
such as `int[0..1000000000]` is out of its reach. `viz check --engine bdd` keeps those integers as sets instead, in
binary decision diagrams, and finds the same verdicts with concrete counterexamples. It takes the forms of 0.x,
dates (`now(D)` and windows too, in a program without `time`) and values of `duration` types, with properties that bind
no integer and no date field; see "Engine E4" in the reference.

## Running the code

The same component runs outside the checker. `viz gen` writes it as a TypeScript module, and the runtime in
`vizlang/runtime` runs it: one instance per entity, the protocols, queues and ranges enforced (a step that breaks one is refused),
and the properties monitored at each step (all but `for each` ones, which `viz check` covers). A proof also
rests on assumptions about the world. The runtime reports those that it can see broken, such as a timer's lag, a
timeline's budget of moves back, a clock outside the range of the dates, and a broker that loses more than its `loss`; how a host
receives these breaches, in process and over HTTP, is in the reference ("Breaches"). It tests a `pure` external only with the
option `checkPure`. Others it does not monitor; the reference and [Known limitations](../limitations.md) say what is tested and what is assumed. The conformance suite of this repository checks that the generated code in the runtime and `viz run`
agree on traces generated from each model's states to reach every protocol transition and handler branch (a
shortest trace per target, within a state budget). See "Generating code and running it" in the reference.

## Next

- [The language reference](../spec.md).
- [Known limitations](../limitations.md): what is not covered, and the assumptions of each proof.
