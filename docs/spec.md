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

A component variable, an enum value and a field of a map entry may not be named `__proto__`: in the checker each is a key of a
plain object, where that name sets the object's prototype instead of a value.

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
- Each port has at most one budget of each kind. Writing a 0.x fault twice keeps the last one, as in 0.x.
- A proof holds for the budgets declared, and says so: `proved` gains the key `faults`, one entry per budget,
  such as `{"fault": "loss", "budget": "any", "ports": ["be"], "text": "any number of losses on be"}`.
- **What reordering changes.** A message that the protocol gate accepts out of order makes a sequence that a peer that had
  taken every answer could have sent in order. So, in a service without a `broker`, what the component does with reordering it also
  does without: the same events, sends, errors and values, and a program that is proved in order can fail with reordering in three ways only.
  `queue_full`: the peer has not taken the answers that wait for it. `obligation` (`after … respond …` without `within`) and
  `deadlock`: a message rejected because it came too early never comes again, as if it were lost, and a peer ignores an answer that it
  takes too early. A failure in order is one with reordering too. The proof is in
  [design/reorder-takes.md](design/reorder-takes.md) (Lemma R4).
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

- **`redeliver on p`**: while the component has not sent `Ack` for the last message delivered in a conversation, the
  broker may put a copy of it in the queue to the component (the action `redeliver`), with no budget.
  - It does so when nothing waits in that queue and it has taken the component's replies in that conversation: a
    broker redelivers what it has not seen acknowledged, and sends a message again once, as a redelivery or as a new
    send. So the search stays finite.
  - A redelivery is a send of the broker: its side of the protocol moves as for one (after a `Nack`, the message may
    be sent again, and the redelivery is that send).
  - A copy delivered while the component's protocol state does not take it is rejected (rule 4).
  - A copy still on its way when the component sends `Ack` reaches a closed conversation, opens it again, and is
    processed a second time. That is at-least-once delivery; `dedup` on the port answers such a copy from its record.
- **`dead_letter N on p`**: at the N-th `Nack` of a message (N at least 1), the broker gives up on it.
  - The event `p~DeadLetter(fields)` happens, with the fields of the message. Properties see it; handlers do not.
  - The conversation ends on the component's side, and its redeliveries with it. The broker takes the `Nack` as
    any message.
- **Where not to rely on `proved`.** On a port with `redeliver` or `dead_letter`, `viz check` can say `proved` of a program with a
  violation when the port's contract does not have all three of these properties:
  1. the client sends only in the initial state;
  2. the component never sends in the initial state;
  3. each `Ack` leads to the initial state, or to a state that nothing leaves, neither a transition nor a timeout.

  The search does not follow everything that a client may still send once the broker is done with its message, so it can miss a run. Programs with a wrong `proved` are
  known where the first is not kept. Where only the third is not kept, `proved` counts on a client that waits, after the `Ack`, for the rest of the
  conversation; a broker that is done with the message does not wait, and what comes when it sends its next message of the key is not looked at. For the second alone no such
  program is known, and it is not proved that there is none. A violation that is reported is a run of the model, as on any port. *What to do:* use a contract such as `Deliver` of `std/broker.viz`, which has
  all three: send the `Ack` when the work is done, as the last message of the conversation, and give a message that the client sends later a conversation of its
  own, on another port or under another key. With such a contract too, `proved` is about the broker described here, which gives a message up at a `Nack` only, and not
  because no answer comes. `viz check` of 0.1 gives no warning of this; 0.2 is to answer `inconclusive` instead of `proved`
  where one of the three is not kept, and to refuse `dead_letter` without `redeliver`.
- Both apply to a `provides` port whose contract declares `key`, and need the messages `Ack` (and, for
  `dead_letter`, `Nack`) sent by the component. A program with them is checked by the 0.1 search.

| Real broker | Declaration |
|---|---|
| queue with at-least-once delivery and no order (SQS standard) | `order none` in the contract, `redeliver`, `dup N` |
| FIFO queue with deduplication (SQS FIFO) | `order fifo` per message group (the key), `redeliver` |
| partitioned log (Kafka) | `order fifo` per partition key, `redeliver` (reprocessing from the last committed offset) |

That the real broker behaves like its row is an assumption, which no proof covers.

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
  field of the last `Login`. Names bind fields by position; `_` skips a field. Only in `precedes each`,
  `respond`, and the amounts of `always`. In an event that is both A and B, B is checked before A re-arms.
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
  nowhere in the state before the step (variables, monitors, keys, messages in flight, records), and that no `new` of
  the same step made before it. So it differs from every value that the handler holds: the fields and the key of the
  message it handles are in that state, and so is the key of a conversation that its timeout closes
  (docs/design/0.1-language.md, Lemma 3). The runtime uses `#` and a random UUID.
