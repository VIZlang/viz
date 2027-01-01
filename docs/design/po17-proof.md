# PO17: the generated code computes the step function (the proof plan)

The proof gate of PO17 in the 0.2 design (docs/design/0.2-design.md, "Proof obligations", and decision O7). It
states exactly what "the code generated for a component computes the step function of `viz run`" means, compares the
methods that can establish it program by program, recommends one, and lists the obligations, the lemmas and the gates.
**Status: reviewed; decisions Q1 to Q8 taken (section 8).** Built so far: M2 (the fixes of section 2), M3 (the lemmas,
docs/design/po17-lemmas.md), M4 (the validator, `packages/vizlang/src/gen/validate/`, which `viz gen` runs before it
writes a module, G5; tested by `packages/vizlang/test/po17-validate.ts`) and M5 (the gates G1 to G4,
`packages/vizlang/test/po17-gates.ts`, in `npm run check`); M6, the proof of V16 (docs/design/po17-o7.md, a draft
for review, with its bounded checks in `packages/vizlang/test/po17-o7.ts`), which closed but for three findings, F2 to
F4, since fixed as the owner decided (po17-o7.md section 8, A to C). A feasibility prototype (section 2 and 3.4)
was run outside the repository and is not part of the package. A proof that does not close stops the item (the
design's "How 0.2 is built", point 4).

PO17 is the link between "the model is proved" and "the running code is proved" (the design's "The closed loop"). In
0.1 that link was the conformance suite, a test. Every runtime item of 0.2 (the durable runtime, fault injection, trace
checking, the frontend contract) rests on it (decision O6).

## 1. The statement

### 1.1 Where the generated code meets the semantics

`viz run` and the runtime do not have two step functions. Both build the same `Semantics` class (`src/run/step.ts`)
and differ in what they give it:

| | `viz run` (`src/run/run.ts`) | the runtime (`src/runtime/index.ts`) |
|---|---|---|
| the service | the typechecked `RService` | `serviceFromData(generated.service)` |
| the component | `new DslComponent(component, service)` (the interpreter, `src/check/impl.ts`) | `componentImpl(generated)`, which runs the generated handlers |
| `per`, timers, entry timers | from the typechecked component | from `generated.component` (`per`, `timers`, `entryTimersOf(variables)`) |
| date clocks, timelines | from the component | from `generated.component` (`clocks`, `lines`) |
| options by design | `scale`, `dateStart`, `keepMemo` | `epoch`, `fresh`, `keepRecords` |

`Semantics` touches the component only through `init`, `hasHandler` and `run` (its constructor's type,
`Pick<ComponentImpl, "init" | "hasHandler" | "run">`), plus one test, `isOwnComponent`, which lets a step share the
variables with its input when the component is the interpreter's own (item 11; for any other component the step copies
them with `copyJson` first). So PO17 splits into three parts:

1. **The component** (PO17-C below): for each handler, `componentImpl(g).run` and `DslComponent.run` give the same
   observation on the same inputs; `init` and `hasHandler` agree.
2. **The module's data**: what the runtime reads from the module (the service as data, the variables with their
   types, `per`, the timers, the clocks, the timelines) is what `viz run` takes from the sources.
3. **The shared code**: everything else in a step is the same code on both sides, so it needs no proof here. The
   options in the last row differ by design and are other obligations (section 1.7).

### 1.2 The component interface

`run(V, p, m, args, choose, ctx)` (`ComponentImpl.run` in `src/check/impl.ts`; `src/run/step.ts`, `handle`, calls it).

**Inputs.**
- `V`: the variables, one key per declared variable, each a value of its declared type (1.3). This is the invariant
  the step keeps: `init` gives such a `V`, every assignment checks its bound, and a step that breaks it is refused as a
  whole. `V` must not be changed by `run`.
- `p`, `m`: the port and the message of an `on p?m` handler; for a timer `on T`, the timer's name and `""`; for the
  timer of a map entry `on m[k].t`, `"m.t"` and `""` (the handler keys are `p?m`, `T?` and `m.t?`).
- `args`: one value per field of the message, each of its field's type as `checkValue` accepts it (a date, ordered or
  opaque argument is never none; an instant or a timeline value is a number). The step refuses any other message
  before the handler (the runtime with `BadMessage`, `viz run` with a disabled action).
- `choose(name, args, at)`: the answer of each external call, `at` the number of sends before it (F7). It is any
  function: `viz run` and the runtime answer where the call is made (PO9, Q2); the checker may throw `NeedChoice`.
