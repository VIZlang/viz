# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). During 0.x, minor versions may contain
breaking changes.

## [0.1.0] - Unreleased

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
- Documentation: language reference, getting-started guide, known limitations, and migration notes from
  the prototype checker.
- Examples, each checked by the test suite. (A regression gate over the benchmark, against the prototype's
  verdicts, was used during development; it comes to this repository with the benchmark.)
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

### Changed (from the research prototype)

- All text and JSON names are in English. See
  the migration notes from the prototype (not published in this repository).
- No result depends on the clock. The 60-second time limit (`maxMs`) is removed.
- The state limit is an explicit budget: `viz check --max-states N`, or `maxStates` in the library, with a
  fixed default of 10,000,000 states (was 500,000). When the search finds more states than the budget, the
  result is `inconclusive` with a new key, `max_states`, and a reason that says the budget was exhausted
  and how to raise it. A violation shown by the state whose successors pass the budget is still reported.
- `ms` is printed only with `viz check --timing` (library: `timing: true`). The default output is the same,
  byte for byte, on every run and every machine.
- The search is exact: the environment sends every value. The prototype sampled two opaque values and,
  for wide integer ranges, the lowest two values and the highest one. Opaque values, and integers that are
  only moved, stored and compared with `==` and `!=`, are renamed into a canonical form so the search stays
  finite; integers that are ordered or computed with are sent with every value of their range. The
  `abstractions` key is removed. On the 2,746 benchmark cases no verdict changed (see
  the development regression gate).
- Exit codes: 0 proved, 1 violation, 2 error (syntax or type error, unreadable file, usage), 3 inconclusive,
  4 internal error. Before, a violation, an error, an inconclusive result and a crash of the checker all
  exited 1. A crash now prints `{"result": "internal_error", "message"}` on stdout and the stack trace on
  stderr.
- Every step of a counterexample lists the variables in declaration order. The prototype listed them by
  name, except in the violating step.
- `viz check` rejects unknown options and invalid `--max-states` values with exit code 2.
- `viz` sets its exit code and lets the process end by itself instead of calling `process.exit()`, which on
  Node 26 could leave the process hanging after it had printed its result.
- The search keeps states as compact byte strings outside the JavaScript heap and rebuilds counterexamples by
  replay. On the largest benchmark cases it is about 5 times faster and uses about a third of the memory;
  verdicts, state and transition counts and counterexamples are unchanged.
- Library: `ComponentImpl` has two new methods, `variables()` and `declaration()`; the `check` options have
  `stats`, filled with internal counts of the search.

### Fixed

- Anonymous types (`opaque` or `enum { … }` written directly on a field or variable) of the service and of
  the component could be the same type, so a component could compare or assign values across them. Every
  place that writes an anonymous type is now its own type; such programs are rejected with a type error.

[0.1.0]: https://github.com/VIZlang/viz/releases/tag/v0.1.0
