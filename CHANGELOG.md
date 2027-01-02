# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). During 0.x, minor versions may contain
breaking changes.

## [0.1.4] - 2027-01-02

**Update if you serve a component with `serveHttp`.** In all releases before this one the text of an error thrown by one of your own functions,
such as an external that cannot reach its database, went to the client in the 500 answer, with any password or address in it. A message whose step failed or was refused could also be lost,
though the sender tried again.

**Update if a port of yours has `dedup` and a `dup` budget.** In all releases before this one a copy that the network delivers late could run its handler again, once 64 newer messages had come to the port, in any conversation:
a payment could be made twice, say.

**Check again if a handler of yours makes a `new`.** In all releases before this one `viz check` could say `proved` of a program with a violation, or find a
violation that is none, when a handler compares a `new` with a value that it holds. Your program is concerned only if a handler makes a `new`, and
that value then meets one that came in by the same step (a field or the key of the message, or the key of a conversation that timed out): in a comparison, of that step or of a
later one; as keys of one map, set or port; or in a property. Check such programs again with this version. Any other program keeps its verdict, its states and its
transitions; a counterexample with a `new` can have other names.

**Check again if an enum value of yours is named `constructor`, `toString`, or as another member that every object of JavaScript has.** `viz check` could say
`proved` of a program with a violation that uses such a value.

**Check your contract if you use `redeliver` or `dead_letter`.** `viz check` can say `proved` of a program with a violation on such a port, in
this release too, when its contract does not have the three properties that "Brokers" of the [spec](docs/spec.md#brokers-01) now lists. `Deliver` of
`std/broker.viz` has them.

### Fixed

- **A copy on a port with `dedup` could run its handler again**, once 64 newer messages had come to the port, in any conversation. The runtime kept the last 64 records of a port, and the semantics keeps the record of a message while a copy of
  it can come. Now the runtime also keeps of each conversation that lives the newest `queue` + `dup` - 1 + `reorder` records, behind which no copy within the budgets comes. What `viz check` proved of the component held all the same; what did not hold is that a message is handled once, and its sender got
  a second answer. **What changes for you:** such a copy is answered with the replies of the first one. An instance keeps more records where a keyed port has many conversations at once: about 55 bytes each, and the replies. In a conversation that has closed, and under `order none`, a
  copy still runs again after 64 newer messages ([spec](docs/spec.md#keys-conversations-and-instances-01)). Tested by `test/dedup-records.ts`, with six mutations. All releases since 0.1.0 have the fault.
- **`new` could be equal to a value that the handler holds.** docs/spec.md says that it is a value never seen before, and the runtime makes a random
  one. The search and `viz run` took the smallest `#n` that is nowhere in the state while the handler runs. By then the message has left its
  queue, and a conversation whose timeout fires is closed, so `new` could be a field of the message (on a port that the component requires, and on one that it provides when the client has
  sent its next message already) or the key of the conversation. With `mine = new  if mine == v { … } else { … }` the search took
  the first branch, which the runtime never takes, and could miss the second. Now `new` avoids every value of the state *before* the step, and those
  made before in the same step; docs/design/0.1-language.md, Lemma 3, has the reason that this is right, in each step and over a whole run. The runtime, its modules and
  its default values are as they were. If you give values of your own (`fresh`), look at them again: that they never repeat is not enough, as none may be one that a
  peer sent before, and a count (`#id-1`, `#id-2`, …) does not keep this ([spec](docs/spec.md#generating-code-and-running-it)).
  Tested by `test/new-values.ts`, with four mutations, and by `test/differential/run-new.ts`, on random programs against a reference whose
  `new` never repeats and against the runtime with random values.
- **`viz check` could say `proved` of a program with a violation, when an enum value has the name of a member of `Object.prototype`:** `constructor`, `toString`,
  `toLocaleString`, `valueOf`, `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, or `__defineGetter__` and the like. The checker read the value as the function of that name, in the search, with `--engine bdd` and in `viz run`. The function is equal
  to no value, so the branch of `if x == constructor { … }` was never explored: a deadlock or a broken property behind it was not found. An assignment of such a value was a
  `runtime_error` that the program does not have. Now such a name is a name like any other. The code of `viz gen` always read it right. All releases since 0.1.0 have the fault.
- **A component variable or an enum value named `__proto__` is refused,** as a field of a map entry of that name already was. The enum value had the fault above, and the variable was
  left out of the state, so states that differ were taken for one. All releases since 0.1.0 accept both.
- **An external, or a timeline, of such a name that the host does not give is missing, as any other.** For `hasOwnProperty`, `toString` or `constructor`, with no function of that name in
  `externals` or `counters`, the runtime asked the function that every object has. `hasOwnProperty` answered `false`, and the step was taken on an answer that nobody gave.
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

[0.1.4]: https://github.com/VIZlang/viz/releases/tag/v0.1.4
[0.1.3]: https://github.com/VIZlang/viz/releases/tag/v0.1.3
[0.1.2]: https://github.com/VIZlang/viz/releases/tag/v0.1.2
[0.1.1]: https://github.com/VIZlang/viz/releases/tag/v0.1.1
[0.1.0]: https://github.com/VIZlang/viz/releases/tag/v0.1.0