- **`dedup`** on a `provides` port: the runtime records, for each message its handler handles on that port, the
  replies the handler sent on that port and conversation. A copy of a handled message does not run the handler: the
  recorded replies are sent again (outcome `replayed`).
  - **Which message is a copy.** In the checker and `viz run`, a copy is the network's or the client's (rules 7 and
    8), and its record lasts while a copy of its message can still arrive, also after its conversation closed. In
    the runtime, a message is a copy when it carries the message id of one received earlier on the same port of the
    same instance (the `id` option of `receive`; the `Message-Id` header in the HTTP adapter). It is replayed when a
    record exists for the same port, conversation and id; otherwise it is delivered like any message (rule 3), and
    runs the handler if its protocol state allows it.
  - **The runtime's records.** One per message the handler handled (replayed, rejected and discarded messages add
    none), kept in memory. Since 0.1.4 these are, of each conversation that lives (component state not final, or a message in flight), the newest
    `queue` + `dup` - 1 + `reorder` ones on a port with a `dup` budget, behind which no copy within the budgets comes, and the last one on any other
    port and under `order none`; and the last 64 others of each port. A copy whose record is not among these (in a conversation that has closed, or under
    `order none`, after 64 or more newer others), a copy in another
    conversation than its original, and a copy that arrives after the runtime restarted find no record. In 0.1.0 to 0.1.3 the last 64 records of each port were all.
    A copy whose instants arrive late is still replayed from its record. A timeline value, though, is checked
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
  entries, 3,840 for five and 645,120 for seven.
  `--max-states` counts states, and not these runs. One step lists at most 1,000,000 runs, or `--max-states` when that is given and larger; past it the result is
  `inconclusive`, and the reason names the action. To have fewer: a smaller `max`; or, for an aggregate, the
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
  message: storing or sending it is the usual runtime error of a value outside its range.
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
  midnight. O is a fixed offset from UTC, `+HH:MM` or `-HH:MM`, and is required: the units are counted in that
  offset's wall time. Named zones with daylight saving are not in 0.1. `date` and `zone` are words only here.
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
    JavaScript `Date` holds, less 31 days at the start). A calendar function of a date outside them is a runtime
    error, whatever reads the result, in the checker, `viz run`, the runtime and the generated code. The test of none comes
    before it, and after it the one of the result of `add_months`, which is in the years 0001 to 9999 or a runtime error.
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
  range). Every step shows `today`, now(D) of each clock, `{"Day": "@2027-01-01"}`.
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
  recorded, so its retry inside the ranges is not a copy. `Runtime.tick` outside the ranges keeps the state and
  reports `outside_date_range` as a breach.
- **The cost** grows with the number of units: the start adds one choice per unit (with several clocks, per
  stretch between boundaries), and a program whose only date is `now(D)` has a fixed number of states per unit. A date place in a message or a variable multiplies that by its
  own units.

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
  exactly (`"18446744073709551617"`); the order is the numbers', compared exactly (a JSON number is read as the
  number it writes, so `0.1` is below `"0.10000000000000001"`). `viz run` and the runtime read either; the runtime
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
  variable, parameter or field. `now(H) >= expiry - delta` and `a >= b + d` are both allowed. A stored value is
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
  component goes on when `End` arrives (a deadline is no way out, since a program with a timeline has no `time`). A copy that a
  `dedup` record would answer is rejected too.
  The runtime keeps the id of a message that it rejected so where it keeps ids, as for an instant and a date. So on a `requires` port
  what comes again with the same id is a copy, and is `discarded` (over HTTP: 409 for the message, 200 with outcome `discarded` for what
  comes again), also when its value is in the window then. A sender that wants the message taken sends it with a new id. Such a sender is
  outside VIZ: in 0.1 a component cannot send a timeline value.
  A client may also go on after its message was rejected while an answer is on its way to it, so the component may send one
  message more: `queue_full`, if the queue has no place for it. Give the port a larger `queue`, or, if the client can go on so
  without end, let the contract make it wait for the answer.
- **In `viz check`.** Each timeline has its own zone over whole numbers, with every bound non-strict, as proved exact
  in docs/design/f6b-proof.md. A move forward is by any whole amount and a move back by 1 to R, within the budget of
  N. A counterexample gives each move its amount and each window field its offset, solved from the comparisons along
  its steps, and `viz run` replays it. Uniform scaling of the constants does not keep verdicts, unlike `time`: a gap
  between two thresholds may hold no whole number at one scale and one at another. A timeline and `time` or a date
  clock in one program are not checked in 0.1. A window bound or offset beyond 2^47, or more than 256 constants in
  the comparisons of two values of one timeline, make the result inconclusive.
