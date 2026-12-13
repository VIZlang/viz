# Item 10, first part: structured output (design, for review)

This document designs the first part of item 10 of `docs/design/0.2-design.md`, "the agent-first interface": every
output structured, versioned and stable, with stable codes, so that an agent never parses prose. The decision log
(O6) puts it before item 11. The rest of item 10 (`viz fmt`, the machine-readable language reference, the cache, the
parallel search, the assumption ledger) comes after, each with its own document.

Nothing here changes a verdict, a state count or a counterexample. It adds keys to the JSON every command prints,
and gives every error, violation, warning and limit a code that never changes meaning.

## 1. What exists today

- `viz check`, `viz run`, `viz gen` print one JSON object (`docs/spec.md`, "Checker output", "Running a component",
  "Generating code"). `result` and the violation's `kind` are already stable values; the rest is prose:
  - an error is `{"phase", "message", "line", "column", "file"}`: about 60 syntax errors (`parser.ts`) and 244 type
    errors (`typecheck.ts`) differ only by their text;
  - a `runtime_error` (39 sites in `impl.ts` and the step function) is a `message`;
  - an `inconclusive` has a `reason` text, with five causes behind it: the state budget, a cut (D6), E4's node
    budget, the combinations of ordered fields, and a trace not rebuilt within the budget;
  - `warnings` of a durable service are texts;
  - a usage error prints text on stderr;
  - the runtime throws `RuntimeError` with a `message` and a `where`.
- No output says which version of its format it is.

An agent that must tell "a name not declared" from "a type mismatch" today matches English text, which changes
when a message is improved.

## 2. The design

### 2.1 The version on every output

Every object a command prints gets `"version"`, the version of the vizlang package that printed it (`"0.2.0"`), so a
consumer knows which documentation, which registry of codes (2.3) and which CHANGELOG entry describe it. A key is
only removed or changed in meaning in a release whose CHANGELOG marks it as breaking for the output (decision O5: with
a regression update a human reviewed); a new key is added in any release. A consumer reads the keys it knows and
ignores the others.

The JSON is the default output of every command, with two cases where it was not before:

- **A usage error** (an unknown option, a missing file name) prints today only text on stderr. It also prints, on
  stdout, `{"result": "usage_error", "version", "code", "message"}`, with exit code 2 as now and the same text on
  stderr, so a consumer reading stdout always gets one JSON object.
- **A successful `viz gen`** prints the generated module, not JSON, and keeps doing so: a script that captures the
  module does not break. `--json` prints `{"result": "generated", "version", "code": "gen.generated", "module"}`
  instead, with the module as a string. An error of `viz gen` is JSON already.
- **A file that cannot be read** (an input of any command, a `--trace` file) **or written** (`viz gen --out`) prints
  today only text on stderr, with exit code 2. It also prints, on stdout, `{"result": "file_error", "version",
  "code", "message", "file"}` (`file.unreadable` or `file.unwritable`), with the same exit code and the same text on
  stderr.

