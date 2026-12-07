<h1 align="center">VIZ</h1>

VIZ is a low-code language for AI agents, built on finite-state systems. Agents write components in
VIZ, and `viz check` proves them correct or returns the exact steps that break them.

## The problem

Agents write code faster than anyone can review it. Tests only sample a few runs, and the bugs that
matter in components that talk to each other (a message in the wrong order, a lost reply, a retry
that charges twice) hide in the runs nobody sampled. Code that passes its tests can still be wrong,
and nothing tells the agent where.

## How VIZ solves it

VIZ makes correctness something a machine decides, not something a reviewer hopes for.

1. **Declare the service.** A service file states the contracts a component talks through (messages,
   queues and the protocol of each port), the properties it must keep, the goals it must be able to
   reach and the network faults it must survive.
2. **Write the component.** A component file fills the service: state variables and one handler per
   incoming message.
3. **Check it.** `viz check` explores every state the component can reach, against any environment
   that follows the contracts and sends any value. No value is sampled.
4. **Fix it.** The answer is a proof, a counterexample with the exact steps that lead to the
   violation, or `inconclusive` when the check runs out of resources. A proof is never false and a
   counterexample is never spurious. The agent reads the answer, fixes the component and checks again.

## Why VIZ?

- **Made for agents:** a small syntax, one way to write each thing, and output agents read as JSON.
- **Finite by design:** every state space is finite or reduces exactly to a finite one. Ranges and
  capacities are declared, keys are covered by a cutoff theorem, and time by clock zones.
- **Proofs, not tests:** `viz check` covers every reachable state. When a rule breaks, it returns a
  counterexample: the steps that lead there, ready for the agent to fix.
- **Contracts first:** messages, protocols, properties, goals and network faults are declared up front,
  and every component is checked against them.

## A first look

```viz
type Amount = int[1..500]

contract Payment {
  message Authorize(amount: Amount)
  message Authorized
  message Declined
  protocol {
    initial Idle
    Idle    ? Authorize  -> Pending
    Pending ! Authorized -> Idle
    Pending ! Declined   -> Idle
  }
}
```

## What VIZ will describe

VIZ 0.1 is being designed to cover:

- **Entities:** one instance per key, with its own state and conversations.
- **Collections:** maps and sets with a declared capacity, and aggregates over them.
- **Time:** timers, deadlines and calendar dates.
- **External checks:** parsing, cryptography and permissions, as pure predicates.
- **Faults and brokers:** loss, reordering, duplication and redelivery.
- **Running code:** `viz run`, a TypeScript generator and a thin runtime that enforces every declared
  bound.

## Roadmap

VIZ 0.1 is designed and under review. It lands in this order. Each step ships in the checker, `viz run`,
the generator and the runtime together, and only if every existing verdict stays the same.

1. **Foundations:** one step function shared by the checker and the interpreter, `viz run`, and a
   single trace format.
2. **Running code:** the TypeScript generator, the thin runtime, an HTTP adapter and a conformance
   suite, for the current language.
3. **Entities and keys:** one instance per key, keyed conversations and per-key properties.
4. **Faults:** loss on any port, reordering and deduplication, with fault budgets in the verdict.
5. **Time:** timers, deadlines and comparisons between two instants.
6. **Data:** collections and aggregates, arithmetic, calendar dates and ordered data.
7. **Timelines:** integer offsets on an external counter, released only if their proof closes.
8. **External checks and brokers:** pure predicates, outcome events, redelivery and dead letters.
9. **Release:** the language reference, the guide, the known limits, the examples and the changelog.

## Status

VIZ is in early design, and there is nothing to install yet. This repository holds only consolidated
material: the language reference, the checker and the examples land here as each one is settled.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately, as described in
[SECURITY.md](SECURITY.md).

## License

VIZ is licensed under the [Apache License 2.0](LICENSE).