- **In the generated code and the runtime.** Values are whole numbers of the counter, which the runtime reads once
  per step (see "Timelines" under the runtime below); a move back beyond the budget is an assumption breach.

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
  `index`, the message's position (1 for the second). On a `requires` port and, for the messages to the component,
  on a `dedup` port, a copy can be told apart: one that arrives before its original is the message, and the
  original, still in flight, becomes the copy. Elsewhere nothing tells the two apart: the copy is one more message,
  and the original keeps its place among the `queue` messages until it arrives.
- **Loss on a `requires` port.** If the network loses an original whose copy is still in flight, the copy is the
  message now (it is the first of the two to arrive).

### Events

An event is `port?Msg` (rule 5.1) or `port!Msg` (rule 5.4), with the message's field values, or (0.1, F7) the
outcome `p(args) is v` of a call to an external predicate, in the order of the handler. At each event every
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
  placeholders. The handlers run over bit-vectors: `+` and `-` are circuits, and each comparison and range check is
  tried both ways, each under its condition. The verdict is the default engine's. The differential test compares
  both on random programs (`test/differential/run-e4.ts`).
- **Counterexamples.** A failure is found at the first breadth-first level where it is possible. Its witness picks
  values in the failing set and a predecessor at each level before. `viz run` replays it, so the counterexample has
  the usual format, with concrete values, such as `Set(n=500000001)`. At one level, E4 reports a check on a state
  before a step's failure.
- **Output.** The result has `"engine": "bdd"`; `states` counts skeletons (states without their integers).
- **Subset.** The forms of 0.x without opaque values: integers, enums and bools, `+` and `-`, plain ports, faults,
  externals that are not `pure`, and properties that bind no integer field. Any other program is refused with an
  error that says why, and is checked without `--engine`.
- **Cost.** Sets that relate many integers can grow large. The search stops as `inconclusive`, with `"engine":
  "bdd"`, beyond 4,000,000 BDD nodes (checked as each node is made), beyond 64 integer places in a state, or beyond
  `--max-states` skeletons (the same default as the other engines).

## Checker output

`viz check [--max-states N] [--timing] [--engine bdd] <service> <component>` prints one JSON object on stdout. The exit
code is 0 for `proved`, 1 for a violation, 2 for an error (a syntax or type error, an unreadable file, a
usage error), 3 for `inconclusive` (the state budget was exhausted) and 4 for an internal error (a bug in
the checker, never a verdict on the component). The output is the same, byte for
byte, on every run and every machine; `--timing` adds `ms`, the time the check took, after `transitions`
(proof), `states` (violation) or `max_states` (inconclusive).

- `{"result": "proved", "states", "transitions", "properties", "goals"}`, and `faults` when the service declares a
  fault budget above 0 (see "Faults")
- Every result of a `durable` service that lacks part of its profile has `warnings`, a list of texts (see "Durable
  services")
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
| `{"type": "redeliver", "port", "key"}` | the broker delivers again the message not acknowledged (F9, `redeliver`) |
| `{"type": "advance", "ms"}` | time passes by `ms` (0.1, "Time"), in ms, with decimals |
| `{"type": "timer", "timer"}` | a timer fires, once due |
| `{"type": "timeout", "port", "msg"}` | a contract timeout fires, once due, and delivers `msg` |

With time, a `deliver` of a message with instants may have `times`, the offset of each instant after arrival in
ms (default: the start of its window), or `late: true` (also for a timeline value, see "Timelines"): an instant is outside its window and the runtime rejects
the message (a copy that a `dedup` record answers is replayed instead). `viz run` keeps a virtual clock that only `advance` moves; its ticks are as fine as the decimals of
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
  (`fresh` changes it). A value of `fresh` must be new: given once, by all the instances, also after a restart,
  and **none that a peer sent before**, nor an instance's key. So let it be random: a count (`#id-1`, `#id-2`, …)
  never repeats, but a peer may send `#id-1` first, and `new` then equals a value that the handler holds, which
  the proof excludes. `for each` properties are not monitored by the runtime in 0.1; `viz check` checks
  them.
- **Time** (0.1). The runtime's one source of time is `clock` (whole ms; default `Date.now`), read once at the
  start of each step. It asks the host to fire each armed timer and contract timeout through `schedule`
  (`{entity, timer | port, msg, key?, generation, at}`); the host calls `fire(entity, timer, generation)` or
  `timeout(entity, port, msg, generation, key?)` once it is due, and one of an older generation (cancelled or
  re-armed since) is discarded. A firing later than its deadline plus the lag is an assumption breach, returned
  in `breach`, never a verdict. An instant in a message is a whole ms of the runtime's clock, checked against
  its window at arrival (outcome `rejected` outside it). `tick(entity)` lets time pass and returns the timed
  responses owed beyond their bound, and its breaches in its own `breach` (it does not call `onBreach`).
  `unschedule` tells the host that a scheduled entry is no longer armed, and `onBreach` reports every breach of a
  step, also of one the host fired. A message rejected for an instant outside its
  window has `reason: "late"` (else `"protocol"`, with `state`). The HTTP adapter fires timers with `setTimeout`
  (in steps, past the 24.8-day limit of `setTimeout`) unless `schedule` is given, keeps one handle per timer,
  reports a timer's error to `onError`, and puts `breach` in its responses. A timer or timeout that the adapter
  fires itself has no response: a host of the HTTP adapter receives its breaches through `onBreach` only.
- **Timelines** (0.1, F6b). The runtime reads each timeline's counter from `counters` (by the type's name, a
  function returning a whole number below 2^53) once at the start of each step: that reading is now(H) for the
  whole step, and an instance starts at its first reading. A move back by more than R, more than N times, or at all
  on a timeline without `back`, is an assumption breach, returned in `breach` (the step still runs on the new
  reading). A timeline value in a message is the counter's absolute whole number, checked against its window
  H[A..B] from the step's reading (outcome `rejected`, `reason: "window"`, outside it). The generated code compares
  timeline values as whole numbers, exactly.
