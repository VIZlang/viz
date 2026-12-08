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

## Types (only three forms of data)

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
- Each port has at most one budget of each kind. Writing a 0.x fault twice keeps the last one, as in 0.x.
- A proof holds for the budgets declared, and says so: `proved` gains the key `faults`, one entry per budget,
  such as `{"fault": "loss", "budget": "any", "ports": ["be"], "text": "any number of losses on be"}`.
- **Reordering changes no verdict.** A message that the protocol gate accepts out of order makes a sequence that
  the peer, which follows the same contract, could also have sent in order; one the gate rejects changes nothing
  (the sender gets an error). So `reorder` and `order none` give the same verdict as the queue in order. They are
  there for the runtime and for time (F5), where the order of arrival will matter.
- A lost request or reply on a `requires` port leaves the component waiting: `after A respond B` fails with
  `obligation`. Time (`after` transitions, F5) is the way to answer anyway.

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

- **Alternatives:** `A or B` in any position: `acq1?Approved or acq2?Approved precedes each cli!Authorized`.
- **Bound values:** `cli?Login(c) precedes each cred!Verify(c)`. The field of `Verify` must be equal to the
  field of the last `Login`. Names bind fields by position; `_` skips a field. Only in `precedes each` and
  `respond`. In an event that is both A and B, B is checked before A re-arms.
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
`;` is optional. Expressions: integers, `true`, `false`, `none`, variables, parameters, enum values,
`+ -`, `== != < <= > >=`, `and or not`, calls to externals, parentheses. There is no `&&`, `||`
or `!` in expressions, and there are no functions. `int` always takes a range. The service's types are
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
  component's protocol state in it is final (a state with no transition out). A conversation with nothing
  in flight whose component state is final closes and is forgotten: the key can then open a new one.
  - A peer's opening beyond `max` is **refused** by the runtime when it is delivered: the handler does not
    run, the sender gets an explicit refusal, and the event `port~Refused` happens. `~Refused` is the one
    `~` event and is valid only on a port with `max`.
  - A send of the component that would open a conversation beyond `max` is the violation
    `too_many_conversations`.
- **`key exchange`**: one conversation at a time, whose key is not visible (`risk!Ask`, `on risk?Yes`). It
  closes when its component state is final. On a `requires` port the runtime gives each exchange an id; a
  reply with the id of a closed exchange is stale and is discarded.
- **`per k: K`** after `component C for S` makes one instance of the component per value of `K`, created
  on its first message. Every `provides` port must be keyed by `K`; on those ports the instance key is
  implicit (`on cli?Open`, `send cli!Done`) and readable as `k`. Properties are per instance. The checker
  checks one instance, whose key is `#1`; instances share nothing, so one instance's verdict is every
  instance's (see "Cutoff" below).
- **`new`** is a value of an opaque type never seen before: `lease = new`. Comparing with `new` is an error
  (it is always different); assign it first. In the checker, `new` is the smallest `#n` that appears
  nowhere in the state (variables, monitors, keys, messages in flight, records). The runtime uses
  `#` and a random UUID.
- **`dedup`** on a `provides` port: the runtime records, for each message received on it, the replies its
  handler sent on that port and conversation. A copy of the message (by message id) does not run the
  handler; the recorded replies are sent again (outcome `replayed`). A record lasts while a copy of its
  message can still arrive, also after its conversation closed (the runtime keeps the last 64 per port).
- **`for each k:`** before a property makes one copy of it per key value: `port[k]` events count only for
  that key, events written without a key count for every key. The key's type is that of the ports written
  `port[k]`. In a `per` component, `for each` over the instance key is not allowed (properties are already
  per instance).
- **`first`** before the first event of `precedes each`: `first A(v) precedes each B(v)` keeps the values of
  the first A; a later A does not re-arm the monitor.
- Goals are reached in any conversation, and are written without a key.

### What the checker explores with keys