`viz --help` and `viz --version` stay text, as they are: they are for people and for scripts that read the bare
version string (the image's smoke test compares it), and an agent learns the version from the `version` key of any
other output. The gate compares them as text.

### 2.2 A code on everything a consumer branches on

Every error, `runtime_error`, `inconclusive`, warning, `stopped` run and usage error gets `code`, a stable lowercase
dotted name: its area, then what happened. Examples:

| Today | Code |
|---|---|
| syntax: `unexpected character '&': write 'and' instead of '&&'` | `syntax.unexpected_character` |
| type: a name not declared | `type.unknown_name` |
| type: a value outside `int[0..9]` in a constant | `type.out_of_range` |
| `runtime_error`: `'m' has no entry for key 3` | `runtime.missing_entry` |
| `runtime_error`: `capacity_exceeded: 'm' is full (max 8)` | `runtime.capacity_exceeded` |
| `inconclusive`: the state budget | `limit.state_budget` |
| `inconclusive`: a cut (D6) | `limit.external_calls` |
| warning: a durable service without a dedup port | `warning.durable_no_dedup` |
| `viz run` stopped at the end of its trace | `stop.end_of_trace` |
| usage: unknown option | `usage.unknown_option` |

A warning keeps its text in `warnings`, unchanged, and its code goes in a new key beside it: `warning_codes`, one
`{"code", "values"}` for each text of `warnings`, in the same order (`values` names the port, and the contract when
there is one).

The violation's `kind` stays as it is: it is already a stable code (`property`, `deadlock`, …), and renaming it would
break every consumer for nothing.

Each code also gives:

- `rule`: the section of `docs/spec.md` that the error breaks, as the heading's anchor (`"spec.md#maps-sets-and-loops-01"`).
- `fix`, when there is one change that would satisfy the rule: a short text (`"write 'and'"`), and `edit` when the
  change is exact and local: `{"line", "column", "length", "text"}`, the text to put in place of `length`
  characters. Lines and columns count from 1, and `column` and `length` count UTF-16 code units, as the `column` of
  every error does today (a character outside the Basic Multilingual Plane, such as an emoji, counts 2); the spec
  says so where it describes errors. `edit` is given only where the fix is certain (`&&` to `and`, a missing keyword the parser expected
  at one place); elsewhere `fix` is text, or absent. A fix that is a guess is never given as an `edit`.
- `values` where the message has values a consumer needs (the name, the type, the bound), so that the message is
  never parsed: `{"name": "m", "max": 8}`.

`message` stays, the same text as today, for people.

### 2.3 One registry

The codes live in one table in the source (`src/codes.ts`): code, area, spec section, and the keys of its `values`.
Every place that raises an error names its code from that table; the type checker refuses a code that is not in it.
`docs/codes.md` is generated from the table, and the package ships the table as JSON (`vizlang/codes.json`), so an
agent's prompt can carry it.

Codes are append-only: a code is never renamed or reused with another meaning. A test compares the table with
the committed list of codes and fails when one disappears or changes area.

### 2.4 Text for people, from the JSON

`--text` on each command prints a human rendering of the same object. The JSON stays the default output, so no
script that reads it today breaks. The rendering is a function of the JSON alone, so the two never disagree.

### 2.5 The runtime

`RuntimeError` gets `code` (and `values` where the message has them), the same codes as `viz run`'s
`runtime_error`. `onViolation`'s violation and `Delivery.violation` get `code` too.

## 3. What does not change

- Every verdict, state count, counterexample, exit code and order of keys that exists today. The new keys come after
  the existing ones in each object, so a byte-for-byte comparison that drops the new keys gives today's output.
- `message`, `reason`, `detail`: the same texts.
- Exit codes.

## 4. How it is checked

There is no new theory: this item adds keys to outputs and touches no semantics. The checks are:

- **The regression gate**: the whole suite recorded before and after, as in item 6. Every verdict, with the new keys
  removed and without `ms` (the elapsed time of `--timing`, which differs between runs), must equal today's, byte for
  byte; and the CLI outputs of the tests the same way, with the stderr of a usage error compared as text. `ms` is
  checked apart: present exactly where it was, and a number. One exception: the stdout of a usage error, of a file
  error and of a `--trace` file that is not JSON or has no steps, empty today, is now an object: the usage and file
  errors of 2.1, and for the trace `{"result": "error", "version", "code": "trace.invalid", "message"}` (exit code 2,
  the text still on stderr). The gate checks that their stderr and exit code are today's, and the CLI test checks
  the object itself: its `result`, `code`, `message` and `version` and, for a file error, its `file`. Before any
  comparison, the per-run temporary directory of the tests (`os.tmpdir()` and the name `mkdtempSync` gives it) is
  replaced by a fixed placeholder, in stderr, in `message` and in `file`.
- **Coverage**: every error the suites produce has a code from the registry; a test raises each code at least once
  (one small program per code), and the registry has no code that no test raises.
- **Stability**: the registry test of 2.3.
- **Fixes**: every `edit` in the suites is applied to its file, and the program is checked again: the error it
  fixes must be gone.

## 5. Decisions for the owner

| Id | Question | Recommendation |
|---|---|---|
| Q1 | The style of the codes | **Decided (owner, 2026-12-13): dotted names** (`type.unknown_name`): readable in a log and in an agent's prompt, and grouped by area. |
| Q2 | The version of the output | **Decided (owner, 2026-12-13): the package version** on every output (`"version": "0.2.0"`), with the CHANGELOG marking every release that removes a key or changes its meaning (2.1). |
| Q3 | The default output | **Decided (owner, 2026-12-13): JSON stays the default**, with `--text` for people. |
| Q4 | `edit`, the exact fix | **Decided (owner, 2026-12-13): only where the fix is certain**, and checked by applying it (section 4). |
| Q5 | How much in the first code PR | **Decided (owner, 2026-12-13): every code at once** (about 400 sites, mechanical), so that no output is half structured; the registry and the coverage test make it reviewable. |
