# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). During 0.x, minor versions may contain
breaking changes.

## [Unreleased]

### Fixed

- `viz gen` writes every literal of the generated module with `<`, `>`, U+2028 and U+2029 as escapes, so the
  module stays the same value wherever it is embedded (an HTML script, an engine before ES2019). The values are
  unchanged; a test reads 4,019 literals back and compares them.
- The release workflow: the Docker image of a version npm recorded no commit for is built from a commit given by
  hand, only if the package built there has the same files as npm's; the image's labels no longer need a branch at
  the checked-out commit, and the smoke test checks the revision label on each platform.

### Changed

- **Breaking, the checker: the cap of 12 external calls is a bound of the search (D6, PO9, docs/design/po9-proof.md).**
  A handler run that needs a 13th external result is no longer a `runtime_error`:
  - the search cuts it, lists no other run of that action at that state, and goes on; a violation found elsewhere
    is reported as before, and otherwise the result is `inconclusive` (exit code 3) with `cut`, the first such run.
    A cut state is never a deadlock or an obligation, and neither a proof nor an unreachable goal is claimed past
    a cut. The same holds in the 0.1 search and in `--engine bdd`;
  - `viz run` and the runtime answer every call where the handler makes it, so a step runs its handler once,
    whatever its number of calls (an adapter's error, or a refused answer, ends the step as before);
  - `viz check` reports `external_call_bound`: for each handler that calls an external predicate, the most calls
    one run of it can make (exact; a decimal string above 2^53 - 1).
  - A counterexample whose trace needs more runs past a cut than the state budget to be rebuilt is `inconclusive`,
    and its reason names the violation found.
  - An adapter may deliver to another entity of the same runtime while it answers a call: the enclosing step keeps
    its own clock, order choices and fresh values.

  No program of the corpus met the cap: the whole suite gives the same verdict, field by field, at every check call.
- CodeRabbit reviews only the pull requests a maintainer labels `coderabbit`, and a pull request into a release
  branch needs that label (the check `selected by a maintainer`). A pull request into `main` must come from a
  release branch of this repository (the check `main takes release branches only`, which the rules of `main` already
  required but no workflow produced). Both checks run from the protected branch's copy of
  `.github/workflows/selected.yml`, so a pull request cannot change them. CodeRabbit's automatic reviews are on,
  filtered by that label: with them off, the label did not trigger a review reliably.
- **Breaking, the runtime: every breach exactly once (PO11, docs/design/po11-proof.md).** A breach of a monitored
  assumption reaches the host exactly once, whatever found it:
  - `tick` calls `onBreach`, whose third argument (the delivery) is now optional: `tick` and a step that threw
    have none.
  - `Delivery.breach` and `tick`'s `breach` list only what that call reports for the first time: a deadline passed
    beyond the lag once per arming (before, again on every later step and tick), the date ranges once per stretch
    outside them.
  - Leaving the date ranges is also a breach in a step (before, only in `tick`), and a pure external answering two
    ways under `checkPure` is also a breach (before, only a `runtime_error`); both steps are still refused.
  - A step that throws after it found breaches throws a `StepError` (new export) with the list and the thrown value
    as `cause`; before, those breaches were lost. With no breach, the thrown value leaves unchanged.
  - `tick` describes a late deadline as a step does (how far past it is).
  - The HTTP adapter puts the list of a step that threw in its response (`breach`), and passes on the breaches of
    the timers it fires itself: to `onBreach`, or else to `onError` (a `StepError` with no `cause`), or else to
    standard error; a timer's error still goes to `onError` or standard error.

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

[0.1.0]: https://github.com/VIZlang/viz/releases/tag/v0.1.0