A program that uses any of these forms is checked by the step function (`src/run/step.ts`) with
breadth-first search (`src/check/keyed.ts`):

- The peer of a keyed port may open a conversation with any key: one already in the state, or one new
  value. Opaque values are renamed into a canonical form (`#1`, `#2`, … by first appearance), so keys
  chosen forever still give a finite search. Integers are not renamed: every value of the range is sent.
- Each keyed port has at most `max + 1` conversations in the state at once: the open ones and one opening
  that may be refused. A `key exchange` port and a port keyed by the instance key have one.
- A `for each k:` monitor decides to watch a key when a new value of the key's type enters the state (a
  peer's key or field, or `new`); the checker tries both choices. One watched key stands for all of them.
- `act` gains `key` on a keyed port (`{"type": "env_send", "port": "cli", "key": "#1", "msg": "Open",
  "values": […]}`), and `watch`, the list of `for each` choices of a step when it has one that is true.
- The counterexample's `protocol` lists the component's state in each conversation it takes part in
  (`"cli[#1]": "Busy"`); `in_flight` names queues as `'cli[#1]'`.
- **Cutoff.** For a `per` component the verdict of one instance is the verdict of any number of them: the
  instances share no variable and no queue, a property is per instance, and an instance's run depends only
  on the messages of its own key. The differential test (`test/differential/run-keyed.ts`) checks the
  checker's verdict against a concrete explorer with 1, 2 and 3 instances on random programs.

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
  sender; nothing else changes).
- **Timers.** `timer T` declares one; it needs a handler `on T { … }`. `start T after D` arms it at now + D,
  `start T at E` at the instant E (an instant already past fires at once); arming it again re-arms it, and
  `cancel T` disarms it. A timer fires at some instant in [deadline, deadline + lag].
- **Contract timeouts.** `S after D ! M -> F` (or `?`), on a keyed contract (`key k: K` or `key exchange`), with
  `F` final. When the conversation has stayed `D` in `S`, the runtime of the side that receives `M` delivers it,
  within the lag, and the conversation closes: what is still in flight on it is discarded, and the peer is not
  told. `M` has no fields. On the side that sends `M`, the timeout is ignored: there it is only the peer's
  freedom to stop sending, which the peer already has.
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
  timeout fires (once due: the conversation is dropped, then the event `port?M` happens and its handler runs).
  A delivery of a message with instants chooses each in its window after arrival, or chooses one outside it,
  and the message is rejected (`late`).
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
  The counts do not depend on the size of the constants: scaling every constant by the same factor gives the
  same states and transitions.
- A counterexample has concrete instants: the checker solves the trace's constraints for the earliest instants,
  in exact decimals of ms (at most 6 digits), and `viz run` replays it. Each step shows `now`, and `timers`, the
  armed timers and their deadlines; instants show as `"@5000ms"` from the start of the run.
- Cost: a timer re-armed periodically inside a long deadline costs about deadline / period zones.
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
  programs the same reachable discrete states.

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
   peer's protocol state moves. On a `provides` port, it becomes the client's last message.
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
      results is a separate successor. More than 12 calls in one run is a `runtime_error`, and so is an integer
      assigned or sent outside its range.
   4. Each `send port!Msg(args)` of the run, in order: if the component's protocol state of that port does not
      allow it, `send_outside_protocol`; otherwise that state moves. Then, if the queue from the component
      already holds `queue` messages that are not copies, `queue_full`. Otherwise the message joins the end of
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
  `index`, the message's position (1 for the second). A copy that arrives before its original is the message,
  and the original, still in flight, becomes the copy.
- **Loss on a `requires` port.** If the network loses an original whose copy is still in flight, the copy is the
  message now (it is the first of the two to arrive).

### Events

An event is `port?Msg` (rule 5.1) or `port!Msg` (rule 5.4), with the message's field values. At each event every
property monitor and every goal moves, in declaration order (see "Properties" for what each form checks). A
property that fails is a violation of kind `property` at that event, and the step stops there.

