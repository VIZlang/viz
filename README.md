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
4. **Fix it.** The answer is a proof, or a counterexample with the exact steps that lead to the
   violation. The agent reads it, fixes the component and checks again.

## Why VIZ?

- **Made for agents:** a small syntax, one way to write each thing, and output agents read as JSON.
- **Finite by design:** every type is bounded and every protocol is an automaton, so the checker can
  explore the whole state space.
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

## Status

VIZ is in early design, and there is nothing to install yet. This repository holds only consolidated
material: the language reference, the checker and the examples land here as each one is settled.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately, as described in
[SECURITY.md](SECURITY.md).

## License

VIZ is licensed under the [Apache License 2.0](LICENSE).
