# PO11: every breach through `onBreach`, exactly once (the proof)

The proof gate of item 8 of the 0.2 design (docs/design/0.2-design.md, "Every breach through `onBreach`"). It
states the rule the runtime follows for breaches and shows that, under it, every breach of a monitored assumption
reaches `onBreach` exactly once, whatever fired the step. **Status: draft for review.** The code lands only after
this proof is reviewed.

## 1. What 0.1 does, and where it falls short

A breach is a monitored assumption found false: the proof of a verdict rests on the assumption, the world broke it,
and the run is no longer covered (the closed loop, in the 0.2 design). The runtime of 0.1 (`src/runtime/index.ts`)
found breaches in four places, and reported them in three ways:

| Source | Found in | Reported |
|---|---|---|
| a deadline (timer or timeout) passed beyond the lag | `passTime`, run by every step; `tick` | a step: `Delivery.breach` and `onBreach`. `tick`: its own result only |
| a timeline counter moved back beyond its budget | `observeLines`, run before a step | `Delivery.breach` and `onBreach` |
| the clock outside the ranges of the date clocks | `outsideDates`, before a step; `tick` | a step: a refusal (`violation`, kind `outside_date_range`). `tick`: its result's `breach` |
| a `pure` external answering two ways (with `checkPure`) | the external loop of `apply` | a refusal (`runtime_error`), not a breach |

Five defects follow, each found by reading the paths:

- **D1. `tick` does not call `onBreach`.** A host that only ticks never hears of a deadline passed beyond the lag.
- **D2. Repeats.** A deadline passed beyond the lag is found again on every later step and every `tick` until it
  fires, and reported each time; a refused step does not keep what it found, so the next one finds it again.
- **D3. Lost on an exception.** `observeLines` keeps the new counter readings in the instance at once (a refused
  step must not forget them). If the step then ends with an exception (the clock went back, the host fired a timer
  before it was due: a clock read again, lower; an internal error), the moves back it found are never reported, and
  never found again, since the readings are kept.
- **D4. One assumption, two kinds.** Leaving the date ranges is a breach in `tick` and a refusal in a step; a
  purity failure is a refusal only. The 0.2 design lists both as monitored assumptions.
- **D5. Two texts.** `tick` reports a deadline by its name only; a step adds how far past it is.

## 2. Definitions

**Monitors.** A monitor is a function of the instance's state and the inputs of a step attempt (the clock's
reading, the counters' readings, the externals' answers) that returns a set of *occurrences*. An occurrence is one
instance of an assumption being false, with an identity:

