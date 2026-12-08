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
npm run typecheck        # must pass
npm run build            # compiles to packages/vizlang/dist
npm test                 # unit tests, CLI test, differential test against the reference explorer
npm run test:examples    # each example's verdict
npm run test:replay      # viz run reproduces every counterexample
npm run test:conformance # the generated code in the runtime agrees with viz run, in process and over HTTP
npm run check            # all of the above, in order
```

Run all of them before you report a change as done. The regression gate over the benchmark (every task's verdict,
kind, property, counts and counterexample, against a reviewed snapshot) is not in this repository yet: it comes
with the benchmark.

## Invariants

- **Never change a verdict without a review by a human.** A verdict is the result, the violation kind, the
  property, the state and transition counts, the counterexample and the position of errors. If your change
  alters any of them for an example, a test or an exactness case, stop and report which change and why.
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
| how handlers run | `src/check/impl.ts` |
| CLI behavior | `src/cli.ts`, tested by `packages/vizlang/test/cli.ts` |
| the generated TypeScript | `src/gen/ts.ts`, checked by `test/conformance/` |
| the runtime and its HTTP adapter | `src/runtime/index.ts`, `src/runtime/http.ts`, checked by `test/conformance/` |
| language reference | `docs/spec.md` |
