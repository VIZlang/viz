<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="visual-identity/lockups/svg/viz-lockup-horizontal-transparent-paper.svg">
    <img src="visual-identity/lockups/svg/viz-lockup-horizontal-transparent-ink.svg" alt="VIZ" width="300">
  </picture>
</h1>

<p align="center">
  <img src="https://img.shields.io/badge/status-in%20design-0B1426?style=flat-square" alt="Status: in design">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0B1426?style=flat-square" alt="License: Apache-2.0"></a>
</p>

**VIZ is a low-code language for AI agents, built on finite-state systems. Agents write components in VIZ, and
`viz check` proves them correct or returns the exact steps that break them.**

## Three answers

<table>
  <tr>
    <td width="72"><picture><source media="(prefers-color-scheme: dark)" srcset="visual-identity/icon/svg/viz-icon-proved-transparent-paper.svg"><img src="visual-identity/icon/svg/viz-icon-proved-transparent-ink.svg" alt="The owl Viz with both eyes open" width="64"></picture></td>
    <td><b>proved.</b> Every reachable state was checked, against any environment that follows the contracts and
    sends any value. A proof is never false.</td>
  </tr>
  <tr>
    <td width="72"><picture><source media="(prefers-color-scheme: dark)" srcset="visual-identity/icon/svg/viz-icon-violation-transparent-paper.svg"><img src="visual-identity/icon/svg/viz-icon-violation-transparent-ink.svg" alt="The owl Viz with one eye closed" width="64"></picture></td>
    <td><b>violation.</b> A counterexample: the exact steps that lead to the broken rule. A counterexample is never
    spurious, and the agent reads it, fixes the component and checks again.</td>
  </tr>
  <tr>
    <td width="72"><picture><source media="(prefers-color-scheme: dark)" srcset="visual-identity/icon/svg/viz-icon-inconclusive-transparent-paper.svg"><img src="visual-identity/icon/svg/viz-icon-inconclusive-transparent-ink.svg" alt="The owl Viz with one eye half closed" width="64"></picture></td>
    <td><b>inconclusive.</b> The check ran out of resources before it finished. It is not a verdict on the
    component.</td>
  </tr>
</table>

## What is VIZ?

| Question | Answer |
|---|---|
| What is it for? | Components that talk to each other through messages, where the bugs hide in order, loss and retries |
| Who writes it? | AI agents first: a small syntax, one way to write each thing, and output agents read as JSON |
| What does it check? | Every state the component can reach. No value is sampled |
| Can I use it today? | From source: the checker, `viz run`, the generator and the runtime work. Nothing is published on npm yet |
| License | Apache-2.0 |

## The problem

Agents write code faster than anyone can review it. Tests only sample a few runs, and the bugs that matter in
components that talk to each other (a message in the wrong order, a lost reply, a retry that charges twice) hide in
the runs nobody sampled. Code that passes its tests can still be wrong, and nothing tells the agent where.

## How VIZ solves it

VIZ makes correctness something a machine decides, not something a reviewer hopes for.

1. **Declare the service.** A service file states the contracts a component talks through (messages, queues and the
   protocol of each port), the properties it must keep, the goals it must be able to reach and the network faults it
   must survive.
2. **Write the component.** A component file fills the service: state variables and one handler per incoming message.
3. **Check it.** `viz check` explores every state the component can reach, against any environment that follows the
   contracts and sends any value.
4. **Fix it.** The answer is one of the three above. The agent reads it, fixes the component and checks again.

## Why VIZ?

- **Made for agents:** a small syntax, one way to write each thing, and output agents read as JSON.
- **Finite by design:** every state space is finite or reduces exactly to a finite one. Ranges and capacities are
  declared, keys are covered by a cutoff theorem, and time by clock zones.
- **Proofs, not tests:** `viz check` covers every reachable state. When a rule breaks, it returns a counterexample:
  the steps that lead there, ready for the agent to fix.
- **Contracts first:** messages, protocols, properties, goals and network faults are declared up front, and every
  component is checked against them.

## A first look

A payment service: the component answers a client's `Authorize` after asking an acquirer.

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

contract Acquirer {
  message Request(amount: Amount)
  message Approved
  message Rejected
  protocol {
    initial Ready
    Ready ? Request  -> Busy
    Busy  ! Approved -> Ready
    Busy  ! Rejected -> Ready
  }
}