### Checks on a state

These apply to every reachable state, after its successors are computed.

- **Obligation.** If no action other than a fault or a client's new message (rule 1 on a `provides` port) is
  possible, and an `after A respond B` has seen an A without its B: `obligation`.
- **Deadlock.** If no action other than a fault is possible, and on some `provides` port the component's protocol
  state has outgoing transitions and all of them are sends (`!`): `deadlock`.
- **Goals.** After the whole graph is explored, each `goal` must have reached the end of its sequence in some
  reachable state. Otherwise: `unreachable_goal`.

### Search

- The search is breadth-first, so a violation found has a shortest trace. Successors are computed in a fixed order
  (ports in declaration order, rules in the order above), so the result is the same on every run.
- **State budget.** The search stops with an `inconclusive` result when it has found more states than its
  budget: `--max-states N` on the command line, `maxStates` in the library, 10,000,000 by default. That
  result is about resources, not about the component: it gives the budget (`max_states`), says how to raise
  it and names the variables whose values keep growing. The budget can run out in the middle of the
  successors of one state; the search then keeps no more states, but still checks that state, and a
  violation it shows is the result, the same one a larger budget gives. There is no time limit, and no result
  depends on the machine.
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
- **Other integers.** When a group is compared with `<`, `<=`, `>` or `>=`, or used with `+` or `-`, the
  environment sends every value of each field's range. This is exact, and it costs states in proportion
  to the range; when the state budget runs out, the `inconclusive` reason names those fields.

A counterexample shows the values of one real execution: each new opaque value gets a name not used
before in the trace (`#1`, `#2`, `#3`…), and integers show the values sent.

## Checker output

`viz check [--max-states N] [--timing] <service> <component>` prints one JSON object on stdout. The exit
code is 0 for `proved`, 1 for a violation, 2 for an error (a syntax or type error, an unreadable file, a
usage error), 3 for `inconclusive` (the state budget was exhausted) and 4 for an internal error (a bug in
the checker, never a verdict on the component). The output is the same, byte for
byte, on every run and every machine; `--timing` adds `ms`, the time the check took, after `transitions`
(proof), `states` (violation) or `max_states` (inconclusive).

- `{"result": "proved", "states", "transitions", "properties", "goals"}`, and `faults` when the service declares a
  fault budget above 0 (see "Faults")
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
  exhausted after `states` states.
- `{"result": "error", "errors": [{"phase", "message", "line", "column", "file"}]}`: syntax errors have
  `phase` `syntax`, type errors `type`; `file` is `service` or `component` when known.
- `{"result": "internal_error", "message"}`, exit code 4: the checker failed, with details on stderr. It is
  printed whenever the process can still write; when memory runs out, Node ends the process with its own
  code (134 on most systems) and nothing is printed.

## Running a component

`viz run [--trace FILE] [--seed S] [--steps N] <service> <component>` runs the component one action at a
time, by the rules of "Semantics", and prints the run as JSON in the format of a counterexample: `steps`,
each with `action`, `act`, `events`, `externals`, `variables`, `protocol` and `in_flight`. It never reads
the clock, so the same input gives the same output, byte for byte.

- `--trace FILE` replays the steps of FILE first: a result of `viz check` or `viz run`, or a list of steps.
  Each step gives `act` and, if its handler calls external predicates, `externals` with each `result` in
  call order. A step without `act` (the initial state) is skipped. Replaying a counterexample prints its
  steps again.
