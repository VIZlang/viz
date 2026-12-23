# Guide for AI coding agents

This file is for coding agents working in this repository. Humans may find it useful too; the full
contributor guide is [CONTRIBUTING.md](CONTRIBUTING.md).

## What this repository is

VIZ is a contract and verification language. `packages/vizlang` holds the checker and the `viz` CLI:
`src/lang` parses and typechecks `.viz` files, `src/check/explore.ts` explores every state and decides
the verdict (`src/check/keyed.ts` for programs with keys, `per`, `for each` and the other 0.1 forms). The language is defined in [docs/spec.md](docs/spec.md); its known limits are in
[docs/limitations.md](docs/limitations.md).

## Commands

Run from the repository root:

```
npm run build            # compiles to packages/vizlang/dist (the tests and the typecheck import it)
npm run typecheck        # must pass
npm test                 # unit tests, CLI test, differential tests against the reference explorers
npm run test:examples    # each example's verdict
npm run test:replay      # viz run reproduces every counterexample
npm run test:conformance # the generated code in the runtime agrees with viz run, in process and over HTTP
npm run check            # all of the above, in order
npm run check:parallel   # the same, on every core (about 10 times faster on 16)
```

Run all of them (`npm run check`) before you report a change as done, and report its summary lines.

## Invariants

- **Never change a verdict without a review by a human.** A verdict is the result, the violation kind, the
  property, the state and transition counts, the counterexample and the position of errors. If your change
  alters any of them for any test, example or conformance case, stop and report which ones change and why.
  The maintainers also run a regression gate over a private benchmark; a change that alters its verdicts
  needs their review.
- Do not weaken a check to make a test pass. If a test fails, find out why.
- The checker has no runtime dependencies. Do not add any.
- User-facing text is English. JSON keys and values are part of the interface: changing them is a
  breaking change and needs a changelog entry.
- Examples in `examples/` are checked by `test/examples/check-examples.ts`; a new example must be listed
  there with its expected verdict.
- No personal data, absolute paths, credentials or tokens in any file.
- Do not push, publish or create releases. Releases run only from the manual release workflow.

## Where things are