| Assumption | Occurrence identity |
|---|---|
| A1, lag: a deadline fires within the lag | (the deadline's name, its arming). An arming starts when the runtime gives the deadline a new generation (it is armed anew, or fired and re-armed) and ends when the deadline fires or is forgotten. |
| A2, timeline budget | (the timeline, the reading that moved it back). Every reading is a new event. |
| A3, date ranges | (the date clocks, the episode). An episode starts with the first observation outside the ranges and ends with the next observation inside them. |
| A5, tz rules (item 4, A-TZ1a of docs/design/item4-proof.md) | (the clock in a named zone, the episode; the clock and not its zone's name, so an episode goes on under a release that calls the zone by another name, splits the name or merges it with another: docs/design/item4-proof.md 5.8). The clocks of one name read the same host's data, so the episodes that start at one observation are one report, which names the zone. An episode starts with the first observation, inside the ranges, where the host's tz data gives the zone another offset than the pinned table, or has no data for it, and ends with the next observation that agrees. |
| A6, a client that leaves its contract (item 9, docs/design/item9-proof.md 6.5) | (the port, the conversation, the request id, `protocol`, `id_reuse` or, under `key fresh`, `key_reuse`). A retry of the request is the same occurrence. |
| A7, a sender outside the port's type (item 9) | the attempt: the host's answer for one request is one event. |
| A9, a request whose bound passes the end of the date ranges (item 9, rule RR-H) | (the port, the request, the episode). An episode starts with the first refusal of the port's request and ends with the next one whose bound ends inside the ranges. (A8, the service time, is item 9's M3.) |
| A4, purity (with `checkPure`) | (the external, its arguments, the attempt): each pair of calls that answers two ways is one event. A refused step keeps no result, so a retry calls the external again, and a new mismatch is a new event, as a new reading is for A2. |

**Entry points.** The calls that run a step or let time pass: `receive`, `fire`, `timeout` and `tick`. The HTTP
adapter's timers call `fire` and `timeout`, and its messages call `receive`, so they are covered by these four.
`settle` and `snapshot` read neither the clock nor the counters and run no monitor.

**Reported.** An occurrence is reported when it reaches the host through the one exit of its attempt: `onBreach`
called with a list that contains it, when the host set the hook; and in every case the attempt's own report, which
carries the same list: `Delivery.breach`, `tick`'s `breach`, or, when the attempt ends with an exception and the
list is not empty, a `StepError`: an error of the runtime's own class, which the runtime creates, so it can always
carry the list (`breach`) and the original thrown value (`cause`), whatever that value is (a primitive, a frozen
object). With an empty list the exception leaves unchanged, as in 0.1. A call of `onBreach` counts whatever the
hook then does, including throwing. `onBreach` is optional: without it, the theorem holds for the attempt's own
report alone, and with it, for both, which carry the same list.

**The HTTP adapter.** It reaches the runtime in two ways, and passes every report on:
- *A message* (`receive`, for a request). A `Delivery`'s `breach` is in the response body, as in 0.1. When
  `receive` throws a `StepError`, the response is the one its `cause` gets today (status 400 for a `BadMessage`,
  500 with `"outcome": "error"` otherwise), plus a `breach` field with the list, the same field as a `Delivery`'s.
  (A `BadMessage` is thrown before any monitor runs, so it never comes with a list; the rule covers it anyway.)
  Since 0.2 two things are left out of that answer, and only of it: what a pure external answered, where it gave two
  answers (the breach says that it did, and `onBreach` has the values); and the cause and the list of an error that a
  function of the host let through, which are not of this step (500, `"the step failed"`, and the host is told).
- *Its own timers* (`fire` and `timeout`, which the adapter calls itself). A non-empty `breach` of a `Delivery`,
  and the list of a `StepError`, go to the runtime's `onBreach` when the host set it (the runtime already called
  it), and otherwise to the adapter's `onError`, or to standard error when that is not set either. Independently,
  a timer that throws has its error (the `StepError`'s `cause`) passed to `onError`, or to standard error, as
  today, whether or not `onBreach` is set: the breach report never replaces the error report.

**PO11.** In every run of the runtime (any sequence of entry-point calls, including calls made from inside a hook,
and calls that end with an exception), every occurrence a monitor observes is reported exactly once.

## 3. The rule

Each instance keeps a **ledger**: the identities of the occurrences already reported. Every entry point follows
three steps:

1. **Observe and record, one occurrence at a time.** The attempt keeps a list `fresh`, empty at its start. As soon
   as a monitor observes an occurrence, before the next monitor runs and before any hook (`onViolation` included)
   is called: if the occurrence is not in the ledger, it is added to the ledger, in the instance itself, and to
   `fresh`. A monitor that commits something at once (the counters' readings) records its occurrences in the same
   motion, so nothing it found can be lost by a later throw.
2. **Nothing else writes `fresh`.** An exception at any point leaves the occurrences recorded so far in both.
3. **Report on every exit.** When the entry point ends (the step accepted, refused or discarded, `tick` done, or an
   exception on its way out), and after the step's state is committed when there is one, call
   `onBreach(entity, fresh, report)` once if `fresh` is not empty. This is a `finally`: no exit skips it.
   `Delivery.breach` and `tick`'s `breach` are copies of `fresh`.

The ledger forgets an identity only when its occurrence can no longer be observed:

- A1: when the arming ends (the runtime gives the deadline a new generation or forgets it, in the scheduling pass
  of `apply`).
- A2: never needed: the reading that moved the counter back is not read again, so its identity cannot recur. The
  ledger does not store A2 identities at all.
- A3: when an observation inside the ranges ends the episode.
- A5: when an observation where the host agrees ends the clock's episode (`Instance.tz` holds the clocks whose episode
  is going on, by their places in the instance's record of rules). An attempt outside the ranges observes nothing for
  A5, so it neither starts nor ends one.
- A4: never needed, as for A2: each mismatch is one event, not read again. The ledger does not store A4 identities.
- A6: when the record of the request id leaves the instance, with the id itself (`Instance.rr`, whose records are the
  ledger): a request answered from its record observes nothing, and an id that is no longer seen is a new request.
- A7: never needed, as for A4: the attempt ends before it reads the instance.
- A9: when a request of the same port and message arrives whose bound ends inside the ranges.

The same rule classifies D4: leaving the date ranges is an A3 breach in a step as in `tick`, and the step outside
them is still refused (the model does not cover it); a purity failure under `checkPure` is an A4 breach, and the
step is still refused. D5: every report of an occurrence uses one text, the step's (with how far past it is).

## 4. Lemma 1: an identity in the ledger is never observed again as a new occurrence

By cases on the assumption, an identity leaves the ledger only when its occurrence can no longer be observed
(section 3), so while it is in the ledger, an observation of it is the same occurrence:

- A1: an identity names one arming. While the arming lasts, every observation of the deadline past its lag is the
  same occurrence. A new arming has a new identity, since it starts with a new generation, which the runtime
  increments and never reuses.
- A2: each reading is observed once (`observeLines` keeps it in the instance before anything else can fail), so no
  identity recurs.
- A3: while the episode lasts, every observation outside the ranges belongs to it; one inside ends it, and a later
  one outside starts a new episode, a new identity.
- A5: the same, for each clock in a named zone: while the clock is in the ledger, an observation that differs belongs to
  the episode, whatever offset the host gives; one that agrees takes the clock out, and a later one that differs is a
  new identity.
- A4: each mismatch is observed once, in the attempt that made the two calls, so no identity recurs.
- A6: a `protocol` rejection commits the id's record, which answers every later arrival of the id before the protocol is
  looked at; a reuse marks the record, and a marked one reports no other.
- A7: each attempt observes the sender once, so no identity recurs.
- A9: as A3, for each port and request.

The lemma reads the ledger and the counters where the attempt left them, in the instance. The runtime of 0.1 never puts
an instance back to an earlier one, so that holds. The durable runtime does, after a unit it refuses whole: section 9
says what it keeps of that attempt, so that the cases A2, A3 and A5 stand, and how A1 and A4 stand without it.

## 5. Theorem: PO11 holds

**At most once.** An occurrence is reported only in `fresh`, and it enters `fresh` only together with the ledger,
in step 1, at the moment it is observed and before any hook runs. A later attempt (also one made from inside a hook, since the ledger is
already written) finds it in the ledger (Lemma 1) and leaves it out of its own `fresh`.

**At least once.** Take an observed occurrence `o`. Either `o` was in the ledger, so it entered it in an earlier
attempt's step 2 and that attempt's step 3 reported it; or `o` is in this attempt's `fresh`, and step 3 reports it
on every exit, since it is a `finally`. Invariant: every identity in the ledger was reported, or is in the `fresh`
of an attempt still running, which reports it before it returns or throws. It holds initially (empty ledger), step
1 keeps it (what it adds to the ledger it adds to `fresh` in the same motion, before anything can throw), and step 3
restores the first case. A hook that throws (`onViolation` in `passTime`, for instance) ends the attempt through
the same `finally`, with every occurrence recorded before it.

**Whatever fired the step.** The four entry points follow the same three steps, and the HTTP adapter reaches the
runtime only through them (section 2), so the theorem holds for a message, for `tick`, and for a timer that the
adapter fires.

**Outside the proof.** The host process ending between step 2 and step 3 loses the report: the runtime of 0.1 keeps
its state in memory, and that state is lost with it. The durable runtime (item 1) must commit the ledger and the
pending `fresh` with the step, so that a restart reports what was pending; that is part of PO1's obligation, not
this one.

## 6. Changes this brings (O5: approved by the owner on 2026-12-11)

- `tick` calls `onBreach` (D1).
- `Delivery.breach` and `tick`'s `breach` list only the occurrences that call reports for the first time; a host
  that counted repeats sees each occurrence once (D2).
- A step that ends with an exception still reports what it found first (D3).
- Leaving the date ranges is also reported as a breach in a step, and a purity failure under `checkPure` is also a
  breach (D4); the refusals stay as they are.
- `tick` reports a deadline with the step's text (D5).

The spec's paragraph on the runtime (it says `tick` "does not call `onBreach`") changes with the code.

## 7. What the tests check

PO11's test obligation is a test per breach kind and per path:

- Every assumption (A1 to A5) on every path that runs its monitor (`receive`, `fire`, `timeout`, `tick`, a timer the
  HTTP adapter fires; a tick reads no counter and calls no external, so it runs no monitor of A2 or A4): `onBreach` is
  called once per occurrence, and the same occurrence observed again on later steps and ticks is not reported again.
  (The tests are `test/breach.ts`, and `test/zones-runtime.ts` for A5. A firing that observes nothing, of a timer or of a
  timeout, is a mutation of each.)
- The exception paths: a timeline move back found by a step that then throws (the clock goes back; a timer fired
  before it was due; an `onViolation` hook that throws) is reported once, in `onBreach` and in the exception's
  `breach` field.
- Without `onBreach`: each occurrence appears once across the attempts' own reports, also when the attempt throws a
  primitive or a frozen object (the `StepError` carries it), and for a timer the adapter fires (`onError`, or
  standard error).
- The HTTP adapter: a request whose `receive` throws a `StepError` gets the status its `cause` gets today and the
  same `breach` field as a `Delivery`'s response; a timer that finds a breach and then throws reports the breach
  (to `onBreach` when set) and, in every case, its error to `onError` or standard error.
- A purity mismatch, then a retry that mismatches again: two occurrences, each reported once.
- A hook that calls the runtime again, and a hook that throws: each occurrence is still reported once.
- A new arming of the same deadline, and a new episode outside the ranges or of another host's tz data, are reported
  again (new occurrences); each entity, and each zone, has episodes of its own.
- Mutations that must fail the tests: the ledger removed (repeats), the `finally` removed (lost reports), the
  ledger written after the hook (a re-entrant repeat).

## 8. For the reviewer

1. Check the A1 identity against the scheduling pass of `apply`: every point where a deadline gets a new handle
   gives it a new generation, also for a timer armed for an absolute date and for a contract timeout, whose
   deadline is the earliest of its list.
2. Check that the units of a date clock (the invariants marked `tick`, with bound 0) cannot be found past after
   `syncDates`, so they never appear as A1 occurrences.
3. Check that no entry point other than the four runs a monitor.

## 9. PO11 restated for the durable runtime (Q11 of durable-proof.md, milestones M4b-1 and M4b-2)

The theorem of section 5 is about a run of the process. The durable runtime (item 1 of 0.2,
`packages/vizlang/src/runtime/durable/`) outlives a process, and a hook that is not part of the store's transaction
cannot be called exactly once across a crash: the process can end after `onBreach` returned and before anything
records that it did (durable-proof.md OP-3). Following the owner's decision Q11, PO11 becomes, for the durable
runtime:

**PO11 (durable).** Within a run of the process, every occurrence a monitor observes is reported exactly once, as in
section 5. Across a crash, every occurrence recorded by a commit is reported at least once, and every report of it
through `onBreach` carries the same id (its fourth argument), so that a host can drop repeats. The id is the key of
the commit that recorded the occurrence, except in the two cases below where that commit records no step and the id
is derived from what was found, the same at every attempt that finds it again.

**Why it holds.** A step's breaches are written in the payload with its commit (3.2: `breaches`, each with the
commit's key), and reported after the check that follows the commit (STEP line 13). A step that is refused (a
violation, a deferral, a step that threw) commits too when its monitors recorded something: an observation commit
(Q17) with the monitors' ledgers after the step and its breaches, so the same rule holds for it, and its sender's
retry does not observe the same occurrence again. The timers of the commit are armed before the report,
and the work after a commit is under one rule.

*Rule H (a host error during the work after a commit).* The work after a commit (the acknowledgement, the timers,
the reports, the hand-offs of every queue of the instance, the settlements that waited for its window; at the
restart, the reports, the timers and the publishers of every instance) is done whole, whatever a host callback
throws (an `ack`, a `schedule`, an `onBreach`, an `onStoreBreach` at the restart, a `transport`, an `onUnknown`).
The first host error is kept and thrown once the work is done. When the commit recorded breaches (a nonempty list)
and there is no `onBreach`, it is thrown as a `StepError` with those breaches and the id of the commit that recorded
them (`id`, the one a later run reports them with), its cause the host's error, so the breaches are not lost to the
caller and the host can match the two reports; after a commit with no breach, or with `onBreach` set, the host's
error is thrown unchanged. A step that threw its own `StepError` keeps it as the error thrown, and the first host
error of its report (an `onBreach` that threw) goes with it as its `hookError` (`hookFailed`), as in 0.1, or, when the
entry met several, all of them as one `SeveralErrors`, so the HTTP adapter reports each for a timer. An entry that ends with another error (a message its
port does not have, a request of a stale run, the store's, the first of several of the host) keeps it too, and every other error the entry met
is its `hostError`: one place, the entry's end, reads them once and puts them together, so none is lost (a notice when
the error thrown cannot hold them; the error of an `onOwed` or an `onNotice` is no error of the entry, and is written to standard error; durable-proof.md 3.9).
Only the run's own lifecycle errors cut the work: its stop (its flag set), and a store breach it found on the instance
of the work (at the restart, the work on that instance only); a store breach of another instance, or a peer's stop or
store breach, thrown through a callback or a transport, is a host error. A transport that throws before it answered
leaves the unit `unknown` (in flight, handed again at the next wake). (A step the 0.1 runtime refused by throwing hands
nothing of its own, its state being the one before: its error is its answer; the publishers run at the next entry, or at
its own end when the instance was owed something, rule O of durable-proof.md 3.9; a `StepError` it threw whose breaches
its observation commit recorded carries that commit's `id`, also when some of them were recorded before (a retry of a
unit refused whole that finds an occurrence an earlier attempt recorded and a new one: the id of the report this attempt
makes); one whose breaches were all recorded before carries the id its first one was recorded under, and one some breach
of which was not committed has none. Its `ids` (the owner's decision) is the exact record: the id each breach was
recorded under, index for index with `breach`, each matched to its record by its occurrence's identity (the one `sift`
judges), never by its text, which two occurrences may share, every one defined (a refused step commits its new breaches
before it throws, and the others were recorded before it; undefined is the 0.1 runtime's), which every gate checks of
every `StepError` a durable runtime throws; `id` stays for compatibility.) The runtime keeps each piece of work's errors
in one place (`HostErrors`, with `guard`, `guardSteps` and `rethrow` in
`packages/vizlang/src/runtime/durable/index.ts`).

*The rule of one report (the HTTP adapter's durable mode, option (a)).* Every breach goes to the runtime's
`onBreach`: the host's, or, when the host gives none, the adapter's own (`breachToStderr` in
`packages/vizlang/src/runtime/http.ts`), which writes it to standard error with its id. So every breach a commit
records is reported and marked reported, none stays pending in the payload for a later run, and none goes to
`onError` as well: `onError` gets a timer's own errors (a step that threw, the cause of its `StepError`, an
`onBreach` that threw, as rule H keeps it) and, without `onViolation`, its refusal. Only a report through `onBreach`
carries an id: a `Delivery`'s `breach`, `tick().breach` and the breach fields of an HTTP answer carry none, and an
in-process caller finds the id of a returned answer with `commitOf`. Its gate is `http`, on both stores
(`http-timer-breach-dropped`, `http-timer-breach-no-id`, `http-timer-delivery-no-id` and
`http-steperror-one-report` each fail it).

*Rule S (the shutdown of the HTTP adapter).* A restart that fails, a server that cannot listen and `close` all end
the adapter through one function (`quiesce` in `packages/vizlang/src/runtime/http.ts`): it marks the adapter
closed, so that nothing more is armed, sent or settled (a try not yet written is stopped at its socket, an answer
that comes after it settles nothing, a timer's callback dispatches nothing), cuts every pause between tries,
cancels every try in flight (its request destroyed, its deadline cleared) and clears every timer and wake.

A `tick` that finds a breach commits it too (an observation commit),
also on an entity with no stored instance, so its next tick does not report the same episode again. The
restart reports every breach of the payload with its id before it acts on the instance, and records the id as
reported by this run (under rule H). The next commit of the instance writes only the breaches this run has not reported. So a crash
at any point between the commit and the next commit leaves the breach in the payload, and the next run reports it
again, with the same id; within one run, the set of reported ids keeps a breach from being reported twice. Only a
report through `onBreach` marks a breach reported, at the restart, a step, a tick or a settlement alike: a run
without the hook leaves the breaches it commits, and those of the payload, pending (a delivery the caller gets may
never reach the host: a `schedule` or an acknowledgement that throws), so a later run that has `onBreach` reports
them. The gate is `f3` in `test/durable-runtime.ts`, on the reference store and on the storage engine: a crash
between the commit and the report (χ6), a crash after the report with no commit since, a commit that ends the
repeats, a `schedule` or an `onBreach` that throws (at a step, and at the restart), a run without `onBreach` (its restart, and its own steps), and a
first tick outside the date ranges; its mutations (`f3-restart-silent`, `f3-new-id`, `f3-kept-reported`,
`f3-schedule-cuts`, `f3-restart-drops-unreported`, `f3-report-marks-silent`, `f3-report-cuts`,
`f3-first-tick-uncommitted`, `restart-report-cuts`, `restart-schedule-cuts`, `restart-error-swallowed`,
`deferred-error-loses-breach`, `publisher-error-loses-breach`, `restart-transport-cuts`) each fail it; rule H's
other mutations (`pump-queue-cuts`, `steperror-no-id`, `peer-stop-lifecycle`, `peer-breach-lifecycle`,
`unknown-error-replaces-transport`, `drain-settlement-cuts`, `transport-throw-wedges`, `steperror-hook-dropped`) fail `scenario` or `http`, and
rule S's (`http-close-leaves-tries`, `http-answer-after-close`, `http-no-peer-after-close`, `http-listen-leaves-timers`,
`http-listen-throw-leaves-timers`, `http-pause-not-cut`) fail `http`.

**The two cases where the commit records no step (M4b-2).**
- *A unit refused whole* (3.7: a member is deferred, or its step is refused or throws). Nothing of the unit is
  committed, but its attempt observed the world: the clock, the host's tz data, the counters. Solution (i), one rule
  of what is kept, of occurrence identity and of absorption:
  - *What is kept.* The observation commit of a refused unit holds the instance before the unit with what the attempt
    observed (`Runtime.observed`): the ledgers of A3 and A5 (whether an episode is going on, and for which clocks), the
    counters' readings with the moves back they spent and the origin (A2), and the counts of the observations (below).
    So every attempt leaves these ledgers as the sequence of its observations does, whether its step is taken, refused
    alone or refused in a unit, and Lemma 1's cases A2, A3 and A5 hold in the durable runtime as they stand. A refused
    unit commits when they changed, or when it found an occurrence of theirs (an episode begun and ended inside it
    leaves the ledgers as they were); on an entity with no stored instance it stores the initial one with them.
    That one is the entity's (with the key of a `per` component), and its instant is the clock's reading when the attempt
    made it, before any member of the unit. A later instant would be something the unit did: the time that a member taken
    passed is dropped with it, as on a stored instance, which keeps the instant it had before the unit; with it kept, an
    entry at an instant before that member's would be refused, the clock gone back from an instant of a step that was
    never committed. An entry before the reading that made the instance is refused: the clock did go back
    (durable-proof.md 1.3). (A refused step alone keeps the instance its attempt leaves, whose instant is the step's when
    time passed in it.) None of this is a part of the unit: a refused step alone keeps the same ledgers (Q17), it binds
    nothing of the model (durable-proof.md 4.6, case 8; the counters move by themselves there), and no step of the unit, no
    input, output, timer or variable is in it.
  - *Why the ledgers and not an identity alone.* Take an episode that a refused unit found, and drop its ledger. Then a
    later attempt that finds the clock (or the host) still so has to give the episode the same identity, and one that
    finds it so again after an observation that ended the episode another. The two differ only in the observation
    between them, and when a second refused unit made that one, nothing committed tells them apart. So no identity
    computed from the instance before the unit is right for both; the end of an episode has to be committed. Numbering
    the observations, as this rule first did for a refused unit with its counts dropped, was wrong for one refused unit
    too: with the clock read once by each member, an episode begun at the third observation of a refused unit was number
    3 there and number 1 for the step after it (reported twice); and after two observations inside the ranges,
    committed, a new episode was number 3 and taken for the recorded one (never reported). A move back read by the
    unit's second member did the same for A2, and a reading a refused unit forgot hid a move back from it.
  - *Identity.* An occurrence is identified by its monitor, what it found and its place in the committed history.
    The monitors that number their observations (A2 the timelines' counters, A3 the clock against the ranges of the
    date clocks, A5 the host's tz data against the pinned rules) each have their own count in the instance
    (`Instance.obs`), which moves only when that monitor observes; their occurrence is placed by the number of the
    observation that found it (A2: with the timeline and the readings it moved between; A3: nothing more; A5: with the
    zone). Each attempt that finds one commits its count, so no two occurrences have one number, and the id derived from
    it (below) is of one occurrence. A9 (a request refused at the end of the range
    of dates) has a count of its own, moved when a request of a port with request clauses is held against the end, and
    its identity has the port, the request and that number. A6 (a client that left its contract) is placed by the
    record of the request: the port, the conversation of the record, the request's id and the kind. A7 (a sender that is
    no value of its type), found before the instance is read, has none, as A4. (The durable runtime refuses the programs
    of A6 to A9 until item 9's M3, which adds A9's count to what a refused unit's commit keeps, below.) A1 (the lags)
    places its occurrence by the deadline's arming:
    the deadline and its handle, with the name of its generations and the generation the runtime gave it (`arming`;
    a timer's, an entry timer's, a timeout's; the end of a date unit is its own), which moves only when the deadline
    is armed again or forgotten, never by an observation: a retry of a refused unit whose clock moved on, finding the
    lag on another member's step than its first attempt did, identifies it the same. A4, whose identity is its
    attempt, is always new. The 0.1 runtime gives the identities before `onBreach`
    (`onOccurrences`; one that throws neither skips the report nor replaces the step's error, and with an `onBreach`
    that throws too, both are made and the first error is the one thrown, rule H).
  - *A1 needs no more.* The timers, their generations and the lag ledger are the unit's own when it armed them, so they
    are dropped with it, and a retry finds a deadline the instance before the unit holds past its lag again: the same
    arming, the same identity, known (below). An arming made inside a refused unit is dropped, and its generation is
    used again by the next one. The two have the same identity only with the same handle. A handle is never before its
    arming: a timer's is the instant it is due, or the arming's when that has passed, and a timeout's is the arming's.
    The lag of the dropped one was found after its handle, so while the clock does not go back (durable-proof.md 1.3), an
    arming made after that has a later handle: another occurrence, with another identity. (A clock set back so that the
    same timer is armed for the same millisecond gives the same deadline, and it is reported as one.)
  - *The responses reported late.* When time passes in a step, a response of a timed property owed beyond its bound is a
    violation, not a breach: it goes to `onViolation`, once, by a ledger of its own, `late`, whose entry is the property
    and the instant h of the trigger. An instance owes at most one response of each property at a time (the oldest
    trigger without one, `Semantics.alarms`). The rule of the ledger, in the 0.1 runtime and in the durable one:
    - an entry means that `onViolation` was called with the response. When time passes in a step, each response owed
      beyond its bound whose entry is not in the ledger is taken in turn: the hook is read then, and, when it is there,
      the entry is added and the hook called. It is read at each response, not once a step: a host may take it away from
      the call for the one before (a hook that serves once), and what is no longer there is not called. Then, as in a
      run without the hook, no entry is added, since nothing was reported, and the next step or run that has it reports
      the response while it is owed. A hook that throws was called, so its response is reported, as a call of `onBreach`
      counts whatever the hook then does (section 2): the entry stays, the step ends with the hook's error and is not
      taken, and the next one finds the entry;
    - a step taken, and a tick, drop the entries of what the instance then no longer owes;
    - a tick returns the responses owed beyond their bound to its caller, each time; it does not call `onViolation`, and
      adds no entry. Inside the ranges of the date clocks, one at a clock that went back is refused before any monitor
      looks, so it finds and changes nothing (durable-proof.md 3.7);
    - outside the ranges of the date clocks no time passes in the instance, so the reading is not compared with its
      instant, also when it is before the ranges and below that instant: the clock is observed (A3), a step is refused
      there as `outside_date_range`, and neither it nor a tick reports a response, adds an entry or drops one. The next
      step inside the ranges, if there is one, finds the response;
    - the commit of a refused unit holds the entries of what the instance before the unit owes, of those that were in its
      ledger and those that the attempt reported, also the ones that a later member of the unit dropped (the unit
      answered, say). It commits when that differs from the ledger before, whatever else the attempt observed.

    **Lemma (late responses).** While the clock does not go back (durable-proof.md 1.3): (a) once a commit has followed
    the report of the late response (p, h) that the instance before the attempt owes, no later attempt reports it, in
    this run or in a later one; (b) no entry that this rule wrote hides a response that was not reported, also when some
    of the runs over the store have no `onViolation`; (c) the ledger that a
    commit leaves has at most one entry for each `respond … within` property of the service.

    *Proof.* First, an entry (p, h) is added at an instant t with t − h > the bound of p, which is at least 0, so h < t.
    A trigger that comes after the report has an instant of at least t, so it has another entry: once the response to
    the trigger at h is no longer owed, nothing owes (p, h) again. (a) While the instances committed owe (p, h), each
    keeps the entry: a step refused alone changes neither the state nor an entry, a step taken and a tick keep the
    entries of what is owed, and a refused unit's commit keeps it by its rule. Every attempt starts from the committed
    instance, in a later run too, so it finds the entry. When a commit no longer owes (p, h), nothing after it does, by
    the first remark. (b) An entry is added only
    with the call of `onViolation` that reports it, so an entry the ledger holds was reported (a call that throws is
    made: rule H). If the response it would hide is of the same trigger, that
    one was reported. If it is of another trigger with the same property and the same instant h, the clock stood still between
    the two, and the first was answered at h; the entry was added at t > h, by the first remark after both, for the one owed
    then. In an attempt of a unit the one owed then may be the second trigger, made inside the unit, while the
    instance before the unit owes the first: the property, the bound and the instant are the same, so the first was past
    its bound at t too, and the report, which names nothing else, says so. (c) What a step taken, a tick and a refused unit
    leave is owed, and `alarms` gives one response for each such property; a step refused alone adds only what its instance
    owes, and a settlement changes neither. ∎

    *A host without `onViolation`* gets no report of a late response from a step: `tick` returns it to who asks, and
    nothing else says it. The other rule, an entry with no report, would let a run started without the hook silence the
    next one that has it, for good. This one costs a run without the hook nothing (it reads no response). A later run
    that has the hook reports the response if it is still owed; one answered before is reported by no run, as the host
    chose. A payload written before this rule by a run without the hook may hold the entry of a response that is still
    owed and was never reported: nothing in it tells that entry from a reported one, so it hides that one response,
    until it is answered.

    So the ledger is bounded by the program, not by the length of the run. The clock standing still needs nothing more:
    two triggers of one property at one instant are one entry, and at most one of them is still owed when the time
    reaches the bound. The entry of a trigger inside a refused unit is dropped with it, unless the instance before owes a
    response of the same property and instant. A payload written before this rule may hold entries of responses answered
    long ago: by the first remark they hide nothing, and the first step taken, tick or refused unit drops them, by a
    commit. A crash between the report and the commit lets the next run
    report it again, as every report made before its commit: `onViolation` gives no id.
  - *Absorption.* An occurrence recorded is kept in the payload (`known`: each identity with its id) until the
    committed instance has passed its place (`Runtime.absorbed`, applied at every commit by `unabsorbed`): for A2, A3,
    A5 and A9, its monitor's count has reached its number, which the commit that records it does; for A6, the record of
    the request holds it (the refusal by the protocol, or the mark that its id was used again); for A1, the instance no
    longer holds the arming (its deadline at that handle and generation: armed again, fired or forgotten), or its lag
    ledger holds it. No later attempt from that instance finds it again. So `known` holds only deadlines past their lag
    that a refused unit found and the instance still has armed. A payload written before the counts has none, and its
    instance counts from 0. (A payload written while a refused unit's observations were dropped may know an occurrence
    of A2, A3 or A5 whose episode its instance does not hold: it is dropped when the count passes its number. Until
    then that episode, if it goes on, may be reported once more, under another id, and a new one that gets its number is
    taken for it, as before. No version that writes such a payload was released.)

  The
  observation commit records the occurrences with their identities (`occ`) and the id derived from them (`o-…`, from
  the instance and the sorted identities); a retry records and reports only the occurrences not already recorded
  (pending in the payload, or reported by this run), so each is reported once within a run, and at least once across
  a crash with the same id, which the retries' `StepError`s carry (a retry whose occurrences were all recorded before
  records none, and commits only when what it observed changed a ledger or a reading; its `StepError` carries the id
  they were recorded under, its first one's when they were recorded under several; a retry that also finds a new one carries the id of its own commit, the one its report has;
  its `ids` give each breach's own record). The one rule of this (`sift`)
  holds on every path that records or reports occurrences, not only a retry of the unit: a tick, or a refused or
  taken step, after the refused unit starts from the same timers and finds the same deadline past its lag
  again, and records and reports it no more (a refused step's `StepError` carrying the id it was
  recorded under). By the absorption rule, the occurrences recorded are known after their report has left the pending
  breaches, also to a later run.
  What `known` holds is bounded by the deadlines armed in the instance.
  The run's memory of the occurrences it reported follows the same rule: each commit forgets those its
  committed instance has absorbed (`Runtime.absorbed`), so it is bounded as `known` is.
- *What the runtime itself finds about a request, before any step*: a retry whose commit left the response horizon
  (Q10), a unit some of whose messages were taken before, or a copy whose `dedup` record left the retention while its
  id is kept (Q10); and, about a unit the runtime hands, not a request, its copies beyond the port's `dup` budget
  (durable-op6.md 11.5), whose count is committed all the same; within a unit, a member whose record an earlier member
  of the same unit dropped (an id repeated in the unit) is found before it runs, and the unit stops there and is refused
  whole (what its earlier members' monitors found is committed as for any unit refused whole, with its id from its
  occurrences, then the finding, and both are reported in that order; the `StepError` carries the finding). These are
  not occurrences of a step's monitors, and the request is not run. Solution (ii): the finding is committed in an
  observation commit that changes no state, with a deterministic id (`f-…`, from the instance, the port, the
  conversation, the sorted message ids and the kind of finding, no generation; of a unit handed, in the place of the ids,
  its name, made of its commit and its queue (a hash of it, with the store's id), which whatever a lazy receipt leaves of it keeps, and a replay's copy, with the
  same message ids, does not have: durable-op6.md 11.5, "A unit's name"), unless it is pending in the payload
  already or this run has reported it; it is reported with that id, and the request is refused with a `StepError` that
  carries it. So it is reported once within a run, at least once across a crash, and never twice under different ids,
  whichever run or request finds it.

Their gates are `f3` (a unit refused whole, retried within a run and after a crash before its report, and followed
by a tick, a refused step and a taken step at the same clock; for A2, A3 and A5, an episode or a move back that begins,
or ends, on a later member of a refused unit, its end or the next one seen by a step, a tick, another refused unit or a
later run, also on a new entity; the instance its commit holds, compared field by field with the one before the unit
and with the attempt's, by a list that a new field has to join, over attempts that change every field; a response owed past its bound, reported once
over the retries of a refused unit, in a run and in the next one, one of a trigger inside the unit, one that the unit
answers, and a long run whose ledger stays bounded, of the 0.1 runtime too; an earlier entry,
a timer armed before, the moves back left, a deferred member, two zones and a component's key after it; a deadline past its lag a refused unit found, its report gone from the
payload, a later run's tick; a retry that finds it beside new occurrences, and beside another of the same text) and
`copies`
(a finding, retried within a run, in a later run, and after a crash before its report), on both stores, `unit`, and
`identity` (on the reference store), which explores the rule: seeded random sequences (1,500 in `npm test`, 5,000 in a full run) of entries on
one service with date clocks in a named zone, a timeline and a lag (units refused whole and their retries, refused and
taken steps, ticks inside and outside the ranges, restarts with fresh memory, timeline-window rejections, keyed
deferrals, a timer's firings; the clock moving on between the members of a unit or not, across the ends of the ranges and
of the stretches where the host's offset differs), checked against an oracle that computes itself what each entry has
to observe (its steps, their instants and readings, the ranges, the host's data) and follows it whatever became of the
entry, and follows A1's armings from the schedules the commits give: after every entry, the monitors observed what the
entry had to observe and nothing else, and found the episodes and the
moves back that began in it and no other, every occurrence found has been reported
(none suppressed), each under one id across every report and every retry's `StepError`, an id of A2, A3 or A5 never
given before, and `known` holds no
occurrence the committed history has absorbed. Their mutations (`occurrence-id-by-commit`, `occurrence-recorded-again`, `occurrence-identity-unstable`,
`a3-episode-unnumbered`, `unit-observations-dropped`, `unit-range-forgotten`, `unit-zones-forgotten`,
`unit-reading-forgotten`, `unit-counts-forgotten`, `unit-found-uncounted`, `unit-end-uncommitted`,
`unit-new-entity-forgotten`, `unit-time-kept`, `unit-made-at-zero`, `unit-key-forgotten`, `unit-key-default`,
`unit-moves-unspent`, `unit-generations-kept`, `unit-deferral-forgotten`, `unit-one-zone`, `unit-responses-kept`, `unit-responses-forgotten`, `unit-responses-uncommitted`,
`unit-responses-answered`, `responses-never-dropped`, `responses-all-dropped`, `responses-untold-entered`, `responses-tick-forgets`,
`responses-timer-forgets`, `responses-one-property`, `responses-refused-alone`, `responses-deferred-forgotten`,
`responses-tick-uncommitted`, `responses-timeout-forgets`, `responses-tick-outside-forgets`,
`responses-tick-outside-told`, `responses-entered-after-hook`, `hook-late-detached`, `tick-clock-back`,
`tick-clock-back-observed`, `unit-key-asked-again`, `steperror-ids-equal-exchanged`,
`instance-field-unlisted`, `a3-range-late`, `tick-observes-nothing`, `a5-host-instant`, `a5-never-absorbed`, `a2-identity-by-readings`, `known-unit-error-no-id`, `tick-occurrences-unsifted`,
`known-not-kept`, `known-never-dropped`, `known-all-dropped`, `a2-shared-counter`, `a1-by-count`, `a1-absorbed-unobserved`, `a1-rearmed-kept`,
`step-occurrences-unsifted`, `occurrences-skip-report`, `occurrences-second-error-wins`,
`occurrences-replace-steperror`, `finding-id-per-run`, `finding-uncommitted`, `finding-reported-twice`,
`unit-record-drop-unchecked`, `unit-finding-drops-earlier`, `unit-finding-before-earlier`, `mixed-steperror-no-id`,
`mixed-steperror-earlier-id`, `steperror-ids-misaligned`, `steperror-ids-left-undefined`, `finding-ids-missing`,
`rethrow-ids-missing`) each fail one.
