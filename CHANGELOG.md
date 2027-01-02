# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). During 0.x, minor versions may contain
breaking changes.

## [Unreleased]

## [0.2.0] - DATE

0.2 is about running what was checked. `serveDurable` serves a component and keeps its state in a folder, so what was answered is there
after a crash. A port with a broker has a new model, and the runtime plays the broker's part. A frontend can read state and say who sends.
Dates can follow a named time zone. `viz check` is several times faster on long searches, takes less memory, and gives each error a stable code.
`viz gen` checks the module that it writes. The package still has no runtime dependency, and needs Node.js 20 or later.

The full record, with the reason and the test of each change, is in [docs/changelog-0.2-details.md](docs/changelog-0.2-details.md). It was
written as the work went on, so it also has repairs of parts that were never published. This entry has what differs from 0.1.x.

### Upgrading from 0.1

In short:

1. Run `viz check` again on each program, and first on those with a broker (`redeliver`, `dead_letter`).
2. Run `viz gen` again on each component. A module of 0.1 does not start in the runtime of 0.2.
3. If you use `serveHttp`, read "What `serveHttp` does now". A message that gets no answer is no longer given up after three tries,
   and `close()` ends the tries.
4. If you read the JSON output, read "The output of the commands". Keys are added. What is taken away is in `enabled` of `viz run`: the
   checker's own `tick`, and, at the end of a range of dates, each step that is refused there.

If you come from 0.1.0 to 0.1.3, read the entries up to 0.1.4 too. They repair false proofs and faults of `serveHttp`.

#### Results of `viz check` that change

A program with none of the forms below, and with no case under "Fixed", keeps its result, its count of states and its counterexample.

**From `proved` to another result.** Each of these can turn a check that passed into one that fails. Where the new result is a violation or a `deadlock`,
the proof of 0.1 could be false.

| Your program | 0.1 | 0.2.0 | Why, and what to do |
|---|---|---|---|
| `never p~DeadLetter`, and one counter of tries for all the jobs | proved | violation | another job can use up the tries. Count for each key, as `examples/queue-worker` does now |
| `never p~DeadLetter`, and `loss` on the port. One loss is enough where the worker uses its other tries: `loss 1` in `examples/queue-worker` | proved | violation | `dead_letter N` counts what the broker sends, and not each `Nack`: a delivery that is lost counts, and so does one that follows a lost `Ack`. If your broker loses nothing, take `loss` out. Else such a job can come: handle the dead-letter queue, and leave the property out |
| `never p~DeadLetter`, and a contract with `Nack -> Done` | proved | violation | the same count: after that `Nack` the broker sends again |
| `never p~DeadLetter`, `dedup` on the port, and a worker that answers `Nack` | proved | violation | the broker sends the job again, and the record answers it with the same `Nack`: the handler does not run, and the try counts. Take `dedup` off the port |
| `never p~DeadLetter`, and a worker that answers in a later step, or not at all | proved | violation | the broker does not wait for ever. Send the `Ack` in the step that takes the message |
| `p?Job(b) precedes each p~DeadLetter(b)`, with no key; or with the key, and a worker that answers in a later step | proved | violation | another job can come between. Write it for each key, `for each k: p[k]?Job(b) precedes each p[k]~DeadLetter(b)`, and answer in the step that takes the message |
| A property about the next job of a key, such as the fields of its dead letter, and a worker that sends the `Ack` in a later step | proved | violation | the broker can take that `Ack` while the worker has the job again, and then send the next one. Send the `Ack` in the step that takes the message |
| `redeliver`, and a component that leaves a job without an answer | proved | `deadlock` | the job keeps its place of `max`. Answer each job |
| `redeliver`, a component `per` key that answers `Nack`, and a client of another port that waits for an answer | proved | `deadlock` | the broker keeps the job, and need not send it again. Answer the client |
| `redeliver`, and a contract in which the client can send after a `Nack`, in which the component can send first, or in which the conversation goes on after the `Ack` | proved | `inconclusive`, `limit.broker_client_side`, exit code 3; or a violation, if one is found | such a proof could be false, and a larger `--max-states` does not help. Let the client send only in the initial state, and the component only after it. Let the `Ack` end the conversation, as `Deliver` of `std/broker.viz` does. What the client has to send later gets a conversation of its own |
| `redeliver`, and a contract in which the component can send first and so end the conversation, such as `Ready ! Hi -> Done` | proved | `inconclusive`, `limit.state_budget`, exit code 3, with a large limit too | the search may not end, and can take very long. Give that message a port of its own |
| `redeliver`, and a program that has more states in the new model | proved | `inconclusive`, `limit.state_budget`, exit code 3 | one small program has 26,334 states, and had 405. Raise `--max-states`. If the search does not end, see [the limits](docs/limitations.md) |
| `redeliver`, a contract in which only the component can send first, and a `goal` that needs a job | proved | `unreachable_goal` | the broker sends a job only where the contract lets it open the conversation |
| `redeliver`, and a `goal` that needs another job under the key of one that had a `Nack` | proved | `unreachable_goal` | after a `Nack` the broker sends the same job again, with the same fields |
| `dead_letter` without `redeliver` on the port | a result | error `type.dead_letter_needs_redeliver` | add `redeliver` |
| `redeliver`, and a contract that takes a second message while the first has no `Ack` or `Nack` | a result | error `type.broker_second_message` | remove that transition, or give each job a key of its own |
| Durations of thousands of years (near 2^47 ms), and a few instants and timers at once | proved, or a violation | can be `inconclusive`, `limit.beyond_exact`, exit code 3 | the numbers of the search are then beyond the exact integers, and such a proof could be false. Hold fewer at once; or divide all durations by a common factor, the lag too: the result is the same, if the component has no clock of dates and adds no duration to a date |
| An enum value named as a member of JavaScript objects, such as `toString` or `constructor`, compared in a handler | proved | its real result, such as a `deadlock` | the comparison was always false, so the proof could be false |
| A handler that makes a `new`, and the new value then meets one that came in by the same step (a field, the sender or the key of the message, or the key of a conversation that timed out): in a comparison, of that step or of a later one; as keys of one map, set or port; or in a property | proved | violation | the search could give `new` the very value that the message had, so the case of two different values, the only one that happens, was not always tried |
| `loss -1` or `dup -1` | proved, or an internal error | error `type.negative_fault_budget` | give the most faults of a run, or `loss any` |
| One name for two parameters of a handler: `on p?M(x, x)` | a result | error `type.duplicate_param` | the last field won in silence. Give each its name |
| One name twice in the event of a `count` or of a `goal` | a result | error `type.duplicate_bind` | the same |
| A property that binds one name to fields of two types that are written in place | a result | error `type.bind_types_differ` | declare the type once: `type T = ordered` |
| `now(H) + -3` or `now(H) - -3` | a result | error `type.timeline_offset_form` | write `now(H) - 3` or `now(H) + 3` |
| A port named `loc`, `portByName` or `__proto__`; a variable or enum value named `__proto__` | a result | error `type.reserved_name` | use another name |

**From a failure to another result.**

