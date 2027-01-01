<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="visual-identity/lockups/svg/viz-lockup-horizontal-transparent-paper.svg">
    <img src="visual-identity/lockups/svg/viz-lockup-horizontal-transparent-ink.svg" alt="VIZ" width="300">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/VIZlang/viz/actions/workflows/ci.yml"><img src="https://github.com/VIZlang/viz/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/status-0.2%20preview-0B1426?style=flat-square" alt="Status: 0.2 preview">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-0B1426?style=flat-square" alt="License: Apache-2.0"></a>
</p>

**VIZ is a low-code language for AI agents, built on finite-state systems. Agents write components in VIZ, and
`viz check` proves them correct or returns the exact steps that break them.**

## Three answers

<table>
  <tr>
    <td width="72"><picture><source media="(prefers-color-scheme: dark)" srcset="visual-identity/icon/svg/viz-icon-proved-transparent-paper.svg"><img src="visual-identity/icon/svg/viz-icon-proved-transparent-ink.svg" alt="The owl Viz with both eyes open" width="64"></picture></td>
    <td><b>proved.</b> Every reachable state was checked, against any environment that follows the contracts and
    sends any value, with the faults that the service declares.</td>
  </tr>
  <tr>
    <td width="72"><picture><source media="(prefers-color-scheme: dark)" srcset="visual-identity/icon/svg/viz-icon-violation-transparent-paper.svg"><img src="visual-identity/icon/svg/viz-icon-violation-transparent-ink.svg" alt="The owl Viz with one eye closed" width="64"></picture></td>
    <td><b>violation.</b> A counterexample: the exact steps that lead to the broken rule. `viz run` replays
    them, and the agent reads them, fixes the component and checks again.</td>
  </tr>
  <tr>
    <td width="72"><picture><source media="(prefers-color-scheme: dark)" srcset="visual-identity/icon/svg/viz-icon-inconclusive-transparent-paper.svg"><img src="visual-identity/icon/svg/viz-icon-inconclusive-transparent-ink.svg" alt="The owl Viz with one eye half closed" width="64"></picture></td>
    <td><b>inconclusive.</b> The check met a limit before it finished, and names it. It is not a verdict on the
    component.</td>
  </tr>
</table>

## What is VIZ?

