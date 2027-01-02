# Getting started

This guide checks the two examples in [examples/](../../examples): a payment authorization and a room
booking. It assumes the `viz` command is installed (see the [README](../../README.md)); from a clone of this
repository, `node packages/vizlang/dist/cli.js` works the same after `npm run build`.

## 1. A service and a component

A check always takes two files. The **service** states what must hold; the **component** is the code
being checked.

[examples/payment/service.viz](../../examples/payment/service.viz) declares two contracts. `Payment` is
the one the component provides to its clients: a client sends `Authorize(amount)` and gets `Authorized`
or `Declined`. `Acquirer` is the one the component requires from an acquirer: the component sends
`Request(amount)` and gets `Approved` or `Rejected`. Each protocol is written from the provider's side:
`?` is a message the provider receives, `!` one it sends.

```
service Payments {
  provides cli: Payment
  requires acq: Acquirer
  property approved_first: acq?Approved precedes each cli!Authorized
  property same_amount:    cli?Authorize(a) precedes each acq!Request(a)
  goal authorize: reach cli!Authorized
  goal decline:   reach cli!Declined
  faults { loss 1, dup 1 }
}
```

In properties, events are seen from the component: `cli!Authorized` is the component sending
`Authorized` on port `cli`, `acq?Approved` is the component receiving `Approved` on port `acq`. The two
properties say that every `Authorized` needs a new `Approved` before it, and that every `Request` carries
the amount of the last `Authorize`. The goals say that both answers must be reachable, so a component
that does nothing does not pass. `faults` lets the network lose one message and duplicate one.

[examples/payment/component.viz](../../examples/payment/component.viz) has one handler per message the
component can receive:

```
component PaymentImpl for Payments {
  on cli?Authorize(amount) { send acq!Request(amount) }
  on acq?Approved          { send cli!Authorized }
  on acq?Rejected          { send cli!Declined }
}
```

## 2. A proof

```
$ viz check examples/payment/service.viz examples/payment/component.viz
{
  "result": "proved",
  "states": 537,
  "transitions": 1276,
  "properties": [
    "approved_first: acq?Approved precedes each cli!Authorized",
    "same_amount: cli?Authorize(a) precedes each acq!Request(a)"
  ],
  "goals": [
    "authorize",
    "decline"
  ],
  "faults": [
    {
      "fault": "loss",
      "budget": 1,
      "ports": [
        "cli"
      ],
      "text": "at most 1 loss on cli"
    },
    {
      "fault": "dup",
      "budget": 1,
      "ports": [
        "cli",
        "acq"
      ],
      "text": "at most 1 copy on every port"
    }
  ],
  "version": "0.2.0"
}
```

The checker explored 537 states: every order in which the client, the acquirer and the network can act,
with every amount. `Amount` has 500 values, but this component only forwards an amount and compares
amounts for equality, so what matters is which amounts in a state are equal, not their values: the checker
counts states that differ only in that way once (see [Values](../spec.md#values)). Nothing is sampled.

## 3. A counterexample

[examples/payment/component-small-amounts.viz](../../examples/payment/component-small-amounts.viz)
authorizes small amounts without asking the acquirer:

```
on cli?Authorize(amount) {
  if amount <= 2 { send cli!Authorized } else { send acq!Request(amount) }
}
```

```
$ viz check examples/payment/service.viz examples/payment/component-small-amounts.viz
{
  "result": "violation",
  "kind": "property",
  "detail": "property 'approved_first' (acq?Approved precedes each cli!Authorized) was violated: there was no acq?Approved since the previous Authorized",
  "property": "approved_first",
  "steps": [
    {
      "step": 0,
      "action": "initial state",
      "variables": {},
      "protocol": {
        "cli": "Idle",
        "acq": "Ready"
      }
    },
    {
      "step": 1,
      "action": "client of 'cli' sends Authorize(amount=1)",
      "act": {
        "type": "env_send",
        "port": "cli",
        "msg": "Authorize",
        "values": [
          1
        ]
      },
      "variables": {},
      "protocol": {
        "cli": "Idle",
        "acq": "Ready"
      },
      "in_flight": {
        "to the component on 'cli'": [
          "Authorize(amount=1)"
        ]
      }
    },
    {
      "step": 2,
      "action": "delivers cli?Authorize(amount=1) to the component",
      "act": {
        "type": "deliver",
        "port": "cli"
      },
      "variables": {},
      "protocol": {
        "cli": "Idle",
        "acq": "Ready"
      },
      "events": [
        "cli?Authorize",
        "cli!Authorized"
      ],
      "in_flight": {
        "from the component on 'cli'": [
          "Authorized"
        ]
      }
    }
  ],
  "states": 501,
  "version": "0.2.0"
}
```

Each step shows the action taken (`act` is the same for `viz run`, which replays it), the events the component saw and sent, the component's variables, the
protocol state of each port on the component's side, and the messages in flight. Here the client sends
`Authorize(amount=1)` and the component answers `Authorized` in the same step, with no `Approved` before
it. The exit code is 1. This component compares the amount with `<=`, so the environment sends every
amount from 1 to 500 (501 states were found before the violation); the counterexample uses the first one.

## 4. External predicates and the fix

[examples/room-booking](../../examples/room-booking) books a room in a shared calendar. Its service
declares an external predicate, `large_room(p)`, which the component may call; the checker explores both
of its results. The component in [component.viz](../../examples/room-booking/component.viz) answers
`Full` on its own when the room seems too small:

```
on cli?Request(p) {
  if large_room(p) or p <= 4 {
    pending = true
    send cal!Hold(p)
  } else {
    send cli!Full
  }
}
```

The service requires `cal?NoRoom precedes cli!Full`, and the checker finds the counterexample in three
steps: the client asks for 5 people, `large_room(5)` returns `false`, and the component answers `Full`
without asking the calendar. The step records the external call:

```
"events": ["cli?Request", "cli!Full"],
"externals": [{ "call": "large_room(5)", "result": false }]
```

There are two ways out: change the component, or change the property, which only the principal who owns
the service may do. [component-fixed.viz](../../examples/room-booking/component-fixed.viz) always asks the
calendar and proves.

## Common errors

- Forgetting the handler of a message that the protocol lets arrive: violation `missing_handler`.
- Answering twice, or answering in the wrong state: `send_outside_protocol`.
- Ignoring the resend: with `dup`, the same client message can arrive again if the protocol allows it.
  The copy of a message from a provider (a `requires` port) is discarded by the runtime.
- Waiting without answering on a `provides` port: `deadlock`.
- A component that never does anything: `unreachable_goal`.

## Next

- [A tour of 0.1](tour-0.1.md): keys and instances, time, arithmetic, external predicates in properties, brokers,
  timelines and wide integer ranges, each with an example.
- [Logs](logs.md): several components that read and write messages that stay, each at its own speed.
- [The language reference](../spec.md): every form, the semantics the checker explores, and the output.
- [Known limitations](../limitations.md) of this preview.