- Then, without `--seed`, the run stops: `{"result": "stopped", "reason": "end of trace", "steps",
  "enabled"}`, where `enabled` lists the actions possible next (a peer's send lists its `fields`).
- With `--seed S`, the run goes on with actions, values and external results chosen pseudo-randomly from
  S, for at most `--steps N` steps (default 100), and stops with `reason` `step limit` or `no action enabled`.
- A handler that calls an external predicate whose result the trace does not give stops the run with
  `reason` `external result needed` and `needs` (the step, its `act` and the `call`).
- A violation, at a step or in the checks on a state, ends the run: `{"result": "violation", "kind",
  "property", "steps"}` (and `message` for a `runtime_error`).
- A trace that cannot happen (an action that is not enabled, a value outside its type, more external
  results than calls) gives `{"result": "error", "message", "steps"}`, with the steps run before it.

`act` is one of these objects (rule numbers from "Actions"):

| `act` | rule |
|---|---|
| `{"type": "env_send", "port", "msg", "values"}` | 1, the peer sends; `values` in field order, opaque values written `"#1"`, `"#2"`, … |
| `{"type": "env_receive", "port"}` | 2, the peer receives; with `index` (0.1), message `index` instead of the first |
| `{"type": "deliver", "port"}` | 3, 4 and 5: the first message to the component is discarded, rejected or received; `index` as for rule 2 |
| `{"type": "lose", "port", "queue", "index"}` | 6; `queue` is `to_component` or `from_component` |
| `{"type": "dup", "port", "queue", "index"}` | 7 |
| `{"type": "resend", "port"}` | 8, the client resends its last message |
| `{"type": "advance", "ms"}` | time passes by `ms` (0.1, "Time"), in ms, with decimals |
| `{"type": "timer", "timer"}` | a timer fires, once due |
| `{"type": "timeout", "port", "msg"}` | a contract timeout fires, once due, and delivers `msg` |

With time, a `deliver` of a message with instants may have `times`, the offset of each instant after arrival in
ms (default: the start of its window), or `late: true`: an instant is outside its window and the runtime rejects
the message. `viz run` keeps a virtual clock that only `advance` moves; its ticks are as fine as the decimals of
the trace.

On a keyed port every `act` has `key`, the conversation's key, and a step may have `watch` (see "Keys,
conversations and instances").

Exit codes: 0 when the run stops, 1 for a violation, 2 for an error (as for `viz check`, and a trace that
cannot happen), 4 for an internal error.

## Generating code and running it

`viz gen [--out FILE] [--runtime MODULE] <service> <component>` writes the component as a TypeScript module.
It holds the type of each contract's messages (`PaymentMessage`, …), an `Externals` interface with one method
per external predicate, the service as data (ports, protocol tables, properties), and the component: its
variables with their initial values and one function per `on`. Each function does what the checker's
interpreter does for that handler: the same order of evaluation, the same bound checks, the same runtime
errors. The module imports only the runtime, `vizlang/runtime` (or MODULE), and is the same, byte for byte,
for the same sources.

The runtime (`vizlang/runtime`) runs a generated module for many entities:

```ts
import { Runtime } from "vizlang/runtime";
import { generated } from "./payment.js";       // written by viz gen

const rt = new Runtime(generated, {
  externals: { /* one function per external predicate, returning a boolean */ },
  output: (m) => { /* carry m to the peer of m.port; then */ rt.settle(m.entity, m.port, m.id); },
});
const d = rt.receive("order-17", "cli", "Authorize", [120]);   // d.outcome, d.events, d.sent
```

- **Routing.** One instance per entity identifier, created on its first message; one message at a time
  per instance. The entity is the runtime's routing key; there are no ids in the model.
- **The protocol gate.** A message the component's protocol does not allow in its state is rejected
  (rule 4): the handler does not run, and the sender gets an explicit error.
- **Copies.** On a `requires` port, a message whose id the instance has already received is a network
  copy, and is discarded (rule 3).
- **Monitors.** Every property is checked at every event. A step that breaks a property, sends outside the
  protocol, overflows a queue or hits a runtime error is refused as a whole: the instance keeps its state,
  nothing is sent, and the violation is returned (and passed to `onViolation`).
- **In flight.** A message the component sent stays in flight until the transport calls `settle` (the
  peer took it, or it was lost); the contract's `queue` bounds the messages in flight on a port.
- **Keys.** On a keyed port, `receive(entity, port, msg, values, { key })` names the conversation, and each
  outbound message has `key`. A `per` component's instance key is the entity with `#` in front
  (`instanceKey` changes it). The runtime keeps a conversation per key, counts them against `max` and
  refuses an opening beyond it (outcome `refused`), answers copies on a `dedup` port from its record
  (outcome `replayed`), and discards stale replies of a `key exchange`. `new` is `#` and a random UUID
  (`fresh` changes it). `for each` properties are not monitored by the runtime in 0.1; `viz check` checks
  them.
- **Time** (0.1). The runtime's one source of time is `clock` (whole ms; default `Date.now`), read once at the
  start of each step. It asks the host to fire each armed timer and contract timeout through `schedule`
  (`{entity, timer | port, msg, key?, generation, at}`); the host calls `fire(entity, timer, generation)` or
  `timeout(entity, port, msg, generation, key?)` once it is due, and one of an older generation (cancelled or
  re-armed since) is discarded. A firing later than its deadline plus the lag is an assumption breach, returned
  in `breach`, never a verdict. An instant in a message is a whole ms of the runtime's clock, checked against
  its window at arrival (outcome `rejected` outside it). `tick(entity)` lets time pass and returns the timed
  responses owed beyond their bound. `unschedule` tells the host that a scheduled entry is no longer armed, and
  `onBreach` reports every breach, also of a step the host fired. A message rejected for an instant outside its
  window has `reason: "late"` (else `"protocol"`, with `state`). The HTTP adapter fires timers with `setTimeout`
  (in steps, past the 24.8-day limit of `setTimeout`) unless `schedule` is given, keeps one handle per timer,
  reports a timer's error to `onError`, and puts `breach` in its responses.
- The checks on a state (`obligation`, `deadlock`) and the goals are about whole runs; the runtime does
  not check them. `viz check` does.

The HTTP adapter (`vizlang/runtime/http`, `serveHttp`) carries every message, in both directions, as one
`POST {base}/v0/{entity}/{port}/{Msg}` whose body has one key per field:
- Incoming, on a `provides` port, `Idempotency-Key`: a second request with the same key for the same entity
  and port is not delivered again; the first response is replayed, with `Idempotent-Replayed: true`. On a
  `requires` port, `Message-Id`: a message with an id already received is a copy, and is discarded.
- On a keyed port, `Conversation-Key`: the conversation's key (required). On a `requires` port with
  `key exchange`, it carries the exchange id the runtime sent.
- Responses: 200 (`received`, `discarded` or `replayed`, with the `events` and the ids `sent`), 409
  (`rejected`, with the protocol `state`), 429 (`refused`: an opening beyond the port's `max`), 500
  (`violation`: the step was refused), 400 (a message the port does not have, a missing or extra field, a
  value outside its type, a keyed port without `Conversation-Key`), 404 and 405.
- Outgoing: each message the component sends is POSTed to the peer of its port with `Message-Id` and
  `Idempotency-Key` set to its id, and `Conversation-Key` on a keyed port. A 2xx or 4xx answer settles it; a network error, a timeout or a 5xx is
  retried (3 tries by default), and then the message is lost: settled, and passed to `onLost`.

The conformance suite (`npm run test:conformance`) checks the generated code in the runtime against
`viz run`, in process and over HTTP, on traces that cover every protocol transition and every handler
branch of the examples (see `test/conformance/`).

## Known limitations (0.x preview)

The full list, with what each limit means in practice, is in [limitations.md](limitations.md). In short:

- There is no "at least N" (no minimum count of events).
- `respond` (an obligation) is checked only when all clients are quiet.
- Value-bound monitors multiply the number of states, roughly 2-4x.
- There is no state reduction for duplicated messages.
- There is no time or expiry.
- There is no arithmetic on amounts in properties.