| Your program | 0.1 | 0.2.0 | Why |
|---|---|---|---|
| A handler run that needs more than 12 results of externals | violation `runtime_error`, or another one | another violation, or `inconclusive`, exit code 3, with `limit.external_calls` or with a limit that the longer search meets. `limit.trace_rebuild`: a violation was found, and to write its run takes a larger `--max-states` | 12 is a bound of the search, and no fault of the component. The search goes on elsewhere, and never says `proved` past it. The runtime and `viz run` answer every call. The same holds with `--engine bdd` |
| A handler with `new`, as in the first table | violation, or an internal error | proved, or another violation | the run of the violation had two equal values that are never equal in the runtime |
| `never p~Refused` on a port with a broker | violation | proved, or a fault that comes later | the broker sends only where the port has a place |
| Two answers for one delivery, and a property about `p~DeadLetter` | violation | a violation some steps later, a `deadlock`, or `inconclusive` where the second answer follows an `Ack` | they are one answer, the first that the broker takes |
| A component `per` key that never answers, with `redeliver` and `dead_letter 1` | `deadlock` | proved | the broker gives the job up, and sends the next. Ask for the answer: `after p?Job respond p!Ack or p!Nack` |
| `queue_full` on a port with `redeliver`, in a component that answers in a later step | violation | proved, or another violation | it came from a job sent again after its `Ack`. The broker is then done with the job |
| A rule that breaks only when another job comes under the key of one that had a `Nack` | violation | proved, or another result | after a `Nack` the broker sends the same job again, with the same fields |
| A contract that the first table has with `limit.broker_client_side` | violation | that code, if the search comes to its end and finds no violation; `limit.state_budget`, if its states run out first | the model does not follow all that such a client may still send |
| Any other program with `redeliver` | violation | can be `inconclusive`, `limit.state_budget` | where that violation is gone, the search goes on. Raise `--max-states` |
| A `goal` that only a lost `Ack` reaches | `unreachable_goal` | proved | the broker sends again after a lost `Ack` |
| An enum value named as a member of JavaScript objects, such as `toString`, assigned or compared | violation `runtime_error`, or a `deadlock` that is not there | its real result | the name was read as a variable |
| `now(D)`, where no variable, entry or field has a date type | it could be a violation `runtime_error`, "internal error: now(D) without its date clock" | its result | |
| A message with a field of a `duration` type, in a service without `time` | internal error | its result | |
| A program with opaque values, dates without `time`, or `duration` values, with `--engine bdd` | an error, or an internal error | its result | the engine takes more programs |
| A set of integers too deep for `--engine bdd` | `inconclusive` | can have a result | the engine needs less stack and memory |

**Other changes on a port with `redeliver` or `dead_letter`.** The count of states changes, and a counterexample can be longer than the
shortest one. A program that ran out of states can now have a result. The [full table](docs/changelog-0.2-details.md) is under "Broker ports: a program proved before may now be
refused". The model is in ["Brokers" of the spec](docs/spec.md#brokers-01), and its proof in
[f9-redelivery-proof.md](docs/design/f9-redelivery-proof.md).

**New warnings, with no change of the result or of the exit code.** `warning.two_loops`: two services on this contract can come to wait
for each other. `warning.window_redelivered`: a broker can send a message again after its instant has passed.
`warning.for_each_in_one_instance`: a property `for each` value, in a `per` component, that two instances can break together though each keeps it.
`warning.time_stands_still`: with a lag of 0, a timer that is due again at once, for ever: what would come later in such a run is not checked. The key `warnings` can so
come for a service that is not `durable`, which it did not in 0.1.

#### The output of the commands

- **`version` is the last key of every object.** With `--timing`, `ms` is before it.
- **New keys.** Errors have `code`, `rule` (a section of the spec) and often `values`. A few have `fix`. A `runtime_error`, an
  `inconclusive` result, a stop of `viz run` and a trace error have `code`. `warnings` has `warning_codes` beside it. All codes are in
  [docs/codes.md](docs/codes.md) and in `vizlang/codes.json`.