service Payments {
  provides cli: Payment
  requires acq: Acquirer
  property approved_first: acq?Approved precedes each cli!Authorized
  property same_amount:    cli?Authorize(a) precedes each acq!Request(a)
  goal authorize: reach cli!Authorized
  goal decline:   reach cli!Declined
  faults { loss 1, dup 1 }
}

component PaymentImpl for Payments {
  on cli?Authorize(amount) { send acq!Request(amount) }
  on acq?Approved          { send cli!Authorized }
  on acq?Rejected          { send cli!Declined }
}
```

Proved in 537 states:

```jsonc
{
  "result": "proved",
  "states": 537,
  "transitions": 1276,
  "properties": [
    "approved_first: acq?Approved precedes each cli!Authorized",
    "same_amount: cli?Authorize(a) precedes each acq!Request(a)"
  ],
  "goals": ["authorize", "decline"],
  "faults": [ /* abridged: the loss and duplication budgets the proof covers */ ]
}
```

Let small amounts skip the acquirer, `if amount <= 2 { send cli!Authorized }`, and the answer is a counterexample
in three steps: the initial state, the client sends `Authorize(amount=1)`, and the component answers `Authorized`
without asking the acquirer.

```jsonc
{
  "result": "violation",
  "kind": "property",
  "property": "approved_first",
  "detail": "property 'approved_first' (acq?Approved precedes each cli!Authorized) was violated: there was no acq?Approved since the previous Authorized",
  "steps": [ /* abridged: 3 steps */ ],
  "states": 501
}
```

## What VIZ will describe

VIZ 0.1 is being designed to cover:

- **Entities:** one instance per key, with its own state and conversations.
- **Collections:** maps and sets with a declared capacity, and aggregates over them.
- **Time:** timers, deadlines and calendar dates.
- **External checks:** parsing, cryptography and permissions, as pure predicates.
- **Faults and brokers:** loss, reordering, duplication and redelivery.
- **Running code:** `viz run`, a TypeScript generator and a thin runtime that enforces every declared bound.

## Roadmap

VIZ 0.1 is designed and under review. It lands in this order. Each step ships in the checker, `viz run`, the
generator and the runtime together, and only if every existing verdict stays the same.

1. **Foundations** (done): one step function shared by the checker and the interpreter, `viz run`, and a single trace
   format.
2. **Running code** (done): the TypeScript generator, the thin runtime, an HTTP adapter and a conformance suite, for
   the current language.
3. **Entities and keys** (done): one instance per key, keyed conversations and per-key properties.
4. **Faults** (done): loss on any port, reordering and deduplication, with fault budgets in the verdict.
5. **Time** (done): timers, deadlines and comparisons between two instants.
6. **Data:** collections and aggregates, arithmetic, calendar dates and ordered data.
7. **Timelines:** integer offsets on an external counter, released only if their proof closes.
8. **External checks and brokers:** pure predicates, outcome events, redelivery and dead letters.
9. **Release:** the language reference, the guide, the known limits, the examples and the changelog.

## Status

**Preview, 0.x.** The language and the JSON output may still change between 0.x releases. Steps 1 to 5 of the
roadmap are built; nothing is published on npm yet. Known limits are in [docs/limitations.md](docs/limitations.md).

## Build from source

It needs Node.js 20 or later; the checker has no runtime dependencies.

```
npm install                 # at the repository root (npm workspaces)
npm run build               # compiles packages/vizlang/src to packages/vizlang/dist
node packages/vizlang/dist/cli.js check examples/payment/service.viz examples/payment/component.viz
npm run check               # every test: unit, differential, examples, replay, conformance
```

## Documentation

- [Getting started](docs/guide/getting-started.md)
- [Language reference](docs/spec.md)
- [Known limitations](docs/limitations.md)
- [Design of 0.1](docs/design/0.1-language.md), with the exactness argument for comparing instants
  ([docs/design/at14-proof.md](docs/design/at14-proof.md))
- [VS Code extension](editors/vscode/README.md) (highlighting and checking of `.viz` files)
- [Guide for coding agents](AGENTS.md)

## Contributing and security

- [Contributing](CONTRIBUTING.md): how to propose a change.
- [Security](SECURITY.md): report vulnerabilities privately, never in a public issue.
- [Code of conduct](CODE_OF_CONDUCT.md).
- [Brand](visual-identity/README.md): the owl Viz, its colors and the rules for the logo.

## License

VIZ is licensed under the [Apache License 2.0](LICENSE).

<p align="center"><sub><b>the check that sees</b></sub></p>