| task | file |
|---|---|
| a new syntax form | `src/lang/parser.ts`, `src/lang/ast.ts` |
| a typing rule or error message | `src/lang/typecheck.ts` |
| what a property means | `src/check/explore.ts` and `src/run/step.ts` (`observe` in both) |
| what one action does (a rule of `docs/spec.md` "Semantics") | `src/run/step.ts`, and the checker in `src/check/explore.ts`; the differential test keeps them in agreement |
| keys, conversations, `max`, `dedup`, `new`, `for each`, `first` | `src/run/step.ts` (semantics), `src/check/keyed.ts` (the search), `src/run/render.ts` (trace text); kept in agreement by `test/differential/run-keyed.ts` and `test/keyed.ts` |
| 0.1 faults: `loss … on`, `loss any`, `dup … on`, `reorder`, `order none`; the `faults` key of a proof | `src/run/step.ts` (budgets, out-of-order takes, copies), `src/check/explore.ts` (`faultBudgets`), `src/run/render.ts`; kept in agreement by `test/differential/run-faults.ts` and `test/faults.ts` |
| time: instants, timers, timeouts, the lag, timed properties | `src/run/step.ts` (the clock interface and the semantics), `src/check/dbm.ts` and `src/check/timed.ts` (zones, the symbolic clock, the split on comparisons of two instants (D2), concrete instants for counterexamples), `src/check/keyed.ts` (the search); kept in agreement by `test/differential/run-timed.ts` (against regions.ts) and `test/time.ts` |
| acceleration of periodic timers (item 7, `--accelerate`) | `src/check/accelerate.ts` (the cycle C1 to C4, the closed form of Lemma 1, the search for m of Theorem B, the `tail` of Theorem A), `src/check/keyed.ts` (`accelerated`: the pass-through test, and what stands for a successor; `plainViolation`); the design and proof in docs/design/item7-proof.md; tested by `test/accelerate.ts` (with its mutations) and `test/differential/run-timed.ts --periodic` |
| request clauses, reads, `from` and `allow` (item 9) | `src/lang/typecheck.ts` (`requestClauses`, `answered`, `readDefs`, `senderOf`), `src/run/step.ts` (`taken`, `refused` in `deliver`, `read`, `checkReads`, `offered`), `src/check/explore.ts` (`frontendFacts`), `src/runtime/frontend.ts` and `src/runtime/index.ts` (`sender`, `read`, `recorded`, `pastEnd`, `answer`: the runtime in process); refused by `serveHttp` and the durable runtime (`refuseForms`), and by `viz gen` and the runtime on a port the component requires (`frontendPort`), until item 9's M3; tested by `test/frontend.ts`, `test/frontend-runtime.ts` (the runtime's gates and their mutations), the conformance cases `frontend-*` and `test/differential/run-timed.ts --frontend` (with the generated module beside the interpreter, `beside.ts`), whose rules `test/differential/sweep-rules.ts` sweeps (by hand, when `step.ts` or the rules change) |
| maps, sets, aggregates and `for` (F3) | `src/check/impl.ts` (the operations, shared with the runtime), `src/lang/typecheck.ts` (which loops commute), `src/check/keyed.ts` (entries sorted in the canonical form), `src/run/step.ts` (the `order` choices and the timers of entries), `src/check/timed.ts` (`timeSlots`: the instants and timers of entries as clocks); kept in agreement by `test/differential/run-collections.ts`, `test/differential/run-timed.ts --entries`, `test/collections.ts` and `test/entry-time.ts` |
| arithmetic (F4): `* / %`, `min`, `max`, `abs`, `round_div` | `src/check/impl.ts` (the exact integer helpers, shared with the runtime), `src/gen/ts.ts` (`bounds`: plain numbers or the helpers); tested by `test/arith.ts` and the conformance case `arithmetic` |
| `always` properties (F4): amounts and bounds | `src/run/step.ts` (`judge`: the monitor, one slot per amount; `violationNote`: bound_exceeded), `src/lang/typecheck.ts` (the rules on amounts), `src/check/keyed.ts` (`describeProperty`); tested by `test/always.ts` and the conformance case `always` |
| dates (F5b): the type, literals, the calendar, the wire and trace forms | `src/lang/dates.ts` (the one calendar, shared by the checker, the interpreter, the runtime and the generated code; `inCalendar`: its domain), `src/check/impl.ts` (`calendar`: the errors of a calendar function), `src/lang/typecheck.ts` (`dateOp`, the declaration rules), `src/run/render.ts` (`shown`), `src/runtime/index.ts` (`message`, `datesOf`); tested by `test/dates.ts`, the conformance cases `dates` and `calendar-domain` and `test/conformance/adapter.ts` |
| the clock of dates (F5b): `now(D)`, the ticker, timers at a date, the horizon | `src/run/step.ts` (`dk` in the state; `begin`, `tick` and `boundary`; the urgency guard in `step`; `advance` crosses units on the concrete clock), `src/check/timed.ts` (the ticker's handle), `src/check/keyed.ts` (the counterexample's `start`, the proof's `range`), `src/run/run.ts` (`start`); in the runtime, `syncDates` in `src/run/step.ts` (now(D) from the runtime's clock, the `epoch` option) and the refusal in `src/runtime/index.ts`, `x.today` and `x.startDate` in `src/gen/ts.ts`; field windows `Day[1..366]`: `outOfWindow` in `src/run/step.ts`, the rules in `src/lang/typecheck.ts`; tested by `test/date-clock.ts` and the conformance case `date-clock` |
| named zones (item 4): `zone Europe/Paris`, `tz 2026f`, the units of a zone | `src/lang/parser.ts` and `src/lang/typecheck.ts` (the syntax and the refusals), `src/lang/zones.ts` (the vendored zones by name), `src/lang/tz.ts` (compiled zones and the footer's rule), `src/lang/dates.ts` (the wall clock of a zone's table, `lastUnit`, `longestUnit`, `Clocks`), `src/run/step.ts` (the boundary step and `advance`), `src/check/timed.ts` (the largest constant), `src/gen/model.ts` (the zone as a module records it), `src/runtime/index.ts` (the load check and the monitor's ledger), `src/runtime/host-zone.ts` (the host's tz data, read by the monitor only), `scripts/tz.ts` (the build of the vendored data from the archives pinned in `scripts/tz-release.json`); tested by `test/zones.ts` (the language, the runs, the mutations; G7 against `test/differential/dates-golden.json`), `test/zones-runtime.ts` (the module, the runtime's refusals (G6), timers at dates and the monitor, with their mutations), `test/conformance/cases/zone-*` (G3), `test/differential/run-timed.ts --zones` (G5), `test/tz.ts` (gates G1 and G2 of docs/design/item4-proof.md and their mutations) and `test/tz-host.ts` (G4: nothing depends on the host's time zone; `npm test` runs it on the corpus and the tests of dates, and `npm run test:tz-host:all --workspace vizlang`, by hand, on every test) |
| the checker inside the VS Code extension: a source of `src/lang` or `src/check` that finds a file beside it, or a new data file | `editors/vscode/scripts/build-checker.js` (the CommonJS build, `import.meta.url`, the tz data), `editors/vscode/src/checker.js`; tested by `test/vscode-checker.ts` |
| timelines (F6b): `type H = timeline back R max N`, `now(H)`, `H[A..B]`, `move` | `src/lang/parser.ts` and `src/lang/typecheck.ts` (rules T1 to T4 of docs/design/f6b-proof.md), `src/check/impl.ts` (`lineOf`, `lines` of the run context), `src/run/step.ts` (`tl`, `move`, windows at delivery; `LineSym`, the checker's hook), `src/run/run.ts` (trace form), `src/check/lines.ts` (the integer zones: constants, the symbolic counter, the canonical pieces), `src/check/keyed.ts` (`violationLines`: concrete moves for a counterexample, solved by `solveLines` in lines.ts); `src/runtime/index.ts` (`counters`, `readLines`, `observeLines`: the counter adapter and its breaches; windows at arrival), `src/gen/ts.ts` (`x.lineTest`, `x.lineStore`); tested by `test/timeline.ts`, `test/timeline-zones.ts` (AT16) and the conformance cases `timeline` and `two-timelines` |
| outcomes of externals and `only if` (F7) | `src/lang/parser.ts` and `src/lang/ast.ts` (`p(…) is v`, `eventText`), `src/lang/typecheck.ts` (the binds of an outcome event), `src/check/impl.ts` (`Chooser`: where a call falls among the sends), `src/run/step.ts` (`handle`: the outcome events in order with the sends; `judgeOnlyIf`); pure externals: `px` (the memo) and `forget` in `src/run/step.ts`, the memo in `canonical` (`src/check/keyed.ts`), `"memo": true` in `src/run/render.ts` and `src/run/run.ts`, `checkPure` in `src/runtime/index.ts`, `neverReuse` in `test/differential/reference.ts`; tested by `test/externals.ts` and the conformance case `externals` |
| brokers (F9) and durable services (F10) | `packages/vizlang/std/broker.viz` (the contracts), `src/lang/parser.ts` and `src/lang/typecheck.ts` (`redeliver`, `dead_letter`, `~DeadLetter`, `durable`), `src/run/step.ts` (`rd` and `nk` in a conversation, the action `redeliver`, `brokerReply`), `src/check/keyed.ts` (`canonical`), `src/check/explore.ts` (`durableWarnings`); tested by `test/brokers.ts` and the conformance case `broker` |
| the native search of brokers (item 3, `--brokers`; M1: the conditions only, no layer) | `src/check/brokers.ts` (the conditions NB and c1 to c5, `search` of the result), `src/check/explore.ts` (the option `brokers`), `src/text.ts`; the design and proof in docs/design/item3-proof.md; tested by `test/brokers-native.ts` (the gates G0 and G3, on the programs of `test/broker-corpus.ts` with the explorer `test/broker-explorer.ts`) and `test/cli.ts`; measured by `test/broker-measure.ts` |
| engine E4 (`--engine bdd`, step 15) | `src/check/bdd.ts` (the BDDs and bit-vectors), `src/check/e4.ts` (the subset, `SymComponent`, the search over skeletons and sets, the witness), `src/check/calendar-table.ts` (the calendar functions of dates as tables), `src/check/clock-list.ts` (the clock of dates as a list of boundaries), `src/cli.ts` (`--engine`); kept in agreement with the default engine by `test/differential/run-e4.ts` (programs of `generate-ints.ts`; with `--edge`, at the edges of the exact integers; with `--opaque`, of `generate-opaque.ts`; with `--dates`, of `generate-dates.ts`; with `--clock`, of `generate-clock.ts`), and tested by `test/e4.ts`, `test/e4-opaque.ts` (opaque values: the corpus, the mutations), `test/e4-dates.ts` (dates: the tables, the mutations) and `test/e4-clock.ts` (the clock of dates: the list, wide ranges, the mutations; docs/design/item5-proof.md), and, for runs cut past 12 external results (`generate-cuts.ts`), by `test/d6.ts` and `test/e4-clock.ts`; `test/differential/e4-golden.json` holds E4's outputs of before item 5, which must not change |
| ordered values (F6): `type T = ordered`, rank renaming | `src/lang/ordered.ts` (exact decimals, the order, the gaps), `src/lang/typecheck.ts` (comparisons), `src/check/impl.ts` (`<` on ordered values), `src/check/keyed.ts` (`canonical` renames by rank, `choices` adds the gaps), `src/run/render.ts` and `src/run/run.ts` (trace form), `src/lang/dates.ts` (`datesOf`: the wire form), `src/runtime/index.ts` (reading a value), `src/check/impl.ts` (`ordLess`, shared with the generated code); tested by `test/ordered.ts` and the conformance case `ordered` |
| the parallel search (PO16, `--workers`, `workers`) | `src/check/par.ts` (the pipeline on the main thread, the monitor, the fall backs), `src/check/par-worker.ts` (a worker), `src/check/encode.ts` (the replica, tentative ids, `transcode`), `src/check/keyed.ts` (`stepSerial`, `merge`, the worker's `expandOne`); the design and proof in docs/design/item11-parallel.md; tested by `test/parallel.ts` and `test/cli.ts` |
| the SAT solver of 0.3 (M0.3; no verdict uses it yet) | `src/sat/solver.ts` (the CDCL core), `src/sat/order.ts` (the decision order), `src/sat/types.ts` (the interface); it imports nothing outside `src/sat`; the design in docs/design/0.3-m0-solver.md; tested by `test/sat-cdcl.ts` (the gates and their mutations), with the observer `test/sat-watch.ts` (each step against its definition) and the formulas of `test/sat-cnf.ts` |
| how handlers run | `src/check/impl.ts` |
| CLI behavior | `src/cli.ts`, tested by `packages/vizlang/test/cli.ts` |
| codes of errors, limits, warnings and stops (item 10) | `src/codes/` (the registry: a new code goes in its area's table, never renamed or removed), `src/codes/render.ts` and `scripts/codes.ts` (docs/codes.md and codes.json: run `npx tsx scripts/codes.ts` after a change), `src/text.ts` (`--text`); tested by `test/codes.ts` and `test/codes-coverage.ts` (every code raised, every exact edit applied) |
| the generated TypeScript | `src/gen/ts.ts`, checked by `test/conformance/`; its validator (PO17: the rules R1 to R69, the parser of the generated subset) in `src/gen/validate/`, run by `viz gen` and tested by `test/po17-validate.ts` (the validator, the parser against TypeScript's, `viz gen`'s refusal); the gates G1 to G4 of docs/design/po17-proof.md in `test/po17-gates.ts` (the programs of `test/po17-programs.ts`, the mutations of the generator in `test/po17-mutants.ts`, each naming the rules it targets, #43's fixes reverted against `test/po17-lemmas.ts`, rule and branch coverage): a new rule or branch the validator counts must be listed there, with a program that reaches it (and, for a new rule, a mutation of its template); the bounded checks of the proof that the generator always writes an accepted module (V16, docs/design/po17-o7.md) in `test/po17-o7.ts` |
| the runtime and its HTTP adapter | `src/runtime/index.ts`, `src/runtime/http.ts`, checked by `test/conformance/` |
| language reference | `docs/spec.md` |
