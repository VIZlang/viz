# Contributing to VIZ

Thank you for helping. VIZ is a preview (0.x): the language, the checker and the output format can still
change, but every change to what the checker decides goes through the review described below.

The repository is <https://github.com/VIZlang/viz>. Issues and pull requests go there.

## Layout

```
packages/vizlang/     the npm package "vizlang": the checker and the `viz` CLI
  src/lang/           lexer and parser (parser.ts), AST (ast.ts), typechecker (typecheck.ts)
  src/check/          state exploration (explore.ts), component interpreter (impl.ts), entry point (oracle.ts)
  src/cli.ts          the `viz` command
  test/               unit tests: language self-test, CLI test, differential test (differential/)
docs/                 language reference, guide, known limitations, design notes and proofs
examples/             .viz examples; each one is checked by the test suite
test/examples/        the examples check
test/exactness/       cases that only an exact checker gets right
scripts/              maintainer scripts
```

## Build and test

You need Node.js 20 or later.

```
npm install                 # at the repository root (npm workspaces)
npm run build               # compiles packages/vizlang/src to packages/vizlang/dist (the typecheck needs it)
npm run typecheck           # tsc --noEmit over the package, the tests and the scripts
npm test                    # unit tests and the differential tests
npm run test:examples       # every example gives its expected verdict
npm run test:replay         # viz run reproduces every counterexample, step for step
npm run test:conformance    # the generated code in the runtime agrees with viz run (needs the build)
npm run check               # all of the above, in order
npm run check:parallel      # the same, on every core; the differential tests split by seed
```

Run the CLI from the repository with `node packages/vizlang/dist/cli.js check <service.viz> <component.viz>`.

## Verdicts

A verdict is the result, the violation kind, the property, the state and transition counts, the counterexample and
the position of errors. A pull request must not change one by accident: the tests, the examples and the conformance
cases pin them. The maintainers also run a regression gate over a private benchmark of VIZ programs; a change that
is meant to change a verdict (a bug fix in the checker, or a language change) must say which verdicts change and
why, and is reviewed by a maintainer.

## Proposing a language change

Changes to the language (new forms, new semantics, changes to what a form means) start as a proposal, not
as a pull request:

1. Open an issue with the **Feature request** form and mark it as a language proposal.
2. Describe the requirement that cannot be written today, with a service and a component that show it,
   the syntax you propose, its meaning in terms of the checker's semantics (see
   [docs/spec.md](docs/spec.md)), and its effect on existing services and verdicts.
3. Once the proposal is accepted, the pull request updates `docs/spec.md`, adds tests and, where it helps,
   an example. Existing verdicts must not change unless the proposal says so.

## Reporting a wrong verdict

If the checker proves a component that breaks its service, or rejects one that keeps it, use the **Wrong
verdict** issue form with the service, the component and the verdict you expected. If you think a wrong
`proved` could be exploited, report it privately instead (see [SECURITY.md](SECURITY.md)).

## Style

- TypeScript, strict mode, ES modules, no runtime dependencies.
- User-facing text (messages, documentation) is in English. Messages say what is wrong and, where
  possible, how to fix it.
- Keep files free of personal data, absolute paths and secrets.

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the Apache License 2.0.