- `ctx`: `key` (the conversation's key, or the entry's key for an entry timer), `inst` (the instance key of a `per`
  component), `fresh(type)` (`new`), `clock` (`make(off)`, `test(a, op, b)`, F5), `today` (the unit of each date clock,
  F5b), `lines` (each timeline's `make` and `test`, F6b), and `pick`/`everyOrder` (the order of a `for` and of an aggregate, F3).

**The observation** of a run is everything the step reads back, and nothing else:
- **O1, the interactions, in order:** each call of `choose` (name, arguments, `at`), of `fresh`, and of each clock's
  and each timeline's `make` and `test`, with their arguments. In the checker these are the choice points, so their
  order decides which successors are listed; in the runtime they are the calls to the adapters.
- **O2, a normal end:** the new variables (every collection back in its list form), the sends in order (port,
  message, arguments, and the key when there is one), and the timer operations in order (start with its `TimeRef`,
  start at a date, cancel).
- **O3, an abrupt end:** the thrown value. A `RuntimeErr` is observed by its message, `where`, `code` and `values`. Any
  other value thrown by `choose`, `fresh` or a clock (`NeedChoice`, `NeedTest`, `NeedOrder`, `Disabled`,
  `AnswerStop`) must come out unchanged, the same object. An internal `Error` (a missing clock) cannot happen when the
  step gives the context the component declares; it is outside the statement.
- **O4, no change to the inputs:** `V` and `args` are the same after the run.

Values are compared **strictly**: numbers with `Object.is`, so `-0` is not `0` (decision Q1); `undefined` is not
`null`; records by their own keys in order.

### 1.3 The values at the interface

| Kind | In `V`, `args` and sends | During a run |
|---|---|---|
| bool | `true`, `false` | the same |
| int `[lo..hi]` | a number in the range; the range lies within ±(2^53 - 1) | an `Int`: a number while it is a safe integer, else a `bigint` (F4, `normInt`). A bigint never reaches a variable, a field, a send or an external: the bound checks refuse it (`runtime.out_of_range`, `runtime.beyond_exact`) |
| enum | one of its value names, a string | the same; an identifier that names no variable, parameter, key or loop variable is an enum literal (`id`, rule R6) |
| opaque | `"#…"`, or none (`null`) in a variable or a field | `new` makes one through `ctx.fresh` |
| ordered (F6) | `"~"` and a canonical decimal, or none in a variable or a field | compared by `ordLess`; none in `<` is `runtime.ordered_none` |
| date (F5b) | a unit index, or none in a variable or a field | arithmetic in units through `iadd`/`isub`; none outside `==`/`!=` is `runtime.date_none` |
| time (F5) | a handle (on a concrete clock, the instant), or none | `TimeRef { base: handle or "now", off }`; compared by `clock.test` |
| timeline (F6b) | an integer of the counter, or none | `TimeRef` on the timeline; compared by the timeline's `test` |
| duration | a number of ms, one of the type's values | the same |
| map, set (F3) | a list (`[key, record]` pairs, or elements), in insertion order | a `CollRun`, an insertion-ordered `Map`, on both sides (PO9, Q2); converted back at the end |

### 1.4 Runtime errors

A handler can end with these coded errors (docs/codes.md): `runtime.out_of_range`, `runtime.none_sent`,
`runtime.not_opaque`, `runtime.key_none`, `runtime.missing_entry`, `runtime.capacity_exceeded`,
`runtime.division_by_zero`, `runtime.beyond_exact`, `runtime.date_none`, `runtime.date_out_of_range`,
`runtime.months_out_of_range`, `runtime.ordered_none`, `runtime.instant_none`, `runtime.timeline_none`. The kind
checks without a code (`checkValue` on a value of the wrong kind) cannot be reached by a well-typed program on a
well-typed `V` (test/codes-coverage.ts, UNREACHABLE); the statement still covers them, since both sides raise them
through the same function. An error is the same when its message, `where`, code and values are the same: the step
copies all four into the violation (`src/run/step.ts`, `handle`), and `viz check` prints `where`.

### 1.5 Externals and the other answers of the environment

The calls and their order are part of the observation (O1), so PO9's results carry over: the step answers each call
where it is made, the memo of a `pure` external is the step's (outside the component, the same code on both sides),
and `checkPure` is the runtime's. The component must not call an external that the interpreter does not call, nor
call it with other arguments or at another position among the sends: the runtime would call the host's adapter, a
side effect on the world that the model does not have.

### 1.6 The statement

**PO17-C (the component).** For every program P that the typechecker accepts, with g = `viz gen`(P) loaded with its
runtime:
- `componentImpl(g).init()` equals `DslComponent(P).init()` (strictly), and gives a new object each time;
- `componentImpl(g).hasHandler(p, m)` iff `DslComponent(P).hasHandler(p, m)`;
- for every handler h of P, every `V` and `args` as in 1.2, every `choose`, and every `ctx` without `pick` (decision
  Q2), `componentImpl(g).run` and `DslComponent(P).run` give the same observation O1 to O4.

**PO17-D (the data).** `serviceFromData(g.service)` equals P's `RService` up to source positions (`loc`) and the
derived index `portByName`, which it rebuilds; `g.component.variables`, `per`, `timers`, `clocks` and `lines` equal
P's; `entryTimersOf(g.component.variables)` equals `entryTimersOf` of the interpreter's variables.

**PO17 (the step).** For every state s and every action a without an `order` list, the runtime's
`Semantics.step(s, a, answers)` and `viz run`'s give the same result, up to the options of the last row of the table
in 1.1. Proof: PO17-D makes the two `Semantics` objects equal but for the component; `step` reaches the component only
through `init`, `hasHandler` and `run` (obligation V2), and with the copy that `copyJson` makes for a component that is
not the interpreter's own, which changes no value of a well-typed state (V2); then PO17-C gives the same observation of
every call, so the same successor. An action with an `order` list is `viz run`'s and the checker's, never the
runtime's (`runtime/index.ts` builds its actions without one); with Q2's recommendation, the generated code is then
one of the orders the checker explores (section 2, G), which is what the closed loop needs: every run of the code is
a run of the model.

### 1.7 Outside PO17

- **The interpreter's agreement with the spec.** PO17 takes `DslComponent` as the reference. A divergence says the two
  differ, not which one is wrong: in #43 the interpreter was wrong once (`enum-tostring`). The spec decides; the
  checker's own soundness is not PO17.
- **The options that differ by design**: the memo policy of `pure` externals (`keepMemo` in `viz run`, forgetting in
  the runtime, F7, monitored by `checkPure`), the records of `dedup` (`keepRecords`), the clock (`scale`, `dateStart`
  against `epoch`), and the values of `new` (`fresh`). Each is the runtime's semantics, with its own place (F7, PO1,
  F5).
- **Everything around a step**: routing, one message at a time, the protocol gate, copies, the monitors, timers'
  scheduling, the transport and the HTTP adapter (PO1, PO2, PO11, PO12, PO15).