- **`external_call_bound`** comes with each program that calls an external: for each handler, the most calls that one run can make.
- **`assumes`** comes with `proved`, and lists what the proof rests on and the program does not say. On a port with `redeliver`: what the adapter to your broker must do,
  and that the broker removes no message that it delivered before its `Ack` or its last delivery (`kept_until_answered`). Each row is in ["Brokers"](docs/spec.md#brokers-01).
  For a `per` component that requires a port: that its peer keeps two instances apart (`instances_apart_at_peer`, in
  ["Keys, conversations and instances"](docs/spec.md#keys-conversations-and-instances-01)).
- **A usage error and a file error print an object on stdout too**: `"result": "usage_error"` or `"file_error"`. In 0.1 stdout was empty.
  The text stays on stderr, and the exit code is still 2.
- **The exit code is 2 when the output cannot be written in full**, whatever the result. It was the code of the result, or 1. If a script with
  `pipefail` sends the output to a program that can close it early, such as `head`, write it to a file first.
- **A whole number of an `ordered` type is a string from 2^53 on**: `"9007199254740993000"`, where 0.1 wrote a number. This holds for traces,
  and for the messages that a component sends. Both forms are read.
- **`viz run`:** a `runtime_error` has `where`. `enabled` no longer lists the checker's own `tick`. At the end of a range of
  dates it lists only the moves of a timeline, because every other step is refused there. In a program with two timers, or with a clock
  of dates, a run with `--seed` goes on where that of 0.1 ended in an error.
- **A trace of 0.1 replays, but not always on a port with a broker.** There it can end with `trace.invalid`. Make it again with `viz check`.

#### Generated code

- **Run `viz gen` again for each component.** A module runs only in the runtime of its own version. Another one is refused at the start
  with `runtime.module_version` ("Generating code and running it" in the [spec](docs/spec.md#generating-code-and-running-it)).
- `viz gen` reads its module back and compares it with the component, rule by rule. If they differ it writes nothing, and ends with
  `gen.validation_failed` and exit code 4. That is a fault of `viz gen`, and we ask you to report it.
- The new module does what `viz check` and `viz run` do in cases where that of 0.1 did not: integers beyond 2^53 in between, `-0`,
  an ordered value set to none, and which of two errors of one expression comes first. An argument of an external beyond 2^53 - 1 is a `runtime_error`:
  in 0.1 your function was called with it.

#### What `serveHttp` does now

*When it sends:*

- **A message is sent until its receiver answers.** `attempts` had the default 3, and now has none. After a 5xx, a timeout or a broken
  connection the message is sent again, after waits that double up to 128 times `retryDelay`. The next messages of that conversation wait,
  and `idle()` waits too. After three tries `onNotice` is told, where `onLost` was called in 0.1. A step that the receiver refuses each
  time (500) is so tried without end. With `attempts`, a message ends only if no try can still be taken. `settleMessage(id, as, reason)` ends a wait by hand.
- **`close()` ends the tries.** In 0.1 the tries that were left were still made after it. Now a message that waits for its next try, and each one behind it
  on its queue, is lost, and `onLost` is told. `idle()` before it is no way out while the peer is down, since it waits without end. So give `idle()` a time limit of
  your own, then call `close()`, and keep what `onLost` is given: its text says when a try may still be taken. Or use `serveDurable`, which keeps such messages
  in its folder and sends them after the next start. A step that you run in process after `close()` sends nothing either, and `onLost` is told.
- **One queue is sent one message at a time, in order.** In 0.1 each message was sent at once. A port with `key exchange` is one queue.
- **A 401, 403, 404, 413, 422 or another 4xx that is no answer of the protocol is a loss**, told to `onLost`. In 0.1 it counted as delivered, and
  nobody was told. **408, 425 and a plain 429 are no loss**: the message is sent again, as after a 5xx. In 0.1 they counted as delivered too. Without `attempts` they never
  reach `onLost`: `onNotice` is told after three tries, and the queue and `idle()` wait.
- **Redirects are not followed.** A 307 or 308 is a loss. After another 3xx the message is sent again. Give `peers` the final URL.
- **A 503 that says `deferred` is no try.** The message is sent again when the receiver asks (`Retry-After`), for as long as it says so, also with `attempts`.
- **A message that a contract timeout of the component discarded is sent no more**, and so is one that you settle with `runtime.settle`. In 0.1 all its
  tries were made, and `onLost` was then called.

*When it receives:*

- **An `Idempotency-Key` used for another request is answered 409**, `runtime.id_reuse`, or 400 if that is no message of the port. In 0.1 the second
  request got the first answer and was not delivered.
- **A `Message-Id` alone names a retry on a `provides` port too**, once its message was taken (200). Its second request gets the first response, of which
  the last 1,024 of each port of an instance are kept. In 0.1 it ran again.
- **A request with both headers and two values is answered 400.**
- **503 is a new answer** (`deferred`, with `Retry-After`): the service cannot take the message yet. Send it again.
- **`POST {base}/v0/{entity}/{port}` takes several messages in one request**: those that one step of a durable service sent on one queue. In 0.1 it was a 404,
  and another method there is a 405 now. If a peer of yours goes to `serveDurable`, upgrade the receiver first: a receiver of 0.1 loses such messages.
- **Two names of one instance are refused.** In a component with `per`, `a` and `#a` were two instances of one key. The second name is
  answered 409, `runtime.instance_key_taken`.
- **A reply to an exchange that is closed is answered 200 `discarded`** also while no exchange is open. In 0.1 it was a 409.
- **`Conversation-Key` on a port that reads none is no part of a retry.** A client that told two requests apart by it alone needs two keys.
- **On a port with `dead_letter`, a delivery needs `Message-Id` and `Delivery-Count`.** Without them it is answered 400. The adapter to
  your broker has more to do, and `viz openapi` describes it. Let the queues of such a port drain before you upgrade.

*What the host is told:*

- **An error of your `schedule`, `unschedule` or `onBreach` after the step was taken no longer gives a 500.** The sender gets
  the answer of the step. `onRequestError` gets the error, with the first one as its `cause`.
- **A lost message is a breach, `message_lost`, when the port has no `loss` in `faults`, or more are lost than it says.** `onBreach` is told, or else standard error, and `onLost` as before.
  `viz check` did not cover a run with that loss. Nothing stops. Declare `loss` for the port and check the program again, or repair the peer.
  If `peers` has no URL for a port, a message on it counts as delivered only when the answer to a request has it in `events`: the step of that request sent it on the same port, in the same conversation.
  Your client has to read it there; an answer has no `events` with `authenticate`, `cors`, reads or senders, and the message is lost then, as is any other on such a port.
- `onRequestError` gets each error of a function of the host, by default on standard error.
- A refused step of a timer goes to `onError` as a `RefusedStep`. A clock that throws no longer ends the process: the timer is tried again.
- `serveHttp` rejects when it cannot listen. In 0.1 the promise stayed open, and the error had no handler.
- `onLost` is called in a later turn of the event loop. `idle()` and `close()` resolve after it. A request under way can hold `close()` for
  `timeout`. An `onLost` that throws ended the process in 0.1. Its error is now written to standard error.

#### `new Runtime`, in your own process

- **`outcome` has new values:** `deferred` (send it again later), and `pending`, `ignored`, `dead_letter` and `ended` for the new forms.
- **On a port with `dead_letter`, `receive` needs `id` and `delivery`**: the message's id, and the broker's count of its sends of that message, from 1.
  Without them it throws a `BadMessage`.
- **`tick` throws a `ClockWentBack` when the clock reads less than at the last step or `tick` of the instance**, as `receive` and `fire` do. In 0.1 it gave its result.
  A host that calls `tick` again and again with `Date.now` meets it when the clock of the machine is set back. Nothing is changed: catch it, and call again later.
- **Two names of one instance are refused.** In a component with `per`, a call for `#a` where `a` is there throws an `InstanceKeyTaken`,
  `runtime.instance_key_taken`. In 0.1 they were two instances.
- **What your `schedule`, `unschedule`, `output` or `onBreach` throws comes at the end of the call**, when every other message is handed over and every other timer armed.
  In 0.1 it cut them off, and they were lost. So the error does not say that the message was not taken: `rt.takenDespite(entity, error)` gives its delivery if
  it was.
- **A delivery to an entity from inside a step of the same entity throws** `runtime.reentrant_delivery`. In 0.1 one of the two steps could be
  lost. Deliver after the call returns.
- **Settle a message by `m.ref ?? m.id`.** A copy from a `dedup` record now has the id of the first message. `settle(entity, port, id, how)`
  takes `"taken"` (the default) or `"lost"`. A message settled as `"lost"` is a breach, `message_lost`, when that is more than the `loss` of the port allows. `onBreach` is told, and `settle` returns it.
- **A copy on a port with `dedup` whose record has gone is not run.** `receive` throws a `StepError`, `onBreach` is told, and nothing changes. `serveHttp` answers 500 `runtime.recorded_not_run`. In 0.1 the handler ran
  again, with no word. It can happen in a conversation that has closed, and on a port with `order none`, once 64 newer messages came. If yours has such copies, give `retention.records` a larger number.
  An id that you use again for a new message is refused in the same way, however late it comes, where you give no `retention`. In 0.1 it ran once 64 newer messages had come. Give each message an id of its own, or a `retention.ids` after which an id is free again.
- **Each breach is told once**, so a second `tick` no longer gives it again. `tick` calls `onBreach` too, and then without a delivery. A step that throws after
  it found a breach throws a `StepError`, with the first error as its `cause`. A step outside the range of the dates, and two answers of a pure external under
  `checkPure`, are breaches too.
- Your functions are called as methods of the object that you gave, so `this` is that object. A list with a hole is a `BadMessage`.

### Added

**Language**

- **Requests, reads and senders** for the port of a frontend. A contract says which reply answers a request and by when (`request`), and what
  a client may read (`read`). A service says who may send and read (`from`, `allow`). `viz check` proves the deadlines. Reads and senders
  are served by both adapters. Programs with `request` run in process only, and both adapters refuse them.
  [Spec](docs/spec.md#requests-reads-and-senders-02), [proof](docs/design/item9-proof.md), [examples/cart](examples/cart).
- **Logs**: `log on p` says that the peer of a port is a log. A port that the component provides reads it, with the model of `redeliver`, and
  one that it requires appends to it in the step that sends. The contracts are in `std/log.viz`. `serveFolder` runs
  several components in one process, with their state and the logs between them in one folder, so that what a step appends is there with the
  step, also after a crash. `serveHttp` serves a program that only reads, and `serveDurable` refuses both. [Guide](docs/guide/logs.md),
  [spec](docs/spec.md#logs-02), [design](docs/design/0.4-log.md), [examples/order-log](examples/order-log).

**Dates and zones**

- **Named time zones**: `zone Europe/Paris`, with the release of the rules in the service (`tz 2026f`). A day can have 23 or 25 hours, and
  the checker follows it. [Spec](docs/spec.md#named-zones), [proof](docs/design/item4-proof.md), [examples/daily-cutoff](examples/daily-cutoff).

**Checker**

- `--workers N` spreads a search without time over N threads, with the same output but at the edge of the stack
  ([docs/limitations.md](docs/limitations.md)). [Design](docs/design/item11-parallel.md).
- `--accelerate` skips the periods of a poll or a heartbeat in which nothing else can happen. Where both searches end, the result is the
  same. [Proof](docs/design/item7-proof.md).
- `--brokers native` stores fewer states for a port with a broker, with the same result. Of several violations at one depth it can show
  another one. [Spec](docs/spec.md#brokers-01), [proof](docs/design/item3-proof.md).
- `--engine bdd` takes opaque values, dates without `time`, and `duration` values. [Spec](docs/spec.md#engine-e4-wide-integer-ranges-01).
- A code for each error, limit, warning and stop. [Codes](docs/codes.md), [design](docs/design/item10-output.md).

**Durable runtime**

- **`serveDurable(generated, { folder, create, peers })`** keeps the state, the answers and the messages that are owed in a folder of this
  machine. After a crash the next start goes on from there, and a retry gets its answer. One process at a time serves a folder, and a
  start beside it is refused. A later run fences an earlier one. The store is VIZ's own.
  [Spec](docs/spec.md#a-service-that-keeps-its-state-in-a-folder), [design](docs/design/durable-folder.md), [proof](docs/design/durable-proof.md).
- `create: true` is for the first start alone. `replaces` goes on with a program whose handlers changed. `ended` says how the service ended.
- `peerAuth` signs what one durable service sends to another (Ed25519). `settleUnit` and `stopRuns` are for the operator, when a peer does not
  say what it did. [Proof of fencing](docs/design/durable-op6.md).
- `idHorizon` and `recordHorizon` say how long an id is remembered. `onOwed` and `onDeferred` tell what waits.
- **A trace of the run**, if you ask for one: with `trace` a runtime writes down each step, with what it read and what came of it, and each step that it refused. `traceFiles` and `exportTrace` put it in files, and
  `traceFile` does in process. [Spec](docs/spec.md#the-trace-of-a-run), [design](docs/design/item2-proof.md).

**Brokers**

- The runtime plays the broker's part on a port with `redeliver`: it counts the deliveries, makes `p~DeadLetter`, says how many messages the
  adapter may ask for (`places`), and tells what a broker does against its declaration. The adapter to your broker is yours to write.
  [Spec](docs/spec.md#brokers-01), [proof](docs/design/f9-redelivery-proof.md).

**HTTP adapters**

- **A unit of messages**: `serveHttp` takes the messages of one step as one, each with its own outcome, or none of them. `Runtime.receiveUnit` does the same
  for a host with a transport of its own. [Spec](docs/spec.md#over-http), [design](docs/design/durable-l0.md).
- `authenticate` gives each request its sender, and `cors` lets pages of named origins call. Both adapters have them.
  [Spec](docs/spec.md#over-http).
- `onNotice`, `onRequestError`, `settleMessage` and `RefusedStep`. The header `Viz-Contract` lets a client see that it was made for another
  contract. `peers` is read at each try, so a receiver can move while messages wait for it.
- `runtime.exportInstance` gives the state of an instance, and `runtime.importInstance` takes the instance out or puts that state back. The spec says what must hold
  first. [Spec](docs/spec.md#generating-code-and-running-it).

**Tools**

- **`viz openapi`** prints the OpenAPI 3.1 description of a service. [Spec](docs/spec.md#describing-the-service-openapi).
- `--text` prints a result for people. `viz gen --json` puts the module in an object. `viz run --max-states`.

### Changed

- **The search without time is several times faster**, and takes less than a seventh of the memory at 900,000 states. The search with
  time is about twice as fast. States, order and results are the same. [Without time](docs/design/item11-encoding.md),
  [with time](docs/design/item11-timed.md).
- `--engine bdd` is faster and takes less memory where its sets of integers are large.
- A long counterexample with time comes sooner: one of 1,085 steps took 21 s, and takes 0.4 s.
- A step takes time linear in what its handler does. It was more with large maps and sets. [Proof](docs/design/po9-proof.md).
- The runtime runs a `for` in the order of the collection, as before. The spec now promises it.
- `examples/queue-worker` counts the tries for each job. The checker finds a violation in its component of 0.1.

### Fixed

**Checker**

- A proof on a port with a broker could be false: see the first table above.
- A proof could be false in a program with time and durations near the largest that the language takes, 2^47 ms (some 4,400 years): with eleven instants of that size, a violation was
  not found. The result of such a program is now `inconclusive`, with `limit.beyond_exact`.
- A proof could be false in a program with `new`, and a violation too: in the search a `new` could be equal to a value that the handler holds. All releases since 0.1.0 have the fault;
  a program is concerned only if a handler makes a `new`, and that value then meets one that came in by the same step: in a comparison, then or later, as keys of one map, set or port, or in a property.
  On a port with a broker, with `dup` and `dead_letter`, such a program could also end `viz check` with "internal error: the replay does not reproduce the violation".
- A proof could be false in a program with an enum value named as a member of JavaScript objects, such as `toString`: a comparison with it was always false.
- An external, or a timeline, named `toString`, `constructor` or `hasOwnProperty`, with no function of that name in your `externals` or `counters`: the function that every object
  has was asked, so a step could be taken on an answer that nobody gave. It is a `runtime_error` now, as for any other name.
- The false errors of the second table: such an enum value, `duration` fields, `now(D)` with no date elsewhere, and more than 12 externals.
- Some counterexamples ended in an internal error, "the counterexample cannot be replayed". They are now shown: with a pure external, or
  with entries of a map or a set that cannot be told apart.
- A start with decimals of ms, or in the last unit of the range of dates, is shown as the run has it.
- A result longer than the longest string of Node.js, some 540 million characters, ended in an internal error. It is printed.

**Commands**

- **An output that is cut has exit code 2 in every command**, and one line on stderr. When the reader closed the pipe before the end, as `head` does in
  `viz run --seed 1 --steps 1000 … | head`, `viz check` and `viz run` said nothing, and gave the code of their result: 0 for a proof that nobody could read.
  `viz gen` ended in a stack trace with 1, the code of a violation. The same holds for a file that takes no write, or only a part of one: when a disk became full,
  the file was cut, with the code of the result. What is still in the pipe when its reader closes is lost with no word. [Spec](docs/spec.md#checker-output)

**Generated code**

- A module with a timer that starts at a date and an offset, such as `start T at day_start(now(H)) + 16`, did not pass `tsc --strict`.

**Runtime and `serveHttp`**

- **A step that `viz check` proves could be refused with `queue_full`**, because the peer had answered before the message counted as settled.
  The runtime now follows what the peer must have taken. A step can still be refused so, in fewer cases
  ([docs/limitations.md](docs/limitations.md)). [Proof](docs/design/durable-l0.md).
- Two messages of one queue could arrive in the wrong order.
- An instance on a keyed port got slower with each conversation that had ended.
- `new` could give one value to two entities, where your `fresh` itself delivered a message to another entity. If you give `fresh`, look at its values again: that they never repeat is not
  enough, as none may be one that a peer sent before. A count alone (`#id-1`, `#id-2`, …) does not keep this.
  The runtime now refuses a step that gets a value that the instance holds already (`runtime.new_not_fresh`), where the two were one value before, or one that does not start with `#` (`runtime.not_opaque`). [Spec](docs/spec.md#generating-code-and-running-it)
- **A copy on a port with `dedup` could run its handler again**, once 64 newer messages had come to the port. The runtime kept the last 64 records of a port. It now keeps, while a
  conversation lives, each record that a copy within its `dup` and `reorder` budgets can need. What `viz check` proved of the component held all the same. What did not hold is that a
  message is handled once, and its sender got a second answer, with an id of its own. [Spec](docs/spec.md#keys-conversations-and-instances-01), [proof](docs/design/durable-l0.md).
- A pure external could be asked again.
- A timeline could take a step that the checker does not have, with counters near 2^53.
- A counter that moved back twice between two steps, each time within `back R max N`, was told as a breach. The runtime now counts the fewest moves that a fall needs. Once more than
  `max` were needed, each later fall is a breach too.
- An `async` function of the host that rejects no longer ends the process. A `retryDelay` or `timeout` over 2^31 - 1 ms works.
- The answer 413 could be lost, because the connection was closed too soon.
- A hook that is a method kept no `this`.

### Security

- **A client no longer sees an error text of the host.** 0.1.4 began this. In 0.2 it holds for all functions of the host, and the text of a
  violation is not sent either. The answer has the kind, the property and the code.
- A long decimal of an `ordered` type could hold the process. Its cost no longer grows with the square of its length.
- What the adapters write to standard error has its control characters escaped.

## [0.1.4] - 2026-12-30

**Update if you serve a component with `serveHttp`.** In all releases before this one the text of an error thrown by one of your own functions,
such as an external that cannot reach its database, went to the client in the 500 answer, with any password or address in it. A message whose step failed or was refused could also be lost,
though the sender tried again.

**Check your contract if you use `redeliver` or `dead_letter`.** `viz check` can say `proved` of a program with a violation on such a port, in
this release too, when its contract does not have the three properties that "Brokers" of the [spec](docs/spec.md#brokers-01) now lists. `Deliver` of
`std/broker.viz` has them.

### Fixed

- **`serveHttp` sent the text of the host's errors to the client.** An external that threw `connect ECONNREFUSED postgres://app:password@…`
  was answered with a 500 that had that text; so were the clock, a counter, `instanceKey`, `fresh`, `onViolation`, `onBreach` and `schedule`. The answer now says `the step
  failed`, and the text goes to standard error, in one line. An external that throws the runtime's `RuntimeError`, that has no implementation, that returns what is no boolean,
  or that answers in two ways under `checkPure`, and a `fresh` that throws an error, are still a `violation`; its `message` in the answer is `the step failed` too, and `onViolation` has the
  text (standard error, without `onViolation`). What the runtime itself says of a request, or of a violation of the component, keeps its text.
- **`serveHttp` answered 400 when a function of the host threw a `BadMessage`,** for example an external that delivers to another runtime. A peer that sends with
  `serveHttp` takes a 400 as the end of its message, so the message was lost, with no word to the host. It is a 500 now, and the
  peer tries again. **If your `onBreach` or `schedule` can throw a `BadMessage`:** the step is already kept there, so the peer's next try is now a second message to
  the component on a `provides` port without `dedup`. Any other error thrown there did this before too.
- **A message to a `requires` port was lost when its step failed or was refused.** Its `Message-Id` was kept all the same, so the peer's next try was `discarded` as
  a copy of a message that was never taken. Now the id is kept only with the step: the next try is taken, once. Where the step was kept and `onBreach` or
  `schedule` threw after it, the next try is a copy, as before. All releases since 0.1.0 have the fault.
- **A message to a `provides` port was lost when its step was refused, though the cause passed.** The 500 of a `violation` was kept for its `Idempotency-Key` and
  replayed to each next try. No answer of 500 is kept now: the next try is delivered. **What changes for you:** a step that is refused each time is
  tried, and told to `onViolation`, at each try of the sender (3 with `serveHttp`), where it was told once. So it is on a `requires` port, where the
  sender's `onLost` is then called; before, its second try was `discarded`, and nobody was told. Every other answer is replayed as before.
- **An error whose message is an object that JSON cannot write, thrown by `fresh`, left the request with no answer and ended the process.** It is
  answered as the others.

### Documentation

- The spec says where `proved` does not hold on a port with `redeliver` or `dead_letter`, and what to do. No verdict changes in this release.

## [0.1.3] - 2026-12-28

**Update if you rely on `proved`.** In all releases before this one `viz check` could say `proved` of a program with a violation, in three
cases: a port with a `reorder` budget; a message with a timeline value; and an external called inside `exists`, `all`, `count` or `sum`.
Check such programs again with this version. A program with none of the three keeps its verdict, its states and its transitions, but for the new limit
on the runs of one step, below.

### Fixed

- **`viz check` could say `proved` of a program with a violation, when an external is called inside `exists`, `all`, `count` or `sum`.** Each
  call is an event, and the calls come in the order of the entries of the map or set. The search explored every order of a `for`, but took an
  aggregate in the one order in which it stores the entries, sorted. So a property of the outcomes, such as `after ok(_) is true never
  non(_) is true`, could be broken by a run that was never looked at; in some programs the check ended in an internal error instead ("the
  replay does not reproduce the violation"). Now an aggregate whose body calls an external that a property names, `pure` or
  not, or makes a `new`, is explored in every order, as a `for` whose body does not commute, and `order` in a trace's `act` has its choices, in the
  order in which the handler runs the loops. A program is touched only with such an aggregate over a collection that can hold two
  entries; when no property names the external and the body makes no `new`, nothing sees the order, and the counts are what they were. Its verdict can change
  from `proved` to a violation, or a violation to a shorter one. **It costs time:** n entries have n! orders, times 2 for each
  call, inside one step, which `--max-states` does not count: with one call for each entry, 48 runs for three entries, 3,840 for
  five, 645,120 for seven (about a minute). A smaller `max` helps, or the answer kept in
  a field of the entry when it is put in, so that the aggregate calls nothing. A trace saved with an `order` for a `for` that runs
  after such an aggregate, or that contains one, needs the choices of the aggregate too, in their place. All releases since
  0.1.0 have the fault. The spec said that an aggregate has no side effect; it is corrected.
  **Not repaired here:** a few other programs with a map or a set, also with a plain `for` and no such aggregate, can still end in an internal
  error of the replay ("the replayed state at step 8 differs from the state found by the search", or "the counterexample cannot be
  replayed"). The search has then found a violation, which it cannot write out: it is never a `proved`. All releases since 0.1.0
  can do so; the 0.2 line has the repair.
- **A step with too many runs ends the search instead of holding it for hours.** One step (one action in one state) lists at most
  1,000,000 runs, each an order of the entries of its loops and aggregates with a result for each call, or `--max-states` when
  that is given and larger. Past it the result is `inconclusive`, and the reason names the action, and the violation when one was found and only its trace
  could not be rebuilt within the limit. A `for` whose body does
  not commute is bounded too: a program with a loop over ten entries, or
  over eight with a call each, that ended after many minutes may need a larger `--max-states`.
- **`viz check` could say `proved` of a program with a violation, on a port with a `reorder` budget.** Of the messages that may be taken before older
  ones, the search left out each whose text was that of any earlier one in its queue. With another message between the two, taking one or
  the other leaves the rest in another order: from `M N M N`, one leaves `M M N` and the other `M N M`. Runs were so not looked at, and a violation that only
  they reach was missed, or found later than its shortest run. Now a message is left out only when the one just before it is equal to it. A program is touched only with
  `reorder N`, a queue with three or more messages of which two equal ones stand apart, and such a run; `order none` was right, and
  so was every program without either form. A verdict can change from `proved` to a violation and from a violation to a shorter one, and `states` and
  `transitions` of such a program can change: with more of them, a search near `--max-states` can end `inconclusive`. `viz run` now accepts such a take in a trace, and `--seed` draws from the longer list. All releases since 0.1.0 have the fault.
- **`viz check` could say `proved` of a program whose reply the runtime rejects for its timeline value.** The runtime checks a value of a
  field `H[A..B]` when the message arrives, and rejects it when the counter has moved out of its window since it was sent. The
  model had no such delivery. It has one now for every message with a timeline value, as it has for an instant
  (`"late": true` in a trace). A program that needs a reply with a timeline value to arrive is no longer proved: the peer
  has no more to say after a rejected reply, so the check gives an `obligation` or a `deadlock`. Let the peer
  send a message without the value after the reply, and answer on that one (docs/spec.md, "Timelines").
  A program can also fail with `queue_full` now: a client that goes on after its rejected message, with an answer still on its way
  to it, can make the component send one more than the queue holds. The check looks at more states, so one near its limit of states can end
  `inconclusive`, and a program that failed before can show another violation first. Only programs with a timeline value in a message
  are touched. All releases since 0.1.0 have the fault.
- The runtime treats a message rejected for its timeline value as it treats one rejected for an instant or a date: on a `requires` port it keeps the id. A
  network copy of the message, or a retry with the same id, is `discarded`, as `viz check` has it. Before, the id was forgotten, and what came
  with it later could be taken, once the counter was back or for a value in the window then, also after a later message: a run that `viz check` did not have.
  Over HTTP the retry is a 200 with outcome `discarded`, where it was a 409, or a 200 with `received`: a sender that wants the message taken sends it with a new id. Only senders
  outside VIZ are concerned: a component cannot send a timeline value in 0.1. The `events` of such a rejection are empty now, as those of every other.
- The spec said that reordering changes no verdict. That is false: `queue_full`, `obligation` and `deadlock` can come from it alone (docs/spec.md, "Faults"). The
  checker already found them; the text and the test that asked for the contrary are corrected.
- The spec said that a copy that arrives before its original is the message, and the original becomes the copy. That is so only where the two can be told apart: on a `requires`
  port, and for the messages to the component on a `dedup` port. Elsewhere the original keeps its place in the queue, as the checker and the runtime have it. The text is corrected.

### Documentation

- The README of the npm package says what VIZ is for, and has a whole example, the answers of `viz check` and how to serve a component over HTTP.

## [0.1.2] - 2026-12-26

**Security: update if you use `serveHttp`.** One request could stop the server of 0.1.1, or keep it from answering anybody.
No verdict of `viz check` changes.

### Fixed

- **`serveHttp` took a request body of any size.** It kept the whole body in memory and then parsed it, before it
  looked at the message, so anybody who could reach the server could end the process or block it with one large
  request: 60 MB ended a process with a heap of 512 MB, and 480 MB kept one with Node's default heap from answering for
  more than two minutes. A body over 1 MiB (`MAX_BODY`) is now answered 413 as soon as that much has come: it is not kept
  or delivered, and the connection is closed (a client that is still sending may see that before the 413). If you cannot update, put a proxy with a limit on the body in front of the
  server. Tested by `test/http-body.ts`, with five mutations.

### Added

- The option `maxBody` of `serveHttp`: the largest request body, in bytes. **A host whose clients send bodies over
  1 MiB must set it**, or they are now answered 413.

## [0.1.1] - 2026-12-23

**Three false proofs of 0.1.0 are fixed: check again, with this version, what 0.1.0 proved** of a program that uses
`--engine bdd` with computed arguments of externals, that asks a pure external about a value that may be `none`, or that
applies a calendar function to a date very far from its range. Each is described below. The results of these programs
change, and of no other.

### Fixed

- **`viz check --engine bdd` could prove a program that fails.** Engine E4 did not check that an integer passed to an
  external is within the exact integers (2^53 - 1 in absolute value), as `viz run` and the default engine do. A program with `e(a + 1)`, `a` up to 9007199254740991, was `proved` with `--engine bdd`; it is now the violation
  `runtime_error`, as without the option. The same gap could name another failure than the default engine's, or stop
  with an internal error. **Check again, without `--engine` or with this version, any proof made with `--engine bdd` of
  a program that passes to an external a computed integer that can be beyond 2^53 - 1.** Tested at both ends of the
  exact integers by `test/e4.ts`, with seven mutations, and on random programs by
  `test/differential/run-e4.ts --edge`.
- **A pure external asked about `none` was asked again.** The checker forgot the answer about a variable that is not set
  after each step, so a second answer could differ from the first: `viz check` reported a violation that is not one of
  the program, ended in an internal error with time, or proved a goal that only two different answers reach. The answer
  now stays, in `viz run` and in the runtime too, which asks the host once. Tested by `test/externals.ts`, with two
  mutations.
- **A calendar function of a date the calendar does not cover could make a false proof.** `add_months`, `month_start` and
  `weekday` of an intermediate date far outside the calendar (`d + 100000000` days, for example) gave no number, and a
  comparison with it was silently false, so a program could be `proved`, or refuted, on a value that is no date. The
  calendar now has one domain for all four functions, from -271821-05-21 up to, not including, +275760-09-13, and any
  of them of a date outside it is a runtime error, in `viz check`, `viz run`, the runtime and the generated code. That
  includes calls that 0.1.0 answered rightly: `day_start`, and the others of a date at most 31 days before the domain
  or at the first instant after it. Tested at both ends of the calendar by `test/dates.ts`, with 12 mutations; the
  conformance case `calendar-domain` compares `viz run` with the generated code there.
- `viz gen` writes every literal of the generated module with `<`, `>`, U+2028 and U+2029 as escapes, so the
  module stays the same value wherever it is embedded (an HTML script, an engine before ES2019). The values are
  unchanged; a test reads 4,019 literals back and compares them.
- The release workflow: the Docker image of a version npm recorded no commit for is built from a commit given by
  hand, only if the package built there has the same files as npm's; the image's labels no longer need a branch at
  the checked-out commit, and the smoke test checks the revision label on each platform.

### Changed

- CodeRabbit reviews only the pull requests a maintainer labels `coderabbit`, and a pull request into a release
  branch needs that label (the check `selected by a maintainer`). A pull request into `main` must come from a
  release branch of this repository (the check `main takes release branches only`, which the rules of `main` already
  required but no workflow produced). Both checks run from the protected branch's copy of
  `.github/workflows/selected.yml`, so a pull request cannot change them.

## [0.1.0] - 2026-12-11

First public preview.

### Added

- The VIZ language: types (`int[lo..hi]`, `enum`, `opaque`, `bool`), contracts with protocols and queues,
  `idempotent` messages, services with ports, external predicates, properties, goals and faults, and
  components with variables and handlers.
- Property forms: `never`, `at_most`, `precedes`, `precedes each`, `after … never`, `per S:`,
  `after S until T:`, `after A respond B`, alternatives with `or`, and values bound between events.
- The checker: exhaustive state exploration with network loss and duplication, returning a proof, a
  counterexample, an inconclusive result that names the growing variables, or syntax and type errors.
- The `viz` command: `viz check <service.viz> <component.viz>`, `viz --help`, `viz --version`.
- `viz run`: runs a component one action at a time, replaying a trace (`--trace`, such as a counterexample
  of `viz check`) and then stopping with the enabled actions, or going on pseudo-randomly from a seed
  (`--seed`, `--steps`). Its output is the counterexample format, so it is again a valid trace.
- `viz gen`: writes a component as a TypeScript module (message types, an `Externals` interface, the
  service as data, one function per handler), for the runtime.
- The runtime, `vizlang/runtime`: one instance per entity, the protocol gate, discard of copies on
  `requires` ports, every property monitored at every event (a violating step is refused), messages in
  flight bounded by the contract's `queue`. The HTTP adapter, `vizlang/runtime/http`: one POST per message,
  `Idempotency-Key` on `provides` ports, `Message-Id` for copies, retries, and lost messages reported.
- A conformance suite: traces from the model's state graph, covering every protocol transition and handler
  branch, run through the generated code in the runtime (in process and over HTTP) and through `viz run`.
- Each step of a counterexample after the initial state has a new key, `act`: the action as data, which
  `viz run --trace` replays. No existing key changes.
- Documentation: language reference, getting-started guide and known limitations.
- Examples, each checked by the test suite.
- Keys, conversations and instances (0.1, F1 and F2; see "Keys, conversations and instances" in the spec):
  `key k: K` and `key exchange` in a contract; `max N` and `dedup` on a port; `component C for S per k: K`;
  `new`; `port[k]` in handlers, sends and properties; `port~Refused`; `for each k:` before a property;
  `first` before the first event of `precedes each`. Programs that use them are checked by a new search over
  the step function, with opaque values renamed so that fresh keys forever give a finite search.
  - New violation kind `too_many_conversations`; new delivery outcomes `refused` and `replayed`.
  - New `act` keys: `key` (the conversation's key, on a keyed port) and `watch` (the `for each` choices of a
    step). Keyed conversations show as `port[key]` in `protocol`, `in_flight` and events. Programs without
    the new forms give the same output as before, byte for byte.
  - Runtime: conversations per key, `max` with refusal, `dedup` records, exchange ids and stale replies,
    `new` (`fresh` option), instance keys (`instanceKey` option). HTTP: `Conversation-Key` both ways, 429
    for a refused opening.
  - Tests: a differential test of the keyed checker against a concrete explorer with 1, 2 and 3 instances
    (`test/differential/run-keyed.ts`), acceptance and unit tests (`test/keyed.ts`), keyed conformance cases.
- Time (0.1, F5; see "Time" in the spec): durations (`5s`, `24h`), `duration { … }` types, `time` (instants,
  `now`, `now ± D`), message fields `time[A..B]` checked at arrival, timers (`timer T`, `start T after D | at E`,
  `cancel T`, `on T { … }`), contract timeouts (`S after D ! M -> F`) on keyed contracts, the lag
  (`time { timer lag L }`), and the timed properties `respond … within`, `precedes each … within`,
  `after S for D:` and `at_most N … within`.
  - Two stored instants compared with each other (D2): zones are split on the comparisons' constants before the
    extrapolation (docs/design/at14-proof.md). Programs without such comparisons keep their counts.
  - The checker searches zones (DBMs), stored by inclusion (D3, decided for 0.1), and its counterexamples carry
    concrete instants, which `viz run` replays.
  - New `act` types `advance`, `timer` and `timeout`; `deliver` gains `times` and `late`. Steps of a program with
    time gain `now` and `timers`; instants show as `"@5000ms"`.
  - Runtime: options `clock`, `schedule`, `unschedule` and `onBreach`; methods `fire`, `timeout` and `tick`;
    `Delivery.breach` and `Delivery.reason`. HTTP adapter: `onError`, and `breach` in its responses. The
    generated module gains `timers`, and the handler context the time operations. The HTTP adapter fires timers
    with `setTimeout` by default.
  - Tests: `test/time.ts` (AT2, AT3, AT5), `test/differential/run-timed.ts` (the region-graph differential), a
    conformance case.
- Maps, sets and loops (0.1, F3; see "Maps, sets and loops" in the spec): `map K -> { f: T, … } max N` and
  `set K max N` variables; `m[k] = { … }`, `m[k].f = e`, `remove`, `add … to`, `remove … from`, `for x in c { … }`;
  `m[k].f`, `in`, `size`, `exists`, `all`, `count` and `sum … where`. Inserting into a full collection is the
  runtime error `capacity_exceeded`. The checker sorts the entries of a state's collections and explores every
  order of a loop whose body does not commute; `for each` properties work over keys stored in maps.
  - New `act` key `order`: the order a step's loops took.
  - Instants and timers in map entries: `time` fields, `timer` fields started with `start m[k].t after D` or
    `at E`, cancelled with `cancel m[k].t` and handled by `on m[k].t { … }`. Removing an entry cancels its timers;
    a new or replaced entry starts with them disarmed. A timer of an entry fires in a trace as
    `{"type": "timer", "timer": "m.t", "key": k}`; the runtime's `fire` and `Scheduled` take the entry's `key`.
  - The generated code keeps collections as lists, with the same operations as the interpreter
    (`mapPut`, `setAdd`, `collRemove`, `collKeys`, `entryOf`, `checkKey` and `checkField` in `vizlang/runtime`).
  - Tests: `test/collections.ts` (capacity, the order that violates, one order against every order, the overlap
    check of a booking service, `for each` over map keys), `test/differential/run-collections.ts`, a
    conformance case.
- Arithmetic (0.1, F4; see "Arithmetic" in the spec): `*`, `/` (truncating toward zero), `%` (the sign of the
  dividend), `min`, `max`, `abs` and `round_div(a, b, trunc|floor|ceil|half_up|half_even)`, on exact integers
  (intermediate values beyond 2^53 stay exact). Division by zero is a runtime error with its line. Integer
  literals and range bounds beyond 2^53 - 1 are rejected. `viz gen` uses plain numbers where the declared ranges
  bound the values within 2^53 - 1, and the exact helpers of `vizlang/runtime` elsewhere.
  - Tests: `test/arith.ts` (`round_div` against a rational reference in every mode, division by zero, range
    boundaries, values beyond 2^53) and the conformance case `arithmetic`.
- The clock of dates (0.1, F5b; see "The clock of dates" in the spec): `now(D)`, the unit of D at the step's instant;
  `start T at d` with d a date; a hidden ticker whose boundary step is urgent, so a step at midnight sees the new
  day; runs that start at any instant of the range; and the horizon at the end of the range, where runs stop
  without a deadlock. Several date types may have a clock: they read one instant, so a run lives where their
  ranges overlap and starts in any stretch between their boundaries. In the checker, `viz run`, the generated code and the runtime:
  now(D) comes from the runtime's clock, a timer at a date is scheduled at the first instant of its unit, and a
  step outside the ranges is refused with a violation of kind `outside_date_range` (500 over HTTP). A message field
  may take a window of units from today, `end: Day[1..366]`: a date outside it is rejected when the message
  arrives (`Delivery.reason` `"window"`, HTTP 409).
  - New JSON keys: `range` in a proof with a date clock; `start` on the first step of a trace and `today` (now(D) by
    type) on each step; a timer waiting for its date shows as `"at @…"`. `viz run` takes `start` from the trace's first step (or
    the `start` option) and refuses a trace that gives the checker's `begin` or `tick` actions.
  - Tests: `test/date-clock.ts` (the proration program of the design and its swapped formula, the boundary, timers
    at a date, the horizon, the cost formula, several clocks, what is rejected, field windows, the runtime) and the
    conformance case `date-clock` (two clocks in different offsets, a timer at a date and a field window, in process
    and over HTTP).
- Timelines (0.1, F6b; see "Timelines" in the spec): `type H = timeline [back R max N]`, an integer counter outside
  the service; `now(H)`, values set from `now(H) ± n`, copies and fields `H[A..B]`, compared with one integer offset on
  each side. The rules T1 to T4 of docs/design/f6b-proof.md, whose four lemmas were reviewed before the code. In
  `viz run` (actions `move`, delivery offsets `lines`). In `viz check`, an integer zone per timeline: moves forward
  by any amount and back by 1 to R within the budget, the split on the comparisons of two values, and the
  extrapolation with the cap M + r·R; a counterexample gets concrete moves and window offsets, solved as difference
  constraints along its steps, and `viz run` replays it. A timeline and `time` or a date clock in one program are not
  checked in 0.1; window bounds or offsets beyond 2^47 and more than 256 diagonal constants are inconclusive.
  In the runtime, `counters` gives each timeline's counter, read once per step; a move back beyond the budget is an
  assumption breach; a timeline value in a message is checked against its window from the step's reading. The
  generated code compares timeline values as whole numbers.
  - Tests: `test/timeline.ts` (the design's HTLC in `viz run`, the budget of moves back, windows, the type rules) and
    `test/timeline-zones.ts` (AT16: the checker against a concrete reference with and without a diagonal and moves
    back; the scaling counts and the three programs whose verdict changes with the scale; an HTLC-style program
    that `back 6 max 1` catches); the runtime's counter adapter in `test/timeline.ts`, and the conformance case
    `timeline` (moves forward and back, window ends, in process and over HTTP).
- Outcomes of external predicates in properties (0.1, F7; see "Outcomes of externals" in the spec): the event
  `p(args) is true` or `p(args) is false`, in the order of the handler among its sends, in any position of a
  property; and `B only if C`: in every step where B happens, a C came earlier in the same step, with the same values
  for the names both bind. `viz check`, `viz run`, the runtime and the generated code observe them alike.
  - Tests: `test/externals.ts` (the type rules; a release guarded by its check, the check after the effect, in an
    earlier step or on another resource; outcome events in `never`, `after … never` and `precedes each`; each
    against the reference explorer, every counterexample replayed by `viz run`), and the conformance case
    `externals`.
- Pure externals (0.1, F7; see "Pure externals" in the spec): `external pure p(…): bool` is one fixed function for
  the run. The state keeps each result (the memo) and answers a later call with the same arguments from it; an entry
  leaves when an opaque or ordered argument of it leaves the state. A trace marks such a call `"memo": true`, and
  `viz run` takes no result for it. The runtime keeps the results per instance, and `checkPure` calls each pure
  external twice to test the promise. The generated `Externals` interface marks the pure ones.
  - Tests: `test/externals.ts` (the memo across steps and within a step, with int and opaque arguments, an entry
    dropped once its argument left, a value renamed between its two calls; each against the reference explorer with
    values that never repeat and a memo never dropped (`neverReuse`), next to the same program without `pure`; the
    runtime's cache and `checkPure`), and the conformance case `externals` with a pure external.
- Brokers (0.1, F9; see "Brokers" in the spec): `std/broker.viz` with the contracts `Deliver` and `Publish`, shipped
  in the package; in `faults`, `redeliver on p` (the broker delivers again a message not acknowledged, the action
  `redeliver`) and `dead_letter N on p` (at the N-th Nack, the event `p~DeadLetter(fields)`).
- Durable services (0.1, F10): `service S durable { … }`; `viz check` adds `warnings` (an additive key) for each part
  of the profile (`dup` on every port, `dedup` on every `provides` port, `idempotent` on every `requires` contract)
  the service lacks.
  - Tests: `test/brokers.ts` (the type rules; AT10, `dead_letter 3` against handlers that Nack always, on failure,
    at most twice, and with `dead_letter 2`; the bound fields of `~DeadLetter`; a redelivery rejected while the
    component works, and one in flight past the Ack processed again; each against the reference explorer, every
    counterexample replayed by `viz run`; the warnings of `durable`), and the conformance case `broker`.
- Engine E4 (0.1, step 15; see "Engine E4" in the spec): `viz check --engine bdd` keeps the integers of a state as
  a set in BDDs (in-house, no dependency), for wide ranges such as `int[0..1000000000]`. It runs the step function
  with placeholders for the integers and the handlers over bit-vectors. Its counterexamples are concrete and
  replayed by `viz run`, and the result has `"engine": "bdd"`. The subset is the forms of 0.x without opaque values;
  other programs are refused.
  - Tests: `test/differential/run-e4.ts` (E4 against the default engine on random programs of `generate-ints.ts`:
    the same result, a failure at the same level, every counterexample replayed) and `test/e4.ts` (ranges of 10^9:
    a value in the middle, a sum of two messages, a running maximum proved, an accumulator that leaves its range and
    its guarded form; the refusals; the command line).
- Ordered values (0.1, F6; see "Ordered values" in the spec): `type T = ordered`, values of an infinite total
  order compared with `== != < <= > >=`, with no literals, arithmetic or range; map and set keys. The checker
  explores order patterns (rank renaming; the environment sends a present value or one in any gap), so a verdict
  holds for every infinite total order. Traces write a value as a number, or a decimal string beyond what a number
  holds. The runtime reads either on the wire and compares exactly; the generated code shares `ordLess` with the
  interpreter.
  - Tests: `test/ordered.ts` (exact decimals, stale reports and a monotonic counter with no range, two new values
    in one message, a set of stamps, what is rejected, the runtime beyond 2^53 and with exact decimals), each verdict
    compared with a reference that uses concrete integers re-spaced after every step (AT8); the conformance case
    `test/conformance/cases/ordered` (a negative, a decimal and a value beyond 2^53, in process and over HTTP).
- Integer dates (0.1, F5b, as data; see "Dates" in the spec): `type D = date G in @A .. @B zone ±HH:MM`, date
  literals `@2027-01-31[THH:MM[:SS[.mmm]]]`, `d ± n`, `d ± D` (a whole number of units), `d1 - d2`, comparisons and
  `== none`, and the calendar `add_months`, `month_start`, `day_start` and `weekday`. A date is a unit index inside;
  traces write it `"@2027-01-31"`, and the runtime's API and the HTTP adapter take and give `"2027-01-31"` in the
  type's offset, refusing a value out of range or off a unit (400). The clock of dates (`now(D)`, windows, timers at
  a date, the horizon) is not in this change.
  - New exports of `vizlang/runtime` for the generated code: `calendar`, `dateArg`.
  - Tests: `test/dates.ts` (the calendar table, literals, the wire and trace forms, ranges, none, what is rejected),
    the conformance case `dates`, and date fields in `test/conformance/adapter.ts`.
- Properties over amounts (0.1, F4; see "Amounts" under "Properties" in the spec): `[for each k:] always T1 cmp T2`,
  with terms `count(E) bound N`, `sum(E: x) bound N`, `first(E: x)`, `last(E: x)`, integers, `+`, `-` and a
  constant times a term. An amount outside its bound is a `property` violation whose detail contains
  `bound_exceeded: ` with the amount, its value and its range; in `viz run` and the runtime, `message` begins with it. Programs with `always` are checked by the
  search over the step function.
  - Tests: `test/always.ts` (AT7: a `sum` bound overrun, and a refund cap per key that a component checking all
    keys together breaks; `first` and `last`; what is rejected) and the conformance case `always`.
- Faults (0.1, F8; see "Faults" in the spec): `loss N on p, q` (on `requires` ports too), `loss any`,
  `dup N on p, q`, `reorder N [on p, q]`, and `order none` in a contract. A copy that arrives before its original,
  or outlives it, is the message. Programs that use them are checked by the search over the step function.
  - A proof states the fault budgets it holds for: new key `faults` in `proved` (`fault`, `budget`, `ports`,
    `text`), present only when the service declares a budget above 0.
  - New `act` key `index` on `deliver` and `env_receive`: a message taken out of order.
  - Tests: `test/faults.ts`; `test/differential/run-faults.ts` (the 0.x faults written with `on` give the 0.x
    checker's verdicts; the new faults against the concrete reference; reordering changes no verdict); a
    conformance case.
- A VS Code extension in `editors/vscode`: syntax highlighting for `.viz` files, syntax and type errors
  while typing, and the result of `viz check` in the editor, with the counterexample (built from source,
  not on the Marketplace).
- Examples of 0.1, each with a component that the checker proves and one with a realistic bug that it catches:
  `order-lease` (keys and instances), `charge-timeout` (time), `prorated-refund` (arithmetic), `guarded-release`
  (external predicates in properties), `queue-worker` (brokers) and `htlc-deadline` (timelines). All are listed in
  `test/examples/check-examples.ts`.
- The guide [A tour of 0.1](docs/guide/tour-0.1.md): one section per feature, each built on its example.
- A release workflow (`.github/workflows/release.yml`, [docs/releasing.md](docs/releasing.md)): the npm package
  through trusted publishing and a staged version approved by a maintainer, and the Docker Hub image built from
  the commit npm recorded. A pre-release goes to the dist-tag `next`, a maintenance release to `release-X.Y`, and
  `latest`, on npm and on Docker Hub, only to the newest stable version.

### Fixed

- Brokers: a redelivery is enabled only when nothing waits in the queue to the component and the broker has taken
  the component's replies, and it moves the broker's side of the protocol as a send does. Before, a broker could
  send a job twice (a redelivery and a new send) or redeliver while a refusal was in flight, so a correct worker
  hit `queue_full`.
- `dedup` with `redeliver`: the checker kept a message's record only while a copy was in the queue or was the
  client's last message, not while the broker could still redeliver it; a redelivered copy could then run the
  handler again. The record now also stays while the broker may redeliver its message, which is the last one
  delivered in the conversation until the component's Ack or the message's dead letter.
- The runtime's outgoing message ids and exchange keys carry a random prefix per start, so a restarted runtime does
  not repeat an id that a running peer has recorded (and would answer from its `dedup` record).
- The spec states the runtime's `dedup` rules: a copy is replayed from a record for the same port, conversation
  and id; at most 64 records per port, in memory; a late copy is still replayed, while a copy with a timeline value
  outside its window is rejected before its record is looked up.

- Anonymous types (`opaque` or `enum { … }` written directly on a field or variable) of the service and of
  the component could be the same type, so a component could compare or assign values across them. Every
  place that writes an anonymous type is now its own type; such programs are rejected with a type error.

[0.2.0]: https://github.com/VIZlang/viz/releases/tag/v0.2.0
[0.1.4]: https://github.com/VIZlang/viz/releases/tag/v0.1.4
[0.1.3]: https://github.com/VIZlang/viz/releases/tag/v0.1.3
[0.1.2]: https://github.com/VIZlang/viz/releases/tag/v0.1.2
[0.1.1]: https://github.com/VIZlang/viz/releases/tag/v0.1.1
[0.1.0]: https://github.com/VIZlang/viz/releases/tag/v0.1.0