- **Pure externals** (0.1, F7). An instance keeps the result of each call to a pure external, as the memo of the
  semantics, and answers a later call with the same arguments from it, without calling the adapter. An entry leaves
  when an opaque or ordered argument of it, other than none, is no longer in the instance's state (a message on its
  way to the runtime is not), so a pure adapter may be called again with arguments it saw: it must answer alike. With `checkPure: true`
  the runtime calls a pure external twice with the same arguments and refuses the step as a `runtime_error` when
  the results differ; the conformance suite runs with it. It compares only those two calls, one right after the
  other: an adapter whose answer changes between steps (true twice, then false twice) passes it, so it is a test of
  the promise, not a proof of it.
- The checks on a state (`obligation`, `deadlock`) and the goals are about whole runs; the runtime does
  not check them. `viz check` does.

The HTTP adapter (`vizlang/runtime/http`, `serveHttp`) carries every message, in both directions, as one
`POST {base}/v0/{entity}/{port}/{Msg}` whose body has one key per field:
- Incoming, on a `provides` port, `Idempotency-Key`: a second request with the same key for the same entity
  and port is not delivered again; the first response is replayed, with `Idempotent-Replayed: true`, unless it was a 500: that is not kept, and the request is delivered. On a
  `requires` port, `Message-Id`: a message with an id already received is a copy, and is discarded.
- On a keyed port, `Conversation-Key`: the conversation's key (required). On a `requires` port with
  `key exchange`, it carries the exchange id the runtime sent.
- Responses: 200 (`received`, `discarded` or `replayed`, with the `events` and the ids `sent`), 409
  (`rejected`, with the protocol `state`), 429 (`refused`: an opening beyond the port's `max`), 500
  (`violation`: the step was refused; or `error`: the step threw), 400 (a message the port does not have, a missing or extra field, a
  value outside its type, a keyed port without `Conversation-Key`), 413 (a body over the option `maxBody`, any safe integer of at
  least 1 byte, by default 1 MiB, `MAX_BODY`: it is not kept in memory or delivered, and the connection is closed
  after the answer, so a client that is still sending may see it closed before it has read the 413), 404 and 405.
- An error that a function of the host throws (an external, `clock`, a counter, `instanceKey`, `fresh`, `onViolation`, `onBreach`, `schedule`) is a 500, whatever
  its class, and its text is not in the answer, which says `the step failed`: it may name a host, a file or a password. It is a `violation` with that `message` where
  `fresh` threw (but `null`, `undefined`, or an error whose `message` cannot be read, gives an `error`), or an external threw a `RuntimeError`;
  so is an external that has no implementation, that returns what is no boolean, or that gives two
  answers under `checkPure`. The host is told the text once: by `onViolation` for a violation, if it is given, else in one line on standard error.
- A peer that sends with `serveHttp` tries again after a 500. Where `onBreach` or `schedule` threw, the step was already kept, so that try is
  a second message to the component on a `provides` port without `dedup`; with `dedup`, or on a `requires` port, it is a copy. These two should not throw. On a
  `requires` port a `Message-Id` is kept only with its step: where the step threw or was refused, the next try is taken. On a `provides` port no answer of 500 is
  kept for an `Idempotency-Key`, so the next try is taken too. A step that is refused at each try is refused, and told to `onViolation`, each time.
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