- **The execution platform**: the JavaScript engine and the TypeScript toolchain (section 6, A1 and A2).

## 2. The release today: what a first study found

The prototype (3.4) ran each handler through both sides at the interface of 1.2 on chosen inputs, and through the
conformance harness end to end. On the current release (`release/0.2`, 80314fc), eight small programs
show eight divergences, of five kinds. In the corpus, the validator finds no site of A to C, and
the five programs with an E or F site (read by hand) never reach it with none: the value is a message's instant, was
just stored, or is guarded by a `!= none` test; D's `-0` can arise at three sites of two conformance cases (`arithmetic`,
`every-form`), where the suite's JSON comparison cannot see it; G needs an `order` list, which only `viz run` and the
checker give.

| | Divergence | Interpreter (`impl.ts`) | Generated code | Seen by the conformance suite? |
|---|---|---|---|---|
| A | `f(big, 1 / z)`: an external's argument beyond 2^53, then an argument that fails | `runtime.beyond_exact` (each argument is refused as it is evaluated) | `runtime.division_by_zero` (every argument first, then `x.call` refuses) | no: it compares a violation by kind and property only |
| A' | `f(big, g(n))`: then an argument that calls another external | `g` is not called | `g` is called, then the step is refused | yes ("the runtime called 'g' more often") |
| B | `add_months(d, 1 / z)` with `d` none | `runtime.division_by_zero` (both arguments first) | `runtime.date_none` (`dateArg` refuses `d` before the second argument) | no |
| C | `d < add_months(e, 1 / z)` with `d` none | `runtime.division_by_zero` | `runtime.date_none` | no |
| D | `x = -n`, `y = x * 3` with `n = 0` | `0` (`ineg` is `0 - a`, `imul` turns `-0` into `0`) | `-0` (plain `-` and `*` inside the safe integers) | no: it compares variables as JSON, which writes `-0` as `0` |
| E | `start T at t` (and `start m[k].t at t`) with `t` none | `runtime.instant_none` with `where` = the line | the same error without `where` (`x.ref` throws it) | no: the runtime drops `where` |
| F | a timeline value none compared with `>=` | `runtime.timeline_none` with `where` | the same without `where` | no |
| G | a `for` or an aggregate whose body does not commute, with `ctx.pick` (viz run's `order`) | follows the order | takes the collection's order | no: the harness gives no order |

Three conclusions:
1. **The conformance suite is weaker than PO17.** It compares violations by kind and property, variables as JSON, no
   `where`, and never gives an order. Only A' was in its reach. Section 5 strengthens it (G6).
2. **The #43 kind of bug is not only in the generator.** Of #43's three fixes, two were in the runtime's helpers
   (`checkAssign`, `componentImpl`'s `call`) and one in the interpreter (`id`): the generator's text did not change.
   A method that only looks at the generated text cannot see them (3.4 confirms it).
3. **A to F are fixed in the generator** (and two helpers), before the validator can accept every program with no
   finding (milestone M2). Each fix keeps the generated code's speed:
   - A, A': each argument goes through `x.arg(name, value)`, which refuses a bigint at once, as the interpreter does;
     `x.call` keeps its check.
   - B, C: the operands are evaluated first, then a helper refuses a none one, in the interpreter's order
     (`dateBin(op, l, r, unit, where)`, and `calendar` taking the raw first argument and checking it after the second
     is evaluated).
   - D: negation as `0 - x` (exact for safe integers, never `-0`), and a product that can be `-0` through `imul` (the
     prototype finds three sites that can give `-0` in the corpus: two negations and one product); or decision Q1's other branch.
   - E, F: `x.ref` and `x.lineTest` take `where` and put it on the error.
   - G: decision Q2.

## 3. Methods for per-program translation validation

### 3.1 (a) Structural validation

The generated module is parsed back (or the generator emits it as a tree, a certificate) and checked to be an image of
the source under a fixed **relation** R, one rule per construct of the language. A rule is a template with holes and a
side condition: for example the rule of `e1 / e2` is "the code is `idiv(c1, c2, "line N")` where c1 is an image of e1
and c2 an image of e2, and N is the line of the operator". Each rule is backed by a **lemma**, proved once: the
template, run with the runtime's helpers, gives the observation of 1.2 that the interpreter gives for the construct,
when the holes do. The validator decides every choice the generator makes from the interpreter's definitions, not the
generator's (is this an instant? a timeline? may this integer leave the safe range?), and it accepts a choice that is
correct even if it is not the generator's: plain arithmetic only within its own interval bounds, the exact helper
always. So R is a relation, and the validator is not a second generator.

- **Trusted base:** the validator (rules, side conditions, the interval analysis), the parser of the generated
  subset, the lemmas (reviewed proofs), the runtime's handler wrapper (`componentImpl`) and helpers, and A1/A2. The
  helpers that both sides call (`iadd`, `entryOf`, `ordLess` and 22 more) are the interpreter's own functions,
  re-exported (`runtime/index.ts`): for them the lemma needs no proof of the helper, only of its use.
- **Completeness:** every program whose code is an image under R, which by construction is every program the
  generator handles, once the rules cover its forms; the prototype validates all 38 programs of the corpus and 1,800
  random programs structurally (3.4).
- **Cost:** linear in the size of the code, about 2 ms per handler in the prototype.
- **Blind spot:** a lemma that is false, and a change to a helper or to the interpreter that the text does not show.
  This is exactly #43's case, so (a) alone is not enough.

### 3.2 (b) Semantic equivalence per handler, by evaluation

Each generated handler and the interpreter are run on every input of a finite domain and compared; wide ranges are
handled symbolically (E4's bit-vector circuits).

- **Completeness fails for "every state".** PO17 quantifies over every well-typed state, not the reachable ones, and
  not the checker's small domains. The corpus has `int[0..9007199254740991]` variables, maps of several entries with
  opaque keys, ordered decimals and calendars: the product of the domains of one handler is far beyond enumeration.
  The checker's proven quotients (data independence of opaque values, PO7; the ranges of E4) are theorems about
  verdicts of the model, not about the equality of two programs: using them here needs a proof per construct that the
  generated code respects the same quotient, which is (a)'s lemma work again.
- **The symbolic route** needs a symbolic semantics of the generated JavaScript subset (property access, `Map`
  iteration, IEEE-754 on safe integers, BigInt, string order of ordered decimals, the calendar) and a symbolic
  interpreter, then an equivalence check with intermediate integers of 106 bits and more. That symbolic semantics of
  JavaScript is a trusted component larger than (a)'s validator, and the solver is 0.3's work (roadmap, "own solver").
- **What it does well:** it needs no knowledge of the generator, it sees the helpers and the interpreter (so it sees
  #43), and it is language-neutral: any backend that exposes the interface of 1.2 can be driven by the same harness.

### 3.3 (c) Hybrid

(a) for the generated text, per program, every program; plus the lemmas of (a) each checked by a bounded, exhaustive
run of (b) on a **value zoo** that covers every branch of the helpers it uses (edge values, none, the ends of ranges,
beyond 2^53, `-0`, names of `Object.prototype` members). The lemma checks run at the interface of 1.2 on one-construct
programs, so they see the runtime's helpers and the interpreter; the structural check sees the generator's choices on
every program. The conformance suite stays, with the stronger observation, as the end-to-end test.

| | (a) structural | (b) semantic | (c) hybrid |
|---|---|---|---|
| proves PO17-C for a program | yes, given the lemmas | only on finite domains; not "every state" | yes, given the lemmas |
| sees a change in a helper or the interpreter (#43) | no | yes | yes (lemma checks) |
| trusted base | validator, subset parser, lemmas | evaluator; or a symbolic JS semantics and a solver | (a)'s, plus the lemma checks as tests |
| cost per program | linear, milliseconds | exponential in the domains | (a)'s; the lemma checks once per build |
| another target language | new rules and lemmas for the target; the architecture carries over | the harness carries over unchanged | rules per target; lemma checks and conformance carry over |
| O7 (the generator once for all) | R is the generator's specification: the proof is "gen(P) ∈ R(P) for every P", by induction | gives no specification to prove against | as (a) |

### 3.4 The feasibility prototype

Outside the repository, without changing it: a structural validator (about 560 lines, TypeScript's parser used for
the prototype only), lemma checks (100 lines), interface probes, and a mutation runner.

- **Corpus** (the 16 components of the 8 examples, the 20 conformance cases, the 2 exactness cases): 38 programs, 90
  handlers. Every one is an image under the rules: **0 structural findings**. With the side conditions, 32 have no
  finding; 6 have findings of the classes of section 2 (E/F's missing `where` in 5 programs, among them both
  `htlc-deadline` components, where a `!= none` guard makes it unreachable but the rule cannot know it; G's order in
  `collections`). With the strict observation of Q1, 30 (D's `-0` in `arithmetic` and `every-form`). 86 distinct
  rules were used, 1,346 times. Time: 160 ms for the 38 programs.
- **Random programs** of the six differential generators (seeds 1 to 300 each): 1,800 programs, 4,120 handlers, **0
  structural findings**; findings only of classes P (210 collection programs) and W (176 timed programs); 2.2 s.
- **The probes A to G**: each is a finding of its class. One finding is spurious (C's second, on a date assigned
  earlier in the handler: the side condition does not follow the flow); after the fixes of section 2 the side
  conditions go away with it.
- **Mutations of the generator** (a copy): 22 mutations, among them each #43 divergence written into the generator
  (an enum value resolved with `in`, an ordered assignment checked as a send, an external's argument passed as a
  float), plain arithmetic beyond 2^53, wrong interval bounds, the order of a keyed send, a `for` over the live
  collection, `!=` loose, a rounding mode, a line off by one, an entry's timers not disarmed, `and` as `||`, the
  branches of an `if` swapped, a date added with plain numbers, `<` as `<=`, an initial value, a key's type, ordered
  values compared as strings, `cancel` of an absent entry refused, a sum's `where` dropped, an instant field not seen
  as an instant. **All 22 rejected**; 19 by the corpus alone, 3 only by three programs written for rule coverage
  (a product unsafe only through its negative end, a sum unsafe only through its capacity, two instant fields
  compared): the gate needs rule coverage, not only the corpus (G4).
- **The three #43 fixes reverted** in a copy of the sources (`checkAssign` without ordered, `call` without the bigint
  check, the interpreter's `in`): the generated text is unchanged, so the structural check stays green, and **each
  revert fails its lemma check** (`assign.ordered`, `call.beyond`, `id.enum.*`). On the current release the lemma
  checks pass, except the strict `-0` one (D).

## 4. The obligations

Each with its method and gate (section 5). V1 to V12 are proved once; V13 is the theorem they give; V14 and V15 are
the gates; V16 is O7.

- **V1. The statement.** Section 1, with Q1 and Q2 decided. *Method:* review.
- **V2. The reduction to the component.** `Semantics` reaches the component only through `init`, `hasHandler`, `run`
  and `isOwnComponent`, and in its constructor `declaration?.()`, whose clocks are the fallback when the options give
  none (`step.ts`, the constructor): the runtime passes its clocks from `generated.component` (PO17-D), and the
  interpreter's `declaration` gives P's, so both build the same clocks; for a component not its own, `copyJson` changes no value of a well-typed state (it changes
  `-0`, which a well-typed state does not hold under Q1's recommendation, and nothing else that a state holds).
  *Method:* proof by inspection of `step.ts`, plus a test that runs the corpus with a component wrapped in a proxy
  that records every property read (`declaration` included); the interpreter's `declaration().clocks` is compared
  with `generated.component.clocks`, an absent value on either side counting as no clocks (the generated component
  has no `declaration`: the runtime passes its clocks through the options). *Gate:* the proxy test.
- **V3. The module's data (PO17-D).** `fromData(toData(x)) = x` on the values a service holds (records without
  `undefined` and `loc`, `Map`, `Set`, arrays, strings, numbers, booleans, null), and `js` is JSON with four escapes
  inside strings, which `JSON.parse` and a JavaScript literal read back as the same string. *Method:* proof by
  induction on the value, plus the validator's comparison on every program. *Gate:* G1.
- **V4. A closed module.** The module imports only its runtime, only helper names the rules know, under their own
  names; its top level declares only `T0…Tn` (type data), `service`, `component`, `generated` and types; inside a
  handler, the identifiers are `v`, `a`, `x`, `k`, `e`, `n`, `any`, `every`, `terms`, the helpers, the `Ti`, and loop
  variables `l<i>_<name>`, each bound once; every name of the source appears only inside a JSON string. So each name
  in a template means what the lemma says, and no source name can capture or shadow one. *Method:* proof; the
  validator checks it per module. *Gate:* G1, G2.
- **V5. Erasure.** Parentheses, `as T`, type annotations and type declarations do not change evaluation. *Method:*
  named assumption A2 (the TypeScript toolchain), with the generated modules typechecked under `tsc --strict` and run
  through `tsx` in CI, as today.
- **V6. The value invariants.** A well-typed `V` and `args` as in 1.3; an `Int` is a number iff it is a safe
  integer (every helper returns `normInt`); plain `+`, `-`, `*` on safe integers whose exact result is safe are exact
  (IEEE-754 doubles hold every integer up to 2^53 exactly). With Q1 strict: no value of a state is `-0`. Its routes
  in are the handlers' arithmetic (the generator, M2) and the messages (already normalized where they are received,
  item 11). The answers of externals are not a route: they are booleans at every supported boundary (the runtime
  refuses another answer with `runtime.adapter_not_boolean`, and `viz run` a trace result that is not a boolean); the
  step still turns a `-0` answer into `0`, a guard for a direct caller of `Semantics.step` that breaks `Answers`,
  outside the statement. *Method:* proof, one case per route (handler values, messages, `init`). *Gate:* the
  conformance case of D and item 11's `-0` pass for messages.
- **V7. The interval analysis.** The validator's bounds over-approximate every value the interpreter computes for an
  integer expression (rules R30 to R33). *Method:* proof by induction on the expression, one case per operator;
  `round_div`'s bound `|a| + 1` and `%`'s `min(|a|, |b|)` with their arithmetic. *Gate:* the mutations of G2 that
  shrink a bound.
- **V8. The store correspondence.** During a run, the generated side's `v` is the interpreter's `st` (the same keys,
  the same values, collections in run form on both sides), `a[i]` is the parameter i, `x.key` and `x.inst` are the
  key and the instance key, and each `l<i>_<x>` is the loop variable x. Every rule preserves it. *Method:* proof.
- **V9. The expression lemmas** R1 to R45 (4.1). *Method:* proof per rule; bounded check per rule on the value zoo.
  *Gate:* G3.
- **V10. The statement lemmas** R46 to R62 (4.1), and sequencing: a list of statements is the list of their images,
  in order, and an abrupt end of one ends both runs with the same value (the generated code has no `try`; the
  interpreter catches only `RuntimeErr`, to set `where`, as the helpers `checkSend`/`checkField` do). *Method:*
  proof; bounded checks. *Gate:* G3.
- **V11. The handler wrapper.** `componentImpl.run` copies `V` (shallow, and each collection into a new `CollRun`),
  records sends and timer operations in order, gives `at` = the sends so far, converts collections back; `init` is a
  new object from a JSON literal equal to the source's initial values; `hasHandler` reads own properties only.
  *Method:* proof against `DslComponent.run` line by line (both are short: about 55 and 20 lines). *Gate:* G3.
- **V12. Evaluation order.** After M2, every template evaluates its holes in the interpreter's order and raises its
  errors at the interpreter's points, so no side condition of class O remains. *Method:* part of each lemma.
- **V13. Soundness of the validator.** If the validator accepts (P, code), PO17-C holds for that code. *Method:*
  induction on the handler's syntax tree, from V4 to V12. This is the theorem that makes per-program validation a
  proof.
- **V14. Completeness on the corpus.** The validator accepts every program of G1. *Method:* the gate itself.
- **V15. Sensitivity.** Every mutation of G2 is rejected. *Method:* the gate itself.
- **V16. O7, the generator once for all programs.** For every well-typed P, the validator accepts (P, gen(P)).
  *Method:* induction over `gen/ts.ts`'s cases, each shown to emit an image under its rule with its side condition
  met; then V13 gives PO17-C for every program, and per-program validation stops being the link (it stays as a
  check, O7). *Gate:* the proof's review; G1 to G5 stay.

### 4.1 The rules

Each rule: the construct, the generated form (after erasure), and what the lemma must show beyond the obvious. `w` is
`"line N"` of the construct, `[[e]]` the image of e. Helpers named in **bold** are the interpreter's own functions
(re-exported), so the lemma is only about their use.

**Atoms and names.**
- R1 int `n`: the literal n. R2 bool. R3 none: `null`. R4 duration: its ms. R5 date literal: its unit index (`idx`).
- R6 identifier, by the interpreter's order: a loop variable `l<i>_<x>`; a parameter `a[i]`; the key `x.key`; the
  instance key `x.inst`; a variable `v["x"]`; else the enum literal `"x"`. Side condition: at most one binding (the
  typechecker's `type.name_hidden`). The lemma covers the own-property rule of #43: `v` holds exactly the declared
  variables as own keys.
- R7 `new`: `x.fresh("T")`. R8 `now(D)`: `x.today("D")`.

**Integers (F4).**
- R9 to R11 `+`, `-`, `*`: `iadd`, `isub`, `imul([[l]], [[r]])` respectively (**exact**), the helper of that operator
  and no other, always; or plain `[[l]] op [[r]]` when the validator's
  bounds lie within the safe integers, and (Q1 strict) for `*` when the product cannot be `-0`.
- R12 `/`, R13 `%`: `idiv`/`imod([[l]], [[r]], w)` (**exact**). R14 unary `-`: `ineg` or, after M2, `0 - [[e]]`
  within the safe integers. R15 to R17 `min`, `max`, `abs`: `imin`/`imax`/`iabs`. R18 `round_div`: `roundDiv(…, mode,
  w)`. R19 comparisons `<`…`>=` of integers: plain. R20 `==`, `!=`: `===`, `!==` on every kind but instants and
  timeline values (the lemma: the interpreter's `===` on the same values); a comparison of two instants is R39 and of
  two timeline values R41, through the clock's or the timeline's `test` (an observable call, O1), and a comparison
  with none is R38 or R40.

**Booleans.** R21 `not`: `!`. R22 `and`, R23 `or`: `&&`, `||` (short-circuit on both sides).

**Externals.** R24 `f(e1, …)`: `x.call("f", [[[e1]], …])`, after M2 `x.call("f", [x.arg("f", [[e1]]), …])`. The lemma
covers O1: one call, the same arguments, `at` = the sends so far; a bigint argument refused at the interpreter's
point.

**Collections (F3).**
- R25 `m[k].f`: `entryOf(v["m"], checkKey(T, [[k]], "m", w), "m", w)["f"]`. R26 `k in c`: `collHas(…, checkKey(…),
  isMap)`. R27 `size(c)`: `collSize`. R28 `exists`/`all`/`count`, R29 `sum … where`: an immediately called arrow
  function over `collKeys(v["c"], isMap)` (a copy of the keys at the start, in the collection's order), with the
  bound name as a fresh `l<i>_<x>`; `sum` through `sumOf` (exact, order-free).

**Interval analysis (V7).** R30 the bounds of a name (declared range; a loop variable has the key's range), R31 of a
field, `size`, `count` and `sum` (capacity times the term's bounds), R32 of `-`, `min`, `max`, `abs`, `round_div`,
R33 of `+`, `-`, `*`, `/`, `%`.

**Ordered values (F6).** R34 `<`…`>=`: `ordLess([[l]], op, [[r]], w)` (**shared**).

**Dates (F5b).** R35 `+`, `-` with a duration in units: `iadd(dateArg…)`, after M2 `dateBin(op, [[l]], [[r]], unit,
w)`. R36 comparisons other than `==`/`!=`: the same helper. R37 the calendar functions: `calendar(name, …, spec, w)`;
after M2 the none check after both arguments.

**Instants (F5).** R38 compared with none: `[[t]] === null` for `==`, `[[t]] !== null` for `!=` (side condition: t a
stored instant, a name or a field).
R39 compared: `x.test(ref(l), op, ref(r))`, `ref` being `{ base: "now", off: 0 }` for `now`, `x.shift(ref(l), ±[[d]])`
for an offset, `x.ref([[t]])` for a stored one (one argument since M2, which moved the message and code to
the users of the reference: `x.test`, `x.lineTest`, `x.start`, `x.arm`; `where` goes with `x.lineTest`, `x.start` and
`x.arm` only: `x.test` has none, as the interpreter's comparison of two instants raises `runtime.instant_none` without
one, and the step keeps it absent). After M2 `x.ref` never throws: a none is a null reference (`x.shift`
keeps it null), so both operands are evaluated first and `x.test` refuses a null one (`runtime.instant_none`), the
interpreter's order (K: `t == now + m[k].d`, `t` none, `k` absent, is `runtime.missing_entry` on both sides).
`start T at` and the timer of an entry refuse it in `x.start` and `x.arm`, with `where` (E).

**Timelines (F6b).** R40 compared with none: as R38. R41 compared: `x.lineTest("H", lref(l), op, lref(r), w)`, with
`lref` as `ref`; after M2, the none check with `where` after both sides (F, L), as in R39.

R42 to R45 are kept free for the forms M2 adds (`x.arg`, `dateBin`, the new `calendar` and `ref`).

**Statements.**
- R46 assignment of a variable: `v["x"] = checkAssign(T, [[e]], "'x'", w)`. The lemma covers none for opaque, date
  and ordered (#43's `ordered-none`).
- R47 assignment of an instant: `null`, `x.store(ref(e))` for `now ± D` (side condition: the base is `now`; T2), or
  `[[e]]`. R48 of a timeline value: the same with `x.lineStore("H", lref(e))`.
- R49 `send p!m(…)`: `x.send("p", "m", [checkSend(Ti, [[ei]], "field 'f' of p!m", w), …])`; R50 keyed: a block that
  checks the key first, as the interpreter.
- R51 `m[k] = { f: e, … }`: a block: the key, then `mapPut(v["m"], k, { "f": checkField(…), …, "t": null }, "m",
  max, w)`, the fields in the source's order, every timer of the entry disarmed; an instant field by R47.
- R52 `m[k].f = e`: the key, `entryOf`, then the field. R53 `remove`: `collRemove`. R54 `add`: `setAdd`.
- R55 `for x in c { … }`: `for (const l<i>_x of collKeys(v["c"], isMap)) { … }`: the keys present at the start, in the
  collection's order, which is the interpreter's order without `pick` (Q2).
- R56 `if c { … } else { … }`: `if ([[c]]) { … } else { … }`, the `else` written only when the source has one.
- R57 `start T after d`: `x.start("T", { base: "now", off: [[d]] }, w)`. R58 `start T at t`: `x.start("T", ref(t),
  w)` (E). R59 `start T at d`, d a date: `x.startDate("T", [[d]], spec, w)` (**`dateTimer`**, shared). R60 `cancel T`:
  `x.cancel("T")`.
- R61 `start m[k].t …`: a block: the key, `entryOf`, then `e["t"] = x.arm(at, what, w)` (**`armAt`**; after M2 a none deadline is refused in `x.arm` with the
  interpreter's message `what` and `where` `w`, E2). R62 `cancel m[k].t`:
  the key, `entryIf`, and the field set to `null` only if the entry exists.

**The module.** R63 imports (V4). R64 the type data `Ti` (each the JSON of the type a template names). R65 the
service data (V3). R66 the component's `name`, `variables`, `per`, `timers`, `clocks`, `lines`, `collections`.
R67 `init`. R68 the handler keys and the handler form `(v, a, x) => { … }`. R69 (item 9) the reads: `reads` present
exactly when the component defines one, its keys, and each read the form `(v, a, x) => checkRead(T, [[e]], "the read 'N'",
w)`, `e` its expression under R1 to R45, its parameters the values of `a` (**`checkRead`**, shared).

## 5. The gates

- **G1. Validation of the corpus.** Every program of the corpus validated with no finding: the examples, the
  conformance cases, the exactness cases, and the random programs of the six differential
  generators at fixed seeds (the conformance suite runs 100 of `generate.ts`; the prototype ran 300 of each in 2.2 s,
  so 300 each is cheap). A program the validator rejects fails the gate; it is never skipped.
- **G2. Mutation of the generator.** A fixed list of mutations of `gen/ts.ts`, each applied to a copy, each rejected
  by G1's programs or G4's. At least: the 22 of 3.4; each fix of M2 reverted (A to F as they are today); and one per
  rule of 4.1 that changes its template (a helper swapped, an argument dropped or reordered, a literal changed).
- **G3. The lemma checks.** One bounded exhaustive check per rule whose lemma rests on a helper, the wrapper or the
  interpreter, at the interface of 1.2, strict. The three fixes of #43 each reverted in a copy of the sources must
  fail one (3.4: they do). Also: every helper that the rules mark as shared is the same function object in the
  runtime and the interpreter.
- **G4. Rule coverage.** Every rule of 4.1, and every branch of a side condition or a bound (R30 to R33), is used by
  at least one gate program; the gate prints the uncovered ones and fails on any. 3.4 shows why: three of 22 mutations
  survived the corpus alone.
- **G5. Validation in `viz gen`** (Q5): `viz gen` writes no module that the validator rejects
  (`gen.validation_failed`, with the rule and the line), so every user's program is validated, not only the corpus.
- **G6. The conformance suite, kept and strengthened.** A violation is compared by kind, property, code, message and
  `where`, and its `values`, each compared by presence as well as value (a field on one side only is a difference: E
  and F are exactly that); variables strictly (`-0`); and the calls of externals by name, arguments and position
  among the sends, not only by their number (a call `f(2)` for `f(1)` with the same scripted answer is a difference). A conformance case per
  divergence of section 2, as #43 did.

## 6. What remains assumed, and how it is named

Each enters the assumption ledger of the design ("The closed loop") as *assumed, named*:

- **A1. The JavaScript engine** conforms to ECMA-262 for the subset the rules use: property access on plain objects,
  `Map` insertion order, left-to-right evaluation of arguments and array literals, `===`, IEEE-754 arithmetic on safe
  integers, `BigInt`, `for … of` over an array. Named as "the engine (Node.js ≥ 20, the `engines` field)".
- **A2. The TypeScript toolchain** erases types without changing the evaluation of that subset (no down-level
  transform of `BigInt`, `const` or `for … of`: target ES2020 or later). Named as "the toolchain that compiles the
  module".
- **A3. The runtime the module loads** is the version it was generated for. Today a module records the vizlang
  version in its header only. Recommendation (Q6): the module exports its version and the runtime refuses another, so
  A3 becomes monitored.
- **A4. The host leaves the shared built-ins alone**: no change to `Object.prototype`, `Map`, `Array` or `JSON` while
  the runtime runs. Named.
- **A5. The interpreter is the reference** (1.7). Its agreement with the spec is the checker's soundness, not PO17.
- The adapters' honesty about externals stays where PO9 and F7 put it.

## 7. Milestones and a rough size

| | Milestone | Size |
|---|---|---|
| M1 | This document reviewed, Q1 to Q8 decided | — |
| M2 | The fixes of section 2 (generator, `x.arg`, `dateBin`, `calendar`, `x.ref`/`x.lineTest` with `where`, `-0`), a conformance case per divergence, G6's stronger comparison, a regenerated corpus; a module of this version needs this version's runtime (as item 10) | about 200 lines changed, 7 cases |
| M3 | The lemma document: V2 to V12, one lemma per rule of 4.1 (about 65), each with its proof; reviewed | the largest part: about 1,200 lines of proof |
| M4 | The validator in the package: a parser for the generated subset (no TypeScript at run time), the rules, the side conditions, the bounds; `viz gen` runs it (Q5). **Done**: `src/gen/validate/` (the parser about 470 lines, the rules about 600), `test/po17-validate.ts` | about 900 lines and their tests |
| M5 | The gates G1 to G4 in `npm run check`: corpus and seeds, the mutation list, the lemma checks, rule coverage. **Done**: `test/po17-gates.ts` (part of `npm test`), its programs in `test/po17-programs.ts`. G1: 1,877 programs (68 of the corpus, 9 of the gate's own, seeds 1 to 300 of each of the six generators), no finding, none skipped, about 2 s. G2: 90 mutations (the 22 of 3.4, M2's fixes and F1's guard reverted, one or more per rule R1 to R69, R30 to R33 included), each printed with the rules it targets and the program and finding that reject it; 17 are rejected only by the gate's own programs. G3: the lemma checks on a copy of the sources, and #43's three fixes reverted in copies, each failing its check (`call` alone fails the new `call.helper`); the 27 helpers a module may import and `dateTimer`, `armAt` are the interpreter's functions (or, `checkAssign` and `checkSend`, the runtime's own). G4: R1 to R69 and 63 branches the validator counts (the cases of the bounds R30 to R33, the branches of SC-F1, of R24's `mayBeBig`, of R38's stored instant, of the offsets, the forms of R6, R47, R48, R58, R61), all used; 13 only by the gate's own programs. About 9 s, most of it the five lemma runs (in parallel) | about 500 lines |
| M6 | O7: the proof that `gen/ts.ts` always emits an image under R (V16); afterwards the validator stays as a check. **Draft for review**: docs/design/po17-o7.md, by induction over the generator's cases (lemmas L1 to L6: the printing, the composition of the templates, the agreement of the bounds, the dispatch, the locals, the exact forms always accepted), with `test/po17-o7.ts` (part of `npm test`, about 2 s). It closes for every case but three findings, each shown by a program `viz gen` handles wrongly: F2 (`-0` from the parser's integers and zones: R65, R67 refuse, and the interpreter's `init` holds `-0`), F3 (a negated timeline offset, which the typechecker takes and R45 does not), F4 (a broker on a port named `loc` or `__proto__` loses its freedoms in the module's data unseen by R65; `portByName` is refused). No generator change is needed; the fixes, applied as the owner decided, are in the parser, the typechecker and the validator's R65 (po17-o7.md section 8, A to C), so V16 holds for every well-typed program | about 500 lines of proof; may suggest small changes to the generator so that each case is one rule |

M2 can start right after M1 and is independent of M3. M4 needs M2 (otherwise the validator rejects programs with the
side conditions of section 2) and M3's rule list. The prototype suggests the risk is in M3's review, not in feasibility.

## 8. Decisions for the owner

**Decided (owner, 2026-12-14): every recommendation below is taken**: Q1 (a), Q2 (a), Q3 yes, Q4 (a), Q5 (a), Q6
yes, Q7 (a) now, Q8 (a).

- **Q1. `-0`.** (a) Strict equality, and the generator never makes `-0` (negation as `0 - x`, a product that can be
  `-0` through `imul`), or (b) equality up to `-0 = 0`, which needs a proof that nothing downstream tells them apart
  (the item 11 self-check does, with `Object.is`; `copyJson` normalizes it at the next step but not in that step's
  result and sends). **Recommended: (a)**: two lines of the generator against a proof about every consumer.
- **Q2. The order of a `for`, and of an aggregate, with `ctx.pick`.** (a) PO17 is stated for the canonical order (no `order` list), which
  is the only one the runtime uses and one the checker explores, so every run of the code is a run of the model; or (b)
  the generated code takes `pick` too. **Recommended: (a)**: (b) adds a choice the runtime never makes to every
  generated loop and aggregate.
- **Q3. `where` in the observation.** **Recommended: yes**, and the generator gives it (E, F): it is part of the step's
  result and of `viz check`'s message.
- **Q4. Evaluation order (A to C).** (a) Fix the generator so the templates follow the interpreter's order, or (b)
  keep the code and validate only programs whose side conditions hold. **Recommended: (a)**: with (b) and Q5, `viz gen`
  would refuse ordinary programs such as `add_months(d, x / y)`.
- **Q5. Where per-program validation runs.** (a) In `viz gen`, which refuses to write a module that fails, or (b) in
  CI on the corpus only. **Recommended: (a)**: PO17 is per program, and the user's program is not in the corpus; the
  cost is milliseconds.
- **Q6. The runtime's version.** Make A3 monitored: the module exports the vizlang version it was generated by, and
  the runtime refuses another. **Recommended: yes.**
- **Q7. How the lemmas are proved.** (a) Written proofs, reviewed, each with its bounded check (G3); or (b) a proof
  assistant. **Recommended: (a) now**, in the style of the other proof documents; (b) can follow for O7, as a tool of
  development only (no runtime dependency), if the owner wants a machine-checked proof of the generator.
- **Q8. The validator's input.** (a) Parse the text that is written, with a parser of the generated subset in the
  package, and in CI a differential check of that parser against TypeScript's; or (b) the generator emits a tree that
  the validator checks, and a printer writes the text (the printer then joins the trusted base). **Recommended: (a)**:
  it checks the code that actually runs, the reason O7 gives for validation first.

## 9. For the reviewer

1. Check 1.1's claim that `Semantics` reaches the component only through `init`, `hasHandler`, `run` and
   `isOwnComponent` (`src/run/step.ts`), and that the runtime never builds an action with an `order` list.
2. Check the observation of 1.2 against what `handle` in `step.ts` copies out of a run (the calls with `at`, the
   sends, the timers, an error's message, `where` and code).
3. Check the table of section 2 against `gen/ts.ts` and `check/impl.ts`; each row has a probe in the prototype.
4. Check that the rule list of 4.1 covers every case of `expr` and `stmts` in `gen/ts.ts` and of `eval`, `exec` and
   `collection` in `impl.ts`.