| Question | Answer |
|---|---|
| What is it for? | Components that talk to each other through messages, where the bugs hide in order, loss and retries |
| Who writes it? | AI agents first: a small syntax, one way to write each thing, and output agents read as JSON |
| What does it check? | Every state the component can reach. No value is sampled |
| Can I use it today? | As a preview, 0.2.0: `npm install -g vizlang`, or the Docker image `vizlang/viz` (see [Install](#install)) |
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
5. **Run it.** `viz gen` writes the component as TypeScript, and the runtime serves it over HTTP, with its state in memory
   or in a folder.

Every state space is finite, or reduces exactly to a finite one: ranges and capacities are declared, keys are covered by
a [cutoff theorem](docs/design/cutoff-proof.md), and time by clock zones.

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
example for each part of the language, each with a correct component and a broken one.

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

## What you can describe

- **Entities:** one instance per key, with its own state and conversations
  ([keys, conversations and instances](docs/spec.md#keys-conversations-and-instances-01)).
- **Collections and arithmetic:** maps and sets with a declared capacity, `for` loops, exact integers, and amounts in
  properties.
- **Time:** timers, deadlines, timeouts in contracts, calendar dates, and time zones with daylight saving.
- **Ordered data and timelines:** values compared by order, and offsets on an external counter such as a block height.
- **External checks:** predicates whose outcomes properties can name (`only if`), and `pure` ones.
- **Faults, brokers and logs:** loss, reordering, duplication, redelivery, dead letters, and a log that is read and appended to.
- **The port of a frontend:** what a client may read, who may send, and which reply answers a request by when.

The checker has options for large programs: `--workers N` (threads), `--accelerate` (periodic timers) and
`--engine bdd` (wide ranges of integers). The [language reference](docs/spec.md) defines each form, and
[docs/limitations.md](docs/limitations.md) lists what is not covered and what each proof assumes.

## Run what you checked

`viz gen` compares the module that it made with the component, and then writes it. `serveHttp` serves it with its state in
memory, and `serveDurable` with its state in a folder. The [README of the package](packages/vizlang/README.md) has the whole
example:

```ts
import { serveDurable } from "vizlang/runtime/http";
import { generated } from "./payment.js"; // viz gen service.viz component.viz --out payment.ts

const service = await serveDurable(generated, {
  folder: "data",
  create: process.argv.includes("--create"), // for the first start alone
  port: 8080,
  peers: { cli: "http://localhost:9001", acq: "http://localhost:9002" }, // where the messages to each port go
});
await service.ended;
```

- **After a crash** the next start goes on from the folder: a repeated request gets its answer, and what was owed is sent.
  One process at a time serves a folder. See
  [a service that keeps its state in a folder](docs/spec.md#a-service-that-keeps-its-state-in-a-folder).
- **A trace of the run**, if you ask for one (`trace`): each step with what it read and what came of it, so that the run can be
  held against the component afterwards. See [the trace of a run](docs/spec.md#the-trace-of-a-run).
- **With a broker** (`redeliver`, `dead_letter`), the runtime counts the deliveries and reports a dead letter to the
  properties. The adapter to your broker is yours to write. The result of `viz check` lists what it and the broker must do
  (`assumes`), and the runtime reports what it sees done otherwise. See [brokers](docs/spec.md#brokers-01).
- **With a log** (`log on p`), `serveFolder` runs several components in one process, with their state and the logs between them in one
  folder. A step, what it appends and its `Ack` are on the disk together, or not at all. See [the guide](docs/guide/logs.md), and
  [examples/order-log](examples/order-log), which kills the service while orders come in. `serveHttp` serves a component that only reads a log.
- **A program with `request`** in a contract runs in process only, for now: both adapters refuse it.

## Install

From npm (Node.js 20 or later; the package has no runtime dependencies), which installs the `viz` command:

```
npm install -g vizlang
viz check service.viz component.viz
```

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
or type error, an unreadable file, a usage error, an output that could not be written in full), 3 for `inconclusive`
and 4 for an internal error of the checker.
`viz run` replays a counterexample step by step, `viz gen` writes a component as TypeScript for the runtime, and
`viz openapi` prints the OpenAPI description of its service over HTTP. If you used 0.1, read
["Upgrading from 0.1"](CHANGELOG.md#upgrading-from-01) first.

## Documentation

- [Getting started](docs/guide/getting-started.md), then [a tour of the language](docs/guide/tour-0.1.md)
- [Language reference](docs/spec.md), with the runtime and the HTTP adapters, and [the codes](docs/codes.md) of the output
- [What is not covered, and what each proof assumes](docs/limitations.md)
- The design of [0.1](docs/design/0.1-language.md) and of [0.2](docs/design/0.2-design.md); the proofs are beside them in
  [docs/design](docs/design)
- [VS Code extension](editors/vscode/README.md): highlighting and checking of `.viz` files
- [Changelog](CHANGELOG.md)

## Roadmap

- **0.1** (2026-12-11): the language, the checker, `viz run`, the generator, and a runtime with its state in memory.
- **0.2**: the durable runtime, brokers in the runtime, named time zones, reads and senders for a frontend, and a check
  of each generated module against its component.
- **Next, 0.3**: a symbolic backend with VIZ's own solver, for programs with too many states to visit. Its answers are
  to come with certificates that a small separate checker reads.
- **Then 0.4**: a native queue, log and cache, proved with the application, in place of an external broker.

The scope of both is in the [roadmap for 0.3 and 0.4](docs/design/roadmap-0.3-0.4.md). A part whose proof does not close
waits.

## Status

**Preview, 0.x.** 0.2.0 is released. The language and the JSON output may still change in 0.x, and every change is
listed in the [changelog](CHANGELOG.md).

## Contributing and security

- [Contributing](CONTRIBUTING.md): how to propose a change.
- [Security](SECURITY.md): report vulnerabilities privately, never in a public issue.
- [Code of conduct](CODE_OF_CONDUCT.md).
- [Brand](visual-identity/README.md): the owl Viz, its colors and the rules for the logo.

## License

VIZ is licensed under the [Apache License 2.0](LICENSE).

<p align="center"><sub><b>the check that sees</b></sub></p>
