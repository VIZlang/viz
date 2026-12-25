<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="visual-identity/lockups/svg/viz-lockup-horizontal-transparent-paper.svg">
    <img src="visual-identity/lockups/svg/viz-lockup-horizontal-transparent-ink.svg" alt="VIZ" width="300">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/VIZlang/viz/actions/workflows/ci.yml"><img src="https://github.com/VIZlang/viz/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/status-0.1%20preview-0B1426?style=flat-square" alt="Status: 0.1 preview">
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
| Can I use it today? | As a preview, 0.1.0: `npm install -g vizlang`, or the Docker image `vizlang/viz` (see [Install](#install)) |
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

These files are in [examples/payment](examples/payment), with a wrong component that the checker rejects, and
[docs/guide/getting-started.md](docs/guide/getting-started.md) walks through both. [examples/](examples) has one
example per feature of 0.1 and one of 0.2 (named time zones), each with a correct component and a broken one.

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

## What VIZ 0.1 describes

- **Entities:** one instance per key, with its own state and conversations
  ([keys, conversations and instances](docs/spec.md#keys-conversations-and-instances-01)).
- **Collections:** maps and sets with a declared capacity, aggregates over them, and `for` loops.
- **Arithmetic:** exact integers, `* / %`, `min`, `max`, `abs` and `round_div`, and amounts in properties.
- **Time:** timers, deadlines, timeouts in contracts, comparisons between two instants, and calendar dates.
- **Ordered data and timelines:** values compared by order, and integer offsets on an external counter such as a
  block height.
- **External checks:** predicates whose outcomes properties can name (`only if`), and `pure` ones.
- **Faults and brokers:** loss, reordering, duplication, redelivery and dead letters.
- **Running code:** `viz run`, a TypeScript generator and a thin runtime with an HTTP adapter, kept in agreement by
  a conformance suite.
- **Wide integer ranges:** `viz check --engine bdd`, which keeps integers as sets instead of listing them.
- **Parallel search:** `viz check --workers N` spreads the search without time over N threads, with the same output,
  byte for byte, except where an expansion is at the edge of the main thread's stack
  ([docs/limitations.md](docs/limitations.md)).
- **Periodic timers:** `viz check --accelerate` skips the periods of a poll or a heartbeat in which nothing else can
  happen, and with a timer lag explores the later ones together when no other deadline comes first, with the same
  result.

The [language reference](docs/spec.md) defines each of them, and [docs/limitations.md](docs/limitations.md) lists
what 0.1 does not cover.

## Install

From npm (Node.js 20 or later; the package has no runtime dependencies), which installs the `viz` command:

```
npm install -g vizlang
viz check service.viz component.viz
```

The examples are in this repository's [examples](examples) folder, and the
[getting started guide](docs/guide/getting-started.md) walks through one of them.

Or with Docker (linux/amd64 and linux/arm64), in the directory of your `.viz` files:

```
docker run --rm -v "$PWD:/work" vizlang/viz check service.viz component.viz
```

Or from this repository:

```
npm install
npm run build
node packages/vizlang/dist/cli.js check examples/payment/service.viz examples/payment/component.viz
```

`viz check` prints one JSON object. The exit code is 0 for `proved`, 1 for a violation, 2 for an error (a syntax
or type error, an unreadable file, a usage error), 3 when the state budget runs out (`inconclusive`) and 4 for an
internal error of the checker. `viz run` replays a counterexample step by step, `viz gen` writes a component as
TypeScript for the runtime, and `viz openapi` prints the OpenAPI description of its service over HTTP.

## Documentation

- [Getting started](docs/guide/getting-started.md), then [a tour of 0.1](docs/guide/tour-0.1.md)
- [Language reference](docs/spec.md)
- [Known limitations](docs/limitations.md)
- [The 0.1 design](docs/design/0.1-language.md), with its proofs ([zones](docs/design/at14-proof.md),
  [timelines](docs/design/f6b-proof.md))
- [VS Code extension](editors/vscode/README.md): highlighting and checking of `.viz` files
- [Changelog](CHANGELOG.md)

## Roadmap

VIZ 0.1 landed in this order. Each step shipped in the checker, `viz run`, the generator and the runtime together,
and only if every existing verdict stayed the same.

1. **Foundations:** one step function shared by the checker and the interpreter, `viz run`, and a single trace format.
2. **Running code:** the TypeScript generator, the thin runtime, an HTTP adapter and a conformance suite.
3. **Entities and keys:** one instance per key, keyed conversations and per-key properties.
4. **Faults:** loss on any port, reordering and deduplication, with fault budgets in the verdict.
5. **Time:** timers, deadlines and comparisons between two instants.
6. **Data:** collections and aggregates, arithmetic, calendar dates and ordered data.
7. **Timelines:** integer offsets on an external counter, released after their proof closed.
8. **External checks and brokers:** pure predicates, outcome events, redelivery and dead letters; and the BDD engine
   for wide integer ranges.
9. **Release:** the language reference, the guide, the known limits, the examples and the changelog. Released as
   0.1.0 on 2026-12-11.

Next is 0.2, whose [design](docs/design/0.2-design.md) is approved: a durable runtime, fault injection against a
running system and trace checking of its logs, a contract for frontends (request/response ports, state reads, who
may send what), and the proof that the generated code computes the checked model.

After 0.2 come 0.3, a symbolic backend with VIZ's own solver and certified answers, and 0.4, a native, proven queue,
log and cache in place of Kafka, RabbitMQ and Redis. Their scope is in the
[roadmap for 0.3 and 0.4](docs/design/roadmap-0.3-0.4.md).

## Status

**Preview, 0.x.** 0.1.0 is released. The language and the JSON output may still change in 0.x, and every change is
listed in the [changelog](CHANGELOG.md).

## Contributing and security

- [Contributing](CONTRIBUTING.md): how to propose a change.
- [Security](SECURITY.md): report vulnerabilities privately, never in a public issue.
- [Code of conduct](CODE_OF_CONDUCT.md).
- [Brand](visual-identity/README.md): the owl Viz, its colors and the rules for the logo.

## License

VIZ is licensed under the [Apache License 2.0](LICENSE).

<p align="center"><sub><b>the check that sees</b></sub></p>
