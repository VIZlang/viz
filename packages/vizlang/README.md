# vizlang

**VIZ checks the components that AI agents write.** You declare how a service may talk: its messages, its protocols,
the rules it must keep and the network faults it must survive. An agent writes the component. `viz check` then explores
every state that the component can reach, and gives a proof or the exact steps that break a rule.

This package has the checker, the `viz` command and the runtime for the generated TypeScript. It has no dependencies.
**Preview, 0.2.0**: in 0.x the language and the output may still change, and every change is in the
[changelog](https://github.com/VIZlang/viz/blob/main/CHANGELOG.md). If you used 0.1, run `viz gen` again for each component,
and read "Upgrading from 0.1" there.

Tests sample a few runs, and the bugs that matter between services (a message out of order, a lost reply, a retry that charges
twice) hide in the runs that nobody sampled. VIZ looks at all of them.

## Install

Node.js 20 or later:

```sh
npm install -g vizlang
viz --version
```

Or with Docker, in the folder of your `.viz` files:

```sh
docker run --rm -v "$PWD:/work" vizlang/viz check service.viz component.viz
```

## An example

A payment service: it may say `Authorized` to the client only after the acquirer said `Approved`, and it must keep that
rule when a message is lost or comes twice.

`service.viz`, what must hold:

```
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
```

`component.viz`, what the agent writes. This one has a bug: it lets small amounts pass without asking.

```
component PaymentImpl for Payments {
  on cli?Authorize(amount) {
    if amount <= 2 { send cli!Authorized } else { send acq!Request(amount) }
  }
  on acq?Approved { send cli!Authorized }
  on acq?Rejected { send cli!Declined }
}
```

`viz check service.viz component.viz` finds it. This is the output, shortened to the rule and the actions:

```
"result": "violation",
"detail": "property 'approved_first' (acq?Approved precedes each cli!Authorized) was violated: there was no acq?Approved since the previous Authorized"

step 0: initial state
step 1: client of 'cli' sends Authorize(amount=1)
step 2: delivers cli?Authorize(amount=1) to the component   (events: cli?Authorize, cli!Authorized)
```

The agent reads the steps and corrects the handler:

```
  on cli?Authorize(amount) { send acq!Request(amount) }
```

Now the answer is a proof, over every amount and every order of events, with one message to or from the client lost and one
repeated:

```
"result": "proved",
"states": 537,
"transitions": 1276
```

## The answers

| `result` | Exit code | Meaning |
|---|---|---|
| `proved` | 0 | every reachable state was explored, and each rule holds |
| `violation` | 1 | a rule is broken; `steps` has the run, and `viz run --trace` replays it. For a `goal` that no run reaches there is no run to show |
| `error` | 2 | the text of a file is not right: its syntax or its types |
| `usage_error`, `file_error` | 2 | the command is not right, or a file cannot be read or written |
| any, cut | 2 | the output could not be written in full, for example when `head` closes the pipe in `viz run --seed 1 --steps 1000 … \| head`; stderr says so |
| `inconclusive` | 3 | a limit was met first; this says nothing about the component |
| `internal_error` | 4 | a bug in the checker; please report it |

The output is one JSON object, the same on every run and every machine, so an agent can read it and try again.
Each error and each limit has a stable `code`; an `internal_error` has none.

`viz trace check` says of the trace that a runtime wrote whether it is a run of the model: `accepted` (exit code 0), `rejected` (1), `malformed` (2) or `inconclusive` (3).
An `accepted` is of every entry. Where the runtime noted a breach of the assumptions, or a dead letter or a late answer breaks a property, the entries before it are explained and the trace is `inconclusive`: `stopped` says for each instance at which entry, why, and how many entries were not checked.

## Run what you checked

`viz gen` writes the component as a TypeScript module, and `serveHttp` serves it. The module imports the runtime, so the
project needs the package too:

```sh
npm install vizlang
npx viz gen service.viz component.viz --out payment.ts
```

```ts
// server.ts
import { serveHttp } from "vizlang/runtime/http";
import { generated } from "./payment.js";

const { url } = await serveHttp(generated, {}, {
  port: 8080,
  peers: { cli: "http://localhost:9001", acq: "http://localhost:9002" }, // where the messages to each port go
});
console.log(`listening on ${url}`);
```

Run it in a project of ES modules (`"type": "module"`), with [tsx](https://www.npmjs.com/package/tsx) for example: `npx tsx server.ts`.

A message is `POST /v0/{entity}/{port}/{Message}`, with one JSON key for each field:

```sh
curl -X POST http://localhost:8080/v0/order-1/cli/Authorize -H "Idempotency-Key: 1" -d '{"amount": 20}'
```

A message that the protocol does not allow gets a 409, and a body over 1 MiB a 413. `serveHttp` keeps its state in memory.
`serveDurable` keeps it in a folder. What was answered is there after a crash, and a repeated request gets its answer:

```ts
// durable.ts
import { serveDurable } from "vizlang/runtime/http";
import { generated } from "./payment.js";

const service = await serveDurable(generated, {
  folder: "data",
  create: process.argv.includes("--create"), // for the first start alone
  port: 8080,
  peers: { cli: "http://localhost:9001", acq: "http://localhost:9002" },
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void service.close(); });

const { why, error } = await service.ended; // "closed", or it ended by itself: "failed" or "fenced"
const free = why === "failed" || (error as { code?: string } | undefined)?.code === "runtime.store_taken_ended";
process.exit(why === "closed" ? 0 : free ? 1 : 2); // 1: start it again. 2: do not, another process may have the folder
```

The first start is `npx tsx durable.ts --create`, and each later one is without `--create`. A folder that holds no store is then refused
(`runtime.store_missing`): a wrong path, or a volume that is not mounted, does not begin an empty service. One process at a time
serves a folder; set whatever runs yours not to start it again on exit code 2. A start that is refused ends with 1 too, and its
error says what to mend first. More is in the
[language reference](https://github.com/VIZlang/viz/blob/main/docs/spec.md), "A service that keeps its state in a folder".

To have a trace of the run, give `trace: traceFiles("traces")` (from `vizlang/runtime`) and call `service.runtime.exportTrace(50)` from time
to time, and again at once where it returns `more`: each step is then in a file with what it read and what came of it. It is in the same reference, "The trace of a run".

`viz openapi service.viz component.viz` prints the OpenAPI 3.1 description of the service. Both adapters refuse a contract with
`request`, for now: such a component runs in process, with `Runtime` of `vizlang/runtime`.

## What you can describe

- **Protocols and rules**: who may say what, and when; what must come before what; what must be reachable.
- **Faults**: messages that are lost, late, out of order or repeated.
- **Queues**: a broker that delivers again, a limit of deliveries and dead letters (`redeliver`, `dead_letter`). A proof needs a
  contract that ends with the `Ack`, as `Deliver` of `std/broker.viz` does. The adapter to your broker is yours to write, and
  `assumes` in the result lists what it and the broker must do.
- **Time**: deadlines, retries, timeouts, calendar dates, and time zones with daylight saving.
- **Frontends**: what a client may read, and who may send.
- **Many instances**: one for each order, room or account, with maps and sets of a declared size. `assumes` lists the peers that have
  to keep them apart.
- **Checks outside the service**: a fraud check or a permission, with either answer.

Each of the [examples](https://github.com/VIZlang/viz/tree/main/examples) has a right and a wrong component.

## What it does not promise

A proof is about the model: the component, against peers that keep their contracts, with the faults that you declare.
What is not covered yet, and what each proof assumes, is in
[limitations.md](https://github.com/VIZlang/viz/blob/main/docs/limitations.md).

## Links

- [Getting started](https://github.com/VIZlang/viz/blob/main/docs/guide/getting-started.md)
- [Language reference](https://github.com/VIZlang/viz/blob/main/docs/spec.md)
- [Examples](https://github.com/VIZlang/viz/tree/main/examples): deadlines, retries, queues, calendar dates, time zones, bookings
- [What comes next](https://github.com/VIZlang/viz/blob/main/docs/design/roadmap-0.3-0.4.md): a symbolic backend with an own solver (0.3), and a native queue, log and cache (0.4)
- [Issues](https://github.com/VIZlang/viz/issues)

License: Apache-2.0.
