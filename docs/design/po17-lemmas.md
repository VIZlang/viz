# PO17 M3: the lemmas (the proofs)

Milestone M3 of PO17 (docs/design/po17-proof.md, section 7): the obligations V2 to V12 stated and proved, one lemma per
rule R1 to R69 of po17-proof.md 4.1, the theorem V13 assembled from them, and a bounded check per lemma
(`packages/vizlang/test/po17-lemmas.ts`). **Status: draft for review.** Writing the proofs found one that did not close, finding F1 (section 9): a
real divergence of the generated code from the interpreter in the plain forms of `+`, `-` and `*`. It is fixed in the
generator (PR #54, by decision Q4), so every proof below closes on the generator with that fix; the validator of M4
checks its side condition (SC-F1) all the same.

The proofs are written by inspection and induction, in the style of po9-proof.md and at14-proof.md (decision Q7 (a)).
They cite functions by name. They are about the code after M2 (PR #51, branch `fix/po17-m2`, commit 142ec74, not yet
in `release/0.2` when this was written): `src/gen/ts.ts` (`generateTs` and its inner functions), `src/check/impl.ts`
(`DslComponent` and the shared helpers), `src/runtime/index.ts` (`componentImpl`, `checkAssign`, `checkSend`),
`src/run/step.ts` (`Semantics`), `src/gen/model.ts` (`toData`, `fromData`, `serviceFromData`), and, for the side
conditions that the language guarantees, `src/lang/typecheck.ts` and `src/lang/parser.ts`.

## 0. Notation

- **I** is the interpreter: `DslComponent.run` and the methods it calls (`exec`, `collection`, `entryTimer`, `eval`,
  `timeOf`, `lineOf`, `handleOf`, `lineHandleOf`, `isTime`, `lineName`, `keys`). **G** is the generated side: the
  handler function that `generateTs` writes, run by `componentImpl(g).run` with the handler context `x` it builds.
- `[[e]]` is the text `generateTs`'s inner function `expr` writes for expression e; `[[s]]` the lines `stmts` writes
  for statement s. On the generator's side, `bounds`, `safe`, `negZero`, `mayBeBig`, `ref`, `lref`, `instant`,
  `fieldValue`, `keyExpr`, `isTime` and `lineName` are the inner functions of `generateTs` (written isTime_G,
  lineName_G where they must be told apart from I's methods of the same name).
- `w` is the string `"line N"`, N the line of the construct's AST node (`e.loc.line` for an expression,
  `s.loc.line` for a statement); on both sides it is computed from the same node, so it is the same string.
- `T` in a template is the constant `Ti` that the module declares for a type (R64): the JSON of the `RType` the
  interpreter uses at that point.
- **MAX** = 2^53 − 1. *safe*: an integer in [−MAX, MAX]. An *Int* is a number or a bigint (`impl.ts`, `Int`).
- `≡` is the strict equality of po17-proof.md 1.2: numbers by `Object.is` (so `-0` ≢ `0`), a bigint is not a number,
  `undefined` is not absent, records by their own keys in order, arrays element by element, `Map`s by entries in order;
  a thrown `RuntimeErr` by its message, `where`, `code` and `values`; any other thrown value by identity.
- An **outcome** of running a piece of code is either a normal end (a value, for an expression) or a thrown value,
  together with the **log**: the sequence of calls to the environment it made (O1: `choose` with name, arguments and
  `at`; `fresh`; each clock's and each timeline's `make` and `test`, with their arguments).

## 1. The setting

### 1.1 The hypotheses

PO17-C is stated (po17-proof.md 1.2 and 1.6) for well-typed inputs. The proofs use exactly these hypotheses, called H:

- **H1 (the program).** P is accepted by the parser and the typechecker. In particular: no integer literal beyond MAX
  (`syntax.integer_too_large`, `parser.ts`); no name hides another (`type.name_hidden`: a key, a parameter, a loop or
  aggregate variable never has the name of a variable, of the instance key, of another binding in scope, or, for a key,
  loop or aggregate variable, of an enum value); `__proto__` names no variable, field or enum value
  (`type.reserved_name`); only a stored instant or timeline value is compared with none (`type.none_stored_only`); the
  offset of a timeline value is an integer literal or an int variable, parameter or field (`type.timeline_offset_form`);
  an instant takes only a constant duration offset (`type.time_arithmetic`); the key of a contract and the type of
  `per` are opaque types.
- **H2 (the variables).** `V` has one own key per declared variable and no other, in declaration order, each holding a
  value of its declared type as in po17-proof.md 1.3: an int in its range, a date index in its range or none, and so
  on. A map is a list of `[key, record]` pairs and a set a list of elements, with distinct keys of the key type and at
  most `max` entries; a record has every field of the map's type, each of its field type, and every timer of the type,
  each `null` or a handle.
- **H3 (the message).** `args` has one value per field of the message, each of its field's type (never none for a
  date, ordered or opaque field; an instant or a timeline value is a number).
- **H4 (no `-0`).** No number in `V`, `args`, `ctx.key`, `ctx.inst`, `ctx.today` or an answer of the environment is
  `-0` (decision Q1; V6 shows that a step keeps this).
- **H5 (the context).** `ctx` gives a clock when the component uses time, a counter for each timeline it reads, a
  `today` for each date clock, and `fresh` when it uses `new` (as `Semantics.handle` builds it). It has no `pick`
  (decision Q2). `ctx.key` and `ctx.inst` are values of the key type when the handler has a key or the component is
  `per`.
- **H6 (the environment).** `choose`, `fresh`, the clock and the counters are the same on both runs, and each answers
  (or throws) as a function of the sequence of calls made to the environment so far. This is how both `viz run` and the
  runtime use them (the step answers each call where it is made, PO9), and it is what makes "the same log" imply "the
  same answers".
- **A1, A2, A4** of po17-proof.md section 6: the engine, the toolchain, a host that leaves the built-ins alone.

### 1.2 Configurations and the correspondence (V8)

A run of I is in a configuration σ = (st, env, sends, ops, log): `st` the object `run` made (`{ ...vars }` with every
collection as a `CollRun`), `env` the map of bindings, `sends` the list `this.sent`, `ops` the list `this.timerOps`.
A run of G is in a configuration γ = (v, a, Λ, sends_x, timers_x, log): `v` the object `componentImpl.run` made, `a`
the arguments, Λ the JavaScript bindings of the loop and aggregate variables in scope, `sends_x` and `timers_x` the
lists the context `x` appends to.

**Definition (σ ~ γ).** At a point of the handler where the generator's map `locals` binds each source name x in scope
to the JavaScript name `l<i>_x`:
1. `st` and `v` have the same own keys in the same order and ≡ values; a collection is a `CollRun` on both sides with
   ≡ entries in the same order (records ≡, element order equal);
2. `env(p_i) ≡ a[i]` for the i-th parameter; `env(k) ≡ x.key` for the handler's key name k; `env(q) ≡ x.inst` for the
   instance key's name q; `env(x) ≡ Λ(l<i>_x)` for each loop or aggregate variable x in scope;
3. `sends ≡ sends_x`, `ops ≡ timers_x`, and the two logs are equal.

### 1.3 The form of the lemmas

**Expression lemma E(e).** For all σ ~ γ satisfying H: `eval(e)` in σ (for an instant or timeline sub-term, `timeOf`,
`lineOf`, `handleOf` or `lineHandleOf`, as the lemma says) and `[[e]]` in γ have ≡ outcomes, extend the log by the
same calls, and leave σ ~ γ (an expression changes neither `st` nor `v`, nor the sends or timers: P1 below).

**Statement lemma S(s).** For all σ ~ γ satisfying H: running `exec([s])` from σ and `[[s]]` from γ either both end
normally in configurations σ' ~ γ', or both throw ≡ values after the same log.

Each lemma is proved by induction on the syntax: its hypothesis (IH) is E or S for the proper sub-terms of the construct
(for a `for`, S for the body, applied once per iteration, by an inner induction on the iterations, which are finite:
the keys are copied at the start).

Three facts used throughout:

- **P1 (expressions are pure but for the log).** No case of `DslComponent.eval` writes `st`, `sends` or `timerOps`
  (inspection: its only writes are to `env`, for an aggregate's variable, restored before it returns); no template
  of `expr` writes `v`, `x.send`, `x.start`, `x.cancel` or `x.arm` (inspection: the expression templates call only
  `x.call`, `x.arg`, `x.fresh`, `x.today`, `x.ref`, `x.shift`, `x.test`, `x.lineTest`, the pure helpers and
  `collHas`, `collSize`, `collKeys`, `entryOf` that read). An aggregate's IIFE binds only its own `const`/`let` names.
- **SH (shared helpers).** The helpers the templates call that are marked shared in 4.1 (`checkField`, `checkKey`,
  `collHas`, `collKeys`, `collRemove`, `collSize`, `entryIf`, `entryOf`, `mapPut`, `setAdd`, `sumOf`, `iadd`, `isub`,
  `imul`, `ineg`, `iabs`, `imin`, `imax`, `idiv`, `imod`, `roundDiv`, `calendar`, `dateArg`, `dateBin`, `ordLess`,
  and `dateTimer`, `armAt`, `checkValue` called inside the context) are the interpreter's own function objects:
  `runtime/index.ts` re-exports them from `check/impl.ts` (`export { … } from "../check/impl.js"`), and the bounded
  check `shared helpers` asserts the identity. Each is deterministic and reads only its arguments (inspection; none
  reads a module variable but the constants `MAXB` and the regular expression of `dateArg`). So a call of a shared
  helper with ≡ arguments has ≡ outcomes, and the in-place ones (`mapPut`, `setAdd`, `collRemove`) change ≡
  collections in the same way. A type argument `T` is the JSON of the interpreter's `RType` (V3); the helpers read a
  type only by its properties (`k`, `lo`, `hi`, `values`, `name`, `n`, `g`, `a`, and `typeName`, `format` of it), so a
  structurally equal type gives the same outcome.
- **LR (left to right).** JavaScript evaluates the arguments of a call, the elements of an array literal and the
  properties of an object literal from left to right, the operands of a binary operator left then right, and `&&`,
  `||` with short circuit (A1). The interpreter's `e.args.map(…)`, `s.args.map(…)`, `for (const f of s.fields)` and
  `let l = …, r = …` evaluate in the same orders.

## 2. The frame: V2 to V8 and V11

### V2. The reduction to the component

**Statement.** `Semantics` reaches the component only through `init`, `hasHandler`, `run`, the test `isOwnComponent`,
and, in its constructor, `declaration?.()`; and for a component that is not the interpreter's own, the copy that
`share` makes of the variables (`copyJson`) changes no value of a state satisfying H2 and H4.

**Proof.** The constructor of `Semantics` keeps the component in `this.impl` (type `Pick<ComponentImpl, "init" |
"hasHandler" | "run">`). The references to it in `step.ts` are: `isOwnComponent(impl)` and `impl.declaration?.()` in
the constructor; `this.impl.init()` in `initial`; `this.impl.hasHandler` at the two places where a message is taken
(a delivery and a receive); `this.impl.run(…)` in `handle`. There is no other (every other use of the component's
data goes through the options: `timers`, `entryTimers`, `clocks`, `lines`, `per`, which PO17-D covers). The value of
`declaration?.()` is used only for the clocks and timelines the options do not give: the runtime gives them from
`generated.component` (`Runtime`'s constructor), and the interpreter's `declaration()` is P's component, whose clocks
and timelines PO17-D equates with `generated.component`'s. `isOwnComponent` answers false for `componentImpl`'s
object (it is not in the `WeakSet` the interpreter's constructor fills), so `this.ownVars` is false and `share` copies
`v` with `copyJson`, which keeps every string, boolean, `null`, finite number other than `-0`, array and plain object,
writes an own `__proto__` as data, and drops `undefined` properties. A state under H2 holds only such values: no
`undefined`, no function, no non-finite number, and no `-0` (H4 and V6). So the copy is ≡ the state. `handle` passes
`run` the same arguments on both sides (the same code, with equal service data by PO17-D), reads back `out.vars`,
`out.sends`, `out.timers`, and from a thrown value its message, `where` and `codedOf` (code and values), and rethrows
`NeedWatch`, `NeedOrder`, `NeedTest`, `Disabled`, `AnswerStop` and a `NeedChoice` it caused: exactly O1 to O3. The
runtime builds no action with an `order` list (no use of one in `runtime/index.ts`), so Q2's restriction is the
runtime's own behaviour. ∎

*Check:* `V2.reduction` wraps `componentImpl(g)` in a `Proxy` that records every property read, explores three levels
of a program through a `Semantics` on it and through one on the interpreter, and compares every step result strictly;
the reads are a subset of `init`, `hasHandler`, `run`, `declaration`.

### V3. The module's data

**Statement.** (a) `fromData(toData(x))` equals x on the values a service holds (records without `undefined` values
and `loc`, `Map`, `Set`, arrays, strings, finite numbers, booleans, `null`), when no record has an own key `$map` or
`$set` whose value is an array, and none has an own key `__proto__`. (b) `js(v)`, read as a JavaScript expression,
gives a value equal to `JSON.parse(JSON.stringify(v))` when v satisfies the same conditions.

**Proof.** (a) By induction on x. A `Map` becomes `{ $map: [[toData(k), toData(v)]…] }` and `fromData` rebuilds a
`Map` from it in the same order (IH on keys and values); a `Set` likewise with `$set`; an array element-wise; a record
keeps its own keys in order, but `loc` and `undefined` ones, and `fromData` reads a record back key by key, never as
a `Map` or `Set` because it has no `$map`/`$set` array (the condition); a primitive is itself. `fromData` writes
`out[k] = …`, which for `k = "__proto__"` would call the setter: excluded by the condition. (b) `js` is
`JSON.stringify` with `<`, `>`, U+2028, U+2029 replaced by `<`, `>`, ` `, ` `. These characters
occur in JSON text only inside strings (JSON's structural characters are `{}[]:,"` and the literals), where the escape
denotes the same character in both JSON and JavaScript string literals; and since ES2019 a JSON text is a valid
JavaScript expression with the same value, except that `"__proto__": v` in an object literal sets the prototype
instead of making an own property (excluded). ∎

The conditions hold for the data `generateTs` writes: `RType` and `RService` are built by the typechecker with fixed
property names (none is `$map`, `$set` or `__proto__`), and user names enter them as values, or as keys of `Map`s,
never as record keys, with the exception of the records of a map's entries and the initial values (`init`), whose
keys are field and variable names, which H1 keeps from `__proto__`. Numbers in a service and a type are integers
from literals or computed bounds, never `-0` or non-finite. *Not verified exhaustively:* that no record of `RService`
is keyed by a user name; see section 10.

*Checks:* `module.type data` (each `Ti` literal read as JavaScript equals its JSON), `module.service data`
(`serviceFromData(g.service)` equals the typechecker's service, `portByName` shares the port objects, and the round
trip on a zoo of values with `Map`, `Set`, nested arrays, U+2028 and `<>`), `module.component data`.

### V4. A closed module

**Statement.** The module imports only from its runtime, only names the runtime exports; its top level declares only
the message types, `Externals`, `service`, `T0…Tn`, `component`, `version` and `generated`; inside a handler the free
identifiers are `v`, `a`, `x`, the imported helpers, the `Ti`, the locals `k` and `e` of a statement block, `n`,
`any`, `every`, `terms` of an aggregate's IIFE, and the loop variables `l<i>_<name>`, each bound once; every source
name occurs only inside a string literal or as the suffix of an `l<i>_` name.

**Proof.** By inspection of `generateTs`: the import line is written once at `importAt`, from `runtime`
(`opts.runtime`), with `checkAssign`, `checkSend`, the collection helpers when the component has a collection, and
the helpers recorded in `intHelpers` (all names exported by `runtime/index.ts`). Every source name passes through
`q` (= `js`, a JSON string) before it is written: in `expr` (`v[q(name)]`, `x.call(q(name), …)`, an enum literal
`q(name)`, `x.fresh(q(type))`, `x.today(q(type))`, `entryOf(…, q(map), …)[q(field)]`), in `stmts` (`v[q(name)]`,
`x.send(q(port), q(msg), …)`, `x.start(q(timer), …)`, the record keys `q(f.name)`), in `keyExpr`, and in the handler
keys. The two places where a name is written without `q` are the loop variable `l${fresh++}_${name}` (a fresh prefix,
so it cannot capture `v`, `a`, `x`, a helper or another loop variable) and the field path of `checkField` in
`fieldValue`, a template literal `` `'${map}[${JSON.stringify(k)}].${name}'` `` into which `map` and `name` are
written raw; both are identifiers of the source (`[A-Za-z_][A-Za-z0-9_]*`, the tokenizer of `parser.ts`), so they contain no
backquote, `$`, `{` or backslash and the template literal is the intended string. The block locals `k`, `e` are
`const` in a block `{ … }` of their own; an aggregate's IIFE declares `n`, `any`, `every`, `terms` (or `terms` only)
in its own function scope; templates never refer to these names but in the template that declared them. ∎

*Check:* `module.imports` (one import, from the runtime, of exported names only; no `eval`, `Function`, `globalThis`,
`require`, `process` outside strings). The validator of M4 checks the identifiers per module (G1, G2).

### V5. Erasure

The casts `as any`, `as number`, `as boolean`, `as Record<string, any>`, the type annotations and the type
declarations of the module change no evaluation. *Method:* assumption A2 (target ES2020 or later, no down-level
transform); the generated modules are typechecked and run through `tsx` in CI.

### V6. The value invariants

**Statement.** Under H, in every run of I: (a) every Int value is a number iff it is safe (*normal form*); (b) no value
is `-0`; and a step's result satisfies H2 and H4 again (the invariant a step keeps). By the lemmas, the same holds of
G wherever its values are ≡ I's.

**Proof.** (a) By cases on what makes an Int in `eval`: a literal (safe, H1); a stored value, an argument, a loop
variable (safe numbers, H2, H3); `collSize` and the counter of `count` (small numbers); `iadd`, `isub`, `imul` (their
fast path returns `r` only when `Number.isSafeInteger(r)`, else `normInt`); `ineg` (`0 - a` of a safe number is safe;
`normInt(-a)` of a bigint); `iabs` (`ineg` or its argument); `imin`, `imax` (one of the arguments); `idiv`, `imod`,
`roundDiv`, `sumOf` (`normInt`); `dateBin` (`iadd`, `isub`, or a comparison; `r / unit` is a whole number, the
typechecker's `type.duration_not_whole_units`); the calendar functions and `now(D)` (unit indices, safe numbers).
`normInt` is a number exactly when safe. (b) Each of those makes `-0` only from a `-0` operand: `a + b` is `-0` only
for `-0 + -0`, `a - b` only for `-0 - 0`; `imul` maps a zero product to `0`; `0 - a` is never `-0`; a conversion
`Number(bigint)` is never `-0`; a division by a positive `unit` keeps the sign of zero; the calendar functions compute
indices by `Math.floor` of a difference of equal-or-greater numbers (`x - x` is `+0`) and by `Date` getters, never
`-0` (and an enumeration of 120,000 results of `addMonths`, `monthStart`, `dayStart`, `weekday` over five date types
finds none). The inputs have no `-0` (H4). The routes into the next state are the handler's values (just shown), the
messages (normalized where received: `zeroed` in `step.ts`, the runtime's `receive`) and the answers of externals
(booleans; `handle` maps a `-0` answer to `0`). A value assigned to a variable or a field passes `checkValue` (so it is
of its type, which keeps H2), and a step that throws is refused as a whole. ∎

V6(a) is what the plain forms of R9 to R11 and R14 rely on: a value whose bound is safe is a number. On G, V6(a) holds
only as long as G's values are ≡ I's; finding F1 is a template that breaks it (a bigint result of a plain `-`).

### V7. The interval analysis

**Statement.** Under H, for every integer expression e of a handler and every configuration σ reached, if
`bounds(e) = [lo, hi]` then the exact value I computes for e (when it computes one) lies in [lo, hi]. `bounds(e) =
null` claims nothing.

**Proof.** By induction on e, one case per `case` of `bounds`:
- `int` v: [v, v]. Exact.
- `id`: a loop or aggregate variable in `locals` has the bounds of its collection's key type (`localType`), and its
  value is a key of the collection (H2: keys of the key type); the handler's key has the key type of the map (`on
  m[k].t`) or of the contract (opaque, so `null`); the instance key is opaque (`null`); a parameter has its field's
  type (H3); a variable its declared type (H2). `ofType` gives [lo, hi] for an int type and `null` otherwise.
- `field`: the field's declared type (H2, and every write of a field goes through `checkField`).
- `size`: [0, max]: a collection has at most `max` entries (H2), and `mapPut`, `setAdd` refuse to exceed it.
- `agg`: `count` is in [0, n] with n = max, since it counts at most one per entry. For `sum`, with the term's bounds
  [t0, t1] (computed with the bound variable mapped to the key type) and k ≤ n terms each in [t0, t1]: the sum is at
  least k·t0 ≥ n·min(t0, 0) and at most k·t1 ≤ n·max(t1, 0). `exists`/`all` are not integers (`null`).
  When `bounds` is called on an aggregate from outside its body, the bound variable is not in `locals`, so the term's
  bounds are `null` and so are the sum's: weaker, still sound.
- `un` `-`: [−hi, −lo] of the operand. Exact negation.
- `fn`: `abs` gives [0, mag], mag = max(−lo, hi, 0), since |a| ≤ mag; `min` gives [min(lo_a, lo_b), min(hi_a, hi_b)]
  and `max` symmetrically (monotone in each argument); `round_div(a, b, m)` gives [−(mag+1), mag+1]: for b ≠ 0, |a/b|
  ≤ |a| and every mode rounds to one of the two integers around a/b, so the result is at most |a| + 1 in magnitude; a
  calendar function has a date argument, whose bounds are `null`, so `null`.
- `bin`: `+` gives [lo_a + lo_b, hi_a + hi_b], `-` gives [lo_a − hi_b, hi_a − lo_b] (monotone); `*` the minimum and
  maximum of the four corner products (a product of intervals of integers reaches its extremes at the corners);
  `/` gives [−mag_a, mag_a] (truncation toward zero: |q| ≤ |a| when |b| ≥ 1); `%` gives [−m, m] with m =
  min(mag_a, mag_b), since the remainder has the sign of a and |r| ≤ |a| and |r| < |b|. A date operation has a date
  operand, whose bounds are `null`; comparisons are not integers.
- Every other expression: `null`. ∎

*Checks:* the `bounds.*` checks run each case at the edge where the plain form is chosen and just past it (a product
of two numbers of [−94906265, 94906265], whose square is the largest below MAX, and of [−94906266, 94906266]; a sum
and a difference at MAX; quotient, remainder, negation, `abs`, `min`, `max`, `round_div` at ±MAX; `size`, `count`,
`sum` of a full map of values MAX; a loop variable over keys).

### V8. The store correspondence

**Statement.** The relation ~ of 1.2 holds at the start of every handler run (after V11's set-up) and every lemma
preserves it.

**Proof.** At the start: `run` makes `st = { ...vars }` and replaces each collection by `collToRun(…)`;
`componentImpl.run` makes `v = { ...vars }` and replaces each array by `collToRun(x, isMap.has(k))` (the module has
`collections: "map"` exactly when it has a collection, R66). Under H2 the arrays of `V` are exactly its collections,
and `isMap` (from the module's `variables`, V3) is true exactly for its maps, so the two copies are ≡, with the same
key order. I binds `env(q) = ctx.inst ?? null`, `env(k) = ctx.key ?? null` and the parameters to `args[i]`; G's context
has `key: ctx.key ?? null`, `inst: ctx.inst ?? null`, and the handler receives `a = args`. `sends`, `ops`, `sends_x`,
`timers_x` and the logs are empty. Preservation is the content of each lemma (sections 3 and 4): an expression changes
nothing but the log (P1); a statement changes `st`/`v`, the sends and the timer operations in the same way; `for`
and an aggregate extend the binding of a name on both sides (`env.set(s.x, k)`, and `const l<i>_x` bound to the same
key) and remove it at the end (`env.delete`, or the restore of a shadowed binding; the generator's `locals` is
restored in the same way). ∎

### V11. The handler wrapper

**Statement.** `componentImpl(g).init()` ≡ `DslComponent.init()` and is a new object each call, with new collections;
`componentImpl(g).hasHandler(p, m)` iff `DslComponent.hasHandler(p, m)`; and `componentImpl(g).run` sets up σ ~ γ (V8),
answers the context's calls as I does, and converts the end configuration to the same result.

**Proof.** `init`: the module's `init` returns a fresh object literal, `js` of `Object.fromEntries` of the variables'
initial values in declaration order (R67), so by V3(b) it is a new object ≡ the interpreter's `init`, which assigns
`o[v.name] = v.init` in the same order (the keys are identifiers, never integer-like, so the property order is the
insertion order; `__proto__` is excluded by H1). Each call evaluates the literal again, so its arrays are new too.
(The interpreter's `init` returns the declaration's own `[]` of a collection on each call; equal by value, and no
consumer writes into it: `run` copies with `collToRun`.) `hasHandler`: G tests `hasOwnProperty(handlers, p + "?" + m)`
and I `this.c.handlers.has(p + "?" + m)`; the module's handler object has exactly the keys of `component.handlers`
(R68), and an own-property test is not fooled by names of `Object.prototype` (`toString?` and the like). `run`: the
set-up is V8's first part. The context answers: `call` passes `choose(name, a, sends.length)` where I passes
`choose(name, args, this.sent.length)` (the number of sends so far, the same by ~); `send` pushes `{ port, msg, args }`
or `{ port, msg, args, key }`, I pushes the same shape; `fresh`, `today`, `start`, `cancel`, `startDate`, `arm`,
`store`, `test`, `lineTest`, `lineStore` are treated in the lemmas that use them (R7, R8, R39, R41, R45, R47, R48,
R57 to R61), each raising the internal `Error` of a missing clock, counter or date clock at the same point as I.
At a normal end, G replaces every `Map` value of `v` by `collFromRun(x, isMap.has(k))`, as I does for its declared
collections, and both return `{ vars, sends }` with `timers` added only when there is at least one timer operation.
A thrown value is not caught by the wrapper (no `try` in `componentImpl.run` or in the module; I catches only
`RuntimeErr` around `checkValue`, to set `where`, and rethrows it), so it leaves both runs unchanged. O4: both runs
write only into their own copies (`{ ...vars }`, `collToRun` copies every record); `args` is only read. ∎

*Checks:* `module.init`, `module.handlers` (every handler key and `toString?`, `constructor?`, `__proto__?`,
`hasOwnProperty?`, `cli?`, `?`), and every run-level check compares the result and the inputs after the run.

## 3. The expression lemmas (V9): R1 to R45

For each rule: I's semantics, G's template (after erasure), the side conditions, the proof of E(e) under the IH for the
sub-expressions. "Same point" means: after the same evaluations, so with the same log.

**Dispatch (D).** In `eval`'s `bin` case, I tests in this order: `and`, `or`; a comparison with a timeline operand
(`lineName`); a comparison with an instant operand (`isTime`); then the general path, where `e.date` and `e.ord`
(annotations of the typechecker on the shared AST) select the date and ordered forms. G's `expr` tests: a comparison
with lineName_G; a comparison with isTime_G; then `e.date` for an operator other than `==`, `!=`; then `and`, `or` and
the others. `and`/`or` are not comparisons, so the order of the first tests does not matter. lineName_G(e) =
lineName(e) and isTime_G(e) = isTime(e) for every expression of the handler: both read the type of a name from the
parameter's field type or else the variable's type, and of a field from the map's type. I asks `env.has(name)` where G
asks `params.has(name)` (isTime_G) or excludes `locals` (lineName_G): for a parameter both read its field type; for a
loop or aggregate variable, the handler's key or the instance key, I reads `paramType.get(name)` and G
`varType.get(name)`, both `undefined` because no parameter and no variable has that name (H1, `type.name_hidden`).
So both sides take the same branch for every `bin` node.

### Atoms and names

**R1 (int literal n).** I: `e.v`. G: `String(e.v)`. A safe integer (H1, the parser refuses others), non-negative
(a negative literal is `un -`), so its decimal text reads back as the same number (ECMA-262, Number::toString and
StringToNumber are inverse on safe integers). No log. ∎

**R2 (bool).** `e.v`; `"true"`/`"false"`. ∎ **R3 (none).** `null`; `null`. ∎

**R4 (duration).** I: `e.v`, a whole number of ms (docs/spec.md, durations are exact integers below 2^47). G:
`String(e.v)`, read back as the same number (R1's argument). ∎

**R5 (date literal).** I: `e.idx`, set by the typechecker (`dateLitIn`), an index in [0, n). G: `String(e.idx)`. ∎

**R6 (identifier).** I: `env.get(name)` if `env.has(name)`; else `st[name]` if `st` has `name` as an own property;
else the string `name` (an enum literal). `env` holds the instance key's name (if `per`), the handler's key name (if
keyed) and the parameters, set in that order, and the loop and aggregate variables in scope. G: by the generator's
order, `l<i>_x` if `locals` has the name; `x.key` if it is the handler's key; `x.inst` if it is the instance key's
name; `a[i]` if it is parameter i; `v[q(name)]` if it is a declared variable; else `q(name)`. *Side condition:* at
most one of these bindings has the name (H1, `type.name_hidden` for keys, parameters, loop and aggregate variables;
an enum value that is also a variable is read as the variable on both sides). *Proof.* If the name is bound in `env`,
exactly one of the binders has it, and by ~ the corresponding G name holds a ≡ value. Otherwise, `st` has `name` as
an own property iff it is a declared variable (H2, and V8: `st` has exactly the keys of `V`), and then `st[name] ≡
v[name]`. Otherwise both give the string `name`; in particular a name of `Object.prototype` (`toString`,
`constructor`, …) is not an own property of `st`, and the generator's `varType` is a `Map`, which has no such entry
(#43's `enum-tostring`). No log. ∎ *Checks:* `id.enum.*` (eight names of `Object.prototype`), `id.bindings`
(parameters, key, loop variable), `id.per`.

**R7 (`new`).** I: if `ctx.fresh` is absent, an internal `Error`; else `ctx.fresh(e.type)`. G: `x.fresh(q(e.type))`,
which does the same test and call. One `fresh` call with the same argument; by H6 the same answer. ∎

**R8 (`now(D)`).** I: `ctx.today?.[e.type]`, an internal `Error` if `undefined`. G: `x.today(q(e.type))`, the same
read and test. No log (a read of the context). ∎

### Integers (F4)

**R9 to R11 (`+`, `-`, `*`).** I: `l = eval(e.l)`, `r = eval(e.r)`, then `iadd`, `isub` or `imul(l, r)`. G: either
the *exact form* `iadd((l) as any, (r) as any)` (`isub`, `imul`), or the *plain form* `(((l) as number) op ((r) as
number))`, chosen when `safe(e)`, `safe(e.l)` and `safe(e.r)` and, for `*`, not `negZero(e)` (the guard since #54;
before it, `safe(e)` alone: finding F1, section 9).

*Exact form.* By LR, `[[l]]` then `[[r]]`; by the IH their outcomes are ≡ I's; then the same shared helper with ≡
arguments (SH). If `[[l]]` throws, so does `eval(e.l)`, before `e.r` on both sides. ∎

*Plain form.* After the operands (as above), let u ≡ u' and w ≡ w' be their values. If u and w are numbers, the IEEE
operation on two safe integers whose exact result is safe (V7: `bounds(e)` is safe) is exact, and equals `iadd`'s
fast path (`r = a + b`, returned since it is safe), `isub`'s, and `imul`'s except when `r` is `-0`; `r = a * b` is `-0`
only when one factor is `0` and the other negative (no `-0` operand, V6), which `negZero(e)` excludes by the operands'
bounds (V7). So the results are ≡. **Side condition the proof needs (SC-F1):** u and w are numbers. By V6(a) and V7
this holds when `bounds(e.l)` and `bounds(e.r)` are both within the safe integers, which the guard tests (`safe(e.l)`,
`safe(e.r)`), so the proof closes. ∎ (Before #54 the guard tested `safe(e)` only, and `bounds(e)` can be safe while an
operand's is not: for `+`, `-`, two unsafe operands can cancel; for `*`, a factor's range can be wide while the other
is `[0, 0]`. Then u, w could be bigints, and the proof did not close: finding F1, section 9.) The bounded checks
`int.small`, `int.edge`, `int.exact`, `int.negative-zero`, `bounds.product at the limit`, `bounds.sum at the limit`
and the `finding F1` probes pass on the generator with the guard; the probes fail on the one before it.

**R12, R13 (`/`, `%`).** I: both operands, then `idiv`/`imod(l, r, "line N")`, which refuse a zero divisor with
`runtime.division_by_zero` at `where`. G: `idiv((l) as any, (r) as any, "line N")` (`imod`), always the helper. LR,
IH, SH. ∎

**R14 (unary `-`).** I: `ineg(eval(e.e))`, which is `0 - a` for a number and `normInt(-a)` for a bigint. G: the plain
form `(0 - ((e) as number))` when `safe(e)`, else `ineg(…)`. *Proof.* `bounds(-e') = [−hi, −lo]` is safe iff
`bounds(e')` is (the safe interval is symmetric), so under `safe(e)` the operand's bound is safe and, by V7 and V6(a),
its value is a number; then `0 - u` is literally `ineg`'s expression for a number, never `-0`. Otherwise `ineg` (SH).
This rule's plain form needs no further side condition. ∎ (A failure of the `finding F1` negation check comes from the
plain `-` inside, R10.)

**R15 to R17 (`min`, `max`, `abs`).** I: `[a, b] = e.args.map(eval)`, then `imin`, `imax`, `iabs`. G: `imin((a) as
any, (b) as any)` and so on. LR, IH, SH. ∎

**R18 (`round_div(a, b, mode)`).** I: both arguments, then `roundDiv(a, b, e.mode, "line N")`. G: `roundDiv((a) as
any, (b) as any, "mode", "line N")` (the generator appends the two strings to `helper`'s text by replacing its final
`)`). LR, IH, SH. ∎

**R19 (`<`, `<=`, `>`, `>=` on integers).** I: both operands, then `(l as number) op (r as number)` (not a date, not
ordered: D). G: `(((l) as number) op ((r) as number))`. The same JavaScript operator on ≡ values, exact for any mix of
numbers and bigints (ECMA-262 compares a bigint and a number by their mathematical values). No side condition. ∎

**R20 (`==`, `!=` on every kind but instants and timeline values).** I: both operands (a date with `==` takes no
`unit`; the typechecker sets `unit` only on `+`, `-`), then `l === r` / `l !== r`. G: `((l) === (r))`. The same
operator on ≡ values. An instant or a timeline value is R38 to R41 (D). ∎

### Booleans

**R21 (`not`).** `!v`; `(!(…))`. ∎ **R22, R23 (`and`, `or`).** I: `(eval(l) as boolean) && (eval(r) as boolean)`,
JavaScript's short circuit. G: `(((l) as boolean) && ((r) as boolean))`. The right operand runs on both sides iff the
left is true (false for `or`), so the logs agree; the value is the same operator's. ∎

### Externals

**R24 (`f(e1, …, en)`).** I: `choose(name, e.args.map((a) => { v = eval(a); if (typeof v === "bigint") throw
RuntimeErr("argument of 'f' = v is beyond the exact integers", code runtime.beyond_exact); return v }),
this.sent.length)`: each argument is evaluated and checked before the next; then one call, with `at` the number of
sends so far. G: `x.call(q(f), [a1, …, an])` where `ai` is `x.arg(q(f), [[ei]])` when `mayBeBig(ei, type of the
i-th parameter)`, else `[[ei]]`; `x.call` checks every element again and calls `choose(name, a, sends.length)`.
*Side condition:* an argument written without `x.arg` is never a bigint. `mayBeBig` is false only when the
parameter's type is neither int nor date (then the argument is of that other type, never an Int), or the argument is a
name, a field, a literal, `now(D)` or `size` (stored or small values, safe numbers by H2, H3, R1), or `safe(ei)`
(by V7 and V6(a), a number). *Proof.* By LR and the IH, the arguments are evaluated in the same order with ≡ values;
whenever I throws `beyond_exact` after argument i, G's `x.arg` throws the same error (same message, no `where`, same
code, no values) at the same point, since argument i is a bigint and is wrapped. If no argument is a bigint, neither
side throws, `x.call`'s check passes, and the one call of `choose` has ≡ arguments in a new array and the same `at`
(V11). Its answer, or the value it throws (`NeedChoice` and the others), is the same by H6, returned or propagated
unchanged (no `try` around it on either side). ∎ (The `mayBeBig` case `safe(ei)` rests on V6(a) for G's values, which
F1 breaks: the `finding F1: … argument` check is that case.)

**R42 (`x.arg`, M2).** The template `x.arg(name, value)` returns `value` unless it is a bigint, which it refuses with
I's error. Its use is R24's. ∎ *Checks:* `call.order` (A and A': `f(n * k + k, 1 / z)` and `h(n * k + k, g(n))`,
with a send before), `call.beyond`, `call.thrown` (an external that throws: the very object comes out of both runs).

### Collections (F3)

**R25 (`m[k].f`).** I: `key = checkKey(t.key, eval(e.key), m, w)`, then `entryOf(st[m], key, m, w)[f]`. G:
`entryOf(v[q(m)] as any, checkKey(T, [[k]], q(m), w), q(m), w)[q(f)]`. By LR, G reads `v[m]` before evaluating the
key; by P1 the key's evaluation does not change `v[m]`, so the same collection is passed as I passes after the key.
`checkKey` (none: `runtime.key_none`; a value of the wrong kind or range), then `entryOf` (`runtime.missing_entry`),
SH; the field read is an own property of the record (H2: every field is present). ∎

**R26 (`k in c`).** I: `checkKey(…, eval(e.e), c, w)`, then `collHas(st[c], key, isMap)`. G: `collHas(v[q(c)] as
any, checkKey(T, [[k]], q(c), w), isMap)`, with the literal `isMap` = `coll(c).k === "map"`, the same boolean as I's
`t.k === "map"`. As R25. ∎ **R27 (`size(c)`).** `collSize(st[c])`; `collSize(v[q(c)] as any)`. ∎

**R28 (`exists`, `all`, `count`).** I: for each key of `this.keys(c, st)` (`collKeys`, a copy taken at the start, in
the collection's order): bind x, evaluate the body, `any = true; n++` if it is true, else `every = false`; no short
circuit; restore x's previous binding; return `any`, `every` or `n`. G: `(() => { let n = 0, any = false, every =
true; for (const l<i>_x of collKeys(v[q(c)] as any, isMap)) { if (body) { any = true; n++; } else every = false; }
return any|every|n; })()`. The same keys in the same order (SH), the same binding (V8), the same body evaluations
(IH, once per key), the same truth test; an error in the body ends both loops at the same key. With `pick` I may visit
in another order when the body does not commute: outside the statement (Q2). ∎

**R29 (`sum … where`).** I: for each key, if there is a `where` and it is false, skip; else push the term; then
`sumOf(terms)`. G: `const terms = []; for (…) { if (!(where)) continue; terms.push((term) as number); } return
sumOf(terms);`. As R28, `pick` included; `sumOf` is exact and order-free (SH). ∎ *Checks:* `coll.read`, `coll.aggregates` (a term that
divides by zero, so that the order of errors shows), `bounds.size, count and sum`.

### The interval analysis (V7)

**R30 to R33.** The rules are the cases of `bounds` and their use in `safe`, `negZero` and `mayBeBig`; their lemma
is V7 (section 2). R30: names (V7, `id`); R31: fields, `size`, `count`, `sum` (V7, `field`, `size`, `agg`); R32:
unary `-`, `min`, `max`, `abs`, `round_div` (V7, `un`, `fn`); R33: `+`, `-`, `*`, `/`, `%` (V7, `bin`). What the
templates may conclude from a bound is stated in R9 to R11 (F1: the bound of the node is not enough), R14 and R24.

### Ordered values (F6)

**R34 (`<`, `<=`, `>`, `>=` on ordered values).** I: both operands, then (D: `e.ord`) `ordLess(l, op, r, "line N")`,
which refuses none with `runtime.ordered_none` at `where` and compares by `ordCompare`. G: `ordLess(l, q(op), r,
"line N")`. LR, IH, SH. `==` and `!=` on ordered values are R20 (canonical decimals: equal values are equal strings).
∎ *Checks:* `ordered <` … `ordered !=` (none on either side, negative and fractional decimals).

### Dates (F5b)

**R35, R43 (`d + n`, `d - n`, `d + D`, `d - e`).** I: both operands; if either is `null` (and the operator is not `==`,
`!=`), `RuntimeErr("a date in 'op' is none; test it with '== none' first", "line N", code runtime.date_none)`;
then `r = r / e.unit` if `e.unit` (a duration, in units); then `iadd`/`isub`. G (M2): `dateBin(q(op), [[l]], [[r]],
unit or 0, "line N")`, the shared helper that, once both operands are evaluated, makes the same test (`null` or
`undefined`, and `undefined` is never a value under H), the same error, the same division, then `iadd`/`isub`.
LR, IH, SH. In particular a failure of the right operand (`d + 1 / z`) comes before a none on the left, as in I (the
order fixed by M2, divergence C). ∎

**R36 (`<`, `<=`, `>`, `>=` on dates).** I: as R35, then `(l as number) op (r as number)` (no `unit` on a
comparison). G: `dateBin(q(op), …)`, whose comparison cases compute `a op b`. ∎

**R37, R44 (`add_months`, `month_start`, `day_start`, `weekday`).** I: `[a, b] = e.args.map(eval)` (both arguments,
always); if `a === null`, `RuntimeErr("'name' of a date that is none", "line N", runtime.date_none)`; else
`calendar(name, a, b, e.spec, "line N")`. G (M2): `calendar(q(name), [[d]], [[n]] or 0, {g, a, n, off}, "line N")`.
By LR both arguments are evaluated first (divergence B fixed by M2); `calendar` begins with `dateArg(i, name,
where)`, which refuses `null` or `undefined` with the message `'name' of a date that is none` (`name` starts with a
lower-case letter for every calendar function, so `dateArg` takes that form), the same `where` and code. Then it
refuses a date outside the calendar's domain (`inCalendar`, item5-proof.md O6: `runtime.calendar_out_of_range`), a test
of the date, `spec.g` and `spec.a` made in the helper both sides call, with the same `where`. Then
`calendar` calls `addMonths(d, n, spec)`, `monthStart`, `dayStart` or `weekday`, which read only `spec.g` and `spec.a`
(their parameter type is `Pick<DateSpec, "g" | "a">`, and their bodies read nothing else), so the literal with the four
fields and I's whole date type give the same result; the second argument is read only by `addMonths`, which gets the
same value on both sides (I's `b`, G's `[[n]]`); a one-argument function ignores it (I passes `undefined`, G `0`).
`add_months` beyond the years 0001 to 9999 is `runtime.months_out_of_range` inside `calendar` on both sides. ∎
*Checks:* `date.arith`, `date.compare`, `date.calendar`, `date.domain: …` (each function on both sides of the domain's
ends, with `d` none and a failing second argument), and `date.form: …`, one check per form so that an earlier
statement's error cannot hide a later form's order (B: `add_months(d, 1 / z)`, C: `d < add_months(e, 1 / z)`).

### Instants (F5)

**R38 (an instant compared with none).** I (D: an instant operand, one side the literal `none`): `t = timeOf(other)`;
the result is `t === null` for `==`, `t !== null` for `!=`. G: `((expr(other)) === null)` (`!==`). *Side condition:*
`other` is a stored instant, a variable, parameter or map field (H1, `type.none_stored_only`: `now`, `now ± D` and
`t ± D` are refused). For such an expression `timeOf` is `v = eval(other); v === null ? null : { base: v, off: 0 }`,
so `t === null` iff `v === null`; G evaluates the same expression (IH; a field can throw `missing_entry`, on both
sides) and compares it with `null`. A comparison with `<` and none is refused by the typechecker. ∎

**R39 (two instants compared).** I: `a = timeOf(e.l)`, `b = timeOf(e.r)`; if either is `null`, `RuntimeErr("an
instant compared with 'op' is none; test it with '== none' first", where undefined, runtime.instant_none)`; else
`this.clock.test(a, op, b)` (an internal `Error` if there is no clock). `timeOf(now) = { base: "now", off: 0 }`;
`timeOf(t ± d) = timeOf(t)` then `d = eval(e.r)`, and `t && { base: t.base, off: t.off ± d }`; a stored instant as
in R38. G: `x.test(ref(l), q(op), ref(r))`, where `ref(now) = { base: "now", off: 0 }`, `ref(t ± d) =
x.shift(ref(t), (0 -) d)` and `ref(stored) = x.ref([[stored]])`; `x.ref(h)` is `null` for `null`, else `{ base: h,
off: 0 }`; `x.shift(r, off)` is `r && { base: r.base, off: r.off + off }`; `x.test` makes I's test and error, then
calls the clock. *Proof.* By LR and the IH (the same evaluations in the same order: the base before the offset, the
left before the right), the references are ≡: the offsets are `0 + d` or `0 + (-d)` on I's side and `0 + d` or
`0 + (0 - d)` on G's; with d a duration (a number, never `-0`, H4 and R4), `-d` and `0 - d` differ only for d = 0,
where `0 + (-0)` and `0 + 0` are both `+0`. A `null` reference propagates through `shift` without its offset being
added, as through I's `t && …`, and the offset was evaluated on both sides. Then the same none test with the same
message and no `where` on either side, and one `clock.test` with ≡ arguments (one call of the log), whose answer is
the same by H6. Both refuse a none only after both operands are evaluated (the order fixed by M2, case K). ∎

**R45 (the references that may be none, M2).** `x.ref`, `x.shift` carry `null` and the users of a reference refuse
it once every operand is evaluated, with I's message, code and `where`: `x.test` (R39, no `where`, as I), `x.lineTest`
(R41, `where` = the line of the comparison), `x.start` (R58, `where` = the statement's line), `x.arm` (R61, I's
message for an entry, `where`), `x.store`/`x.lineStore` (R47, R48: none stores none). Each is proved in the rule
that uses it. ∎ *Checks:* `time.compare`, `time.form: …` (ten forms, among them `t < m[n].s` of K), `time.store and
timers`, `timeline.compare`, `timeline.form: …` (nine forms, among them `h >= g + m[n].x` of L), `entry timers`.

### Timelines (F6b)

**R40 (a timeline value compared with none).** As R38, with `lineOf` for `timeOf` and lineName for isTime; side
condition `type.none_stored_only`. ∎

**R41 (two timeline values compared).** I: `a = lineOf(e.l)`, `b = lineOf(e.r)`; if either is `null`,
`RuntimeErr("a timeline value compared with 'op' is none; test it with '== none' first", "line N",
runtime.timeline_none)`; else `this.line(name).test(a, op, b)`, `name = lineName(e.l) ?? lineName(e.r)` (an internal
`Error` if there is no counter). G: `x.lineTest(q(name), lref(l), q(op), lref(r), "line N")` with the same `name`
(D), `lref` as `ref` with `now(H)`. *Side condition:* an offset is an integer literal or an int name or field (H1,
`type.timeline_offset_form`), so it is a safe number and cannot fail; this is what makes `0 - d` (G) and `-d` (I)
give the same reference (as in R39) and keeps a `TypeError` out of the offset. *Proof.* As R39; `x.lineTest` makes
the none test with `where`, then calls the counter's `test`. ∎ (Divergence F and the order L, fixed by M2.)

## 4. The statement lemmas (V10): R46 to R62

**Sequencing.** I's `exec` runs the statements of a list in order, with no `try`; a thrown value ends the list.
G's `stmts` writes the images of the statements of a list in the same order, each a statement or a block, with no
`try`. So, by S for each statement and induction on the list, a list's images end in corresponding configurations or
throw the same value at the same statement. ∎

**Dispatch of statements.** I's `exec` tests: a `start`/`cancel` of an entry's timer; `start` at a date; `start`;
`cancel`; an assignment to a time variable; to a timeline variable; any other assignment; `send`; `if`; else
`collection`. G's `stmts` tests: an assignment to a timeline variable; to a time variable; an entry's timer; `start`
at a date; `start`; `cancel`; another assignment; `send`; `put`; `setField`; `remove`; `add`; `for`; else `if`. The
cases are disjoint (by the statement's kind, `s.field`, `s.date` and the variable's type), so both take the case of the
same statement kind.

**R46 (`x = e`, x not an instant or timeline).** I: `u = eval(e)`; then `st[x] = (t is opaque, date or ordered and u
is null or undefined) ? null : checkValue(t, u, "'x'")`, a `RuntimeErr` of `checkValue` getting `where = "line N"`.
G: `v[q(x)] = checkAssign(T, [[e]], "'x'", "line N")`; `checkAssign` returns `null` for an opaque, date or ordered
type and a `null`/`undefined` value, else `checkSend`, which calls `checkValue` and sets `where` on its
`RuntimeErr`. *Proof.* By the IH, ≡ outcomes for e; an error of e is not caught on either side (I's `try` encloses only
`checkValue`, G's `checkSend` is called after e is evaluated). Then the same test and the same `checkValue` (SH) with
the same `what`, the same `where`; the assignment happens on both sides iff no error (JavaScript evaluates the right
side before storing). This covers none for ordered (#43's `ordered-none`), opaque and date. ∎ *Checks:* `assign.*`
(every kind, none, out of the range, beyond 2^53).

**R47 (an instant: `t = e` and an instant field).** I: `handleOf(e)`: `null` for the literal none; else `r =
timeOf(e)`; `null` if `r` is; `this.clock.make(r.off)` if `r.base` is `"now"`; else `r.base`. G: `null` for none;
`x.store(ref(e))` when e is `now` or `now ± D` (more generally a `bin` that is an instant); else `[[e]]`. `x.store(r)`
is `null` for `null`, `clock().make(r.off)` for a base `"now"`, else `r.base`. *Proof.* For `now ± D`, `ref` is R39's,
and `store` does `handleOf`'s last two steps (one `make` call, the same argument). For a stored instant e (a name,
parameter or field), `handleOf(e)` gives `v` if `v = eval(e)` is not `null`, and `null` otherwise, that is `v`; G
gives `[[e]]`, ≡ by the IH. Instant fields of a record use the same function (`instant` inside `fieldValue`, I's
`handleOf` in `collection`). ∎ *Checks:* `time.store and timers`, `coll.put`, `coll.setField`.

**R48 (a timeline value: `h = e`).** As R47 with `lineHandleOf`/`lineOf` and `x.lineStore(q(H), lref(e))`; G takes
the `lineStore` form when e is `now(H)` or a `bin`, else `[[e]]`; the same case split as I's (`t.base === "now"` only
for those forms). ∎ *Check:* `timeline.store`, `timelines.two`.

**R49 (`send p!m(e1, …)`).** I: for each argument in order: `u = eval(ei)`, then `checkValue(type of field i, u,
"field 'f' of p!m")` with `where` set; then push `{ port, msg, args }`. G: `x.send(q(p), q(m), [checkSend(Ti, [[e1]],
"field 'f1' of p!m", w), …])`. By LR, each argument is evaluated and checked before the next is evaluated (an array
literal's elements in order, each a call whose argument is evaluated first); `checkSend` is `checkValue` with
`where`. Then one push of the same shape (V11). ∎ *Check:* `send` (none for opaque, date, ordered; a division by
zero in the second argument after a none in the first).

**R50 (`send p[k]!m(…)`).** I: the key first: `checkValue(key type, eval(k), "the key of p!m")` with `where`; then
R49's arguments; then push with `key`. G: `{ const k = checkSend(T, [[k]], "the key of p!m", w); x.send(…, [args],
k); }`. The key is evaluated and checked first on both sides, then R49. `k` is a block-local `const` (V4). ∎ *Check:*
`send.keyed`.

**R51 (`m[k] = { f: e, … }`).** I: `key = checkKey(t.key, eval(k), m, w)`; `rec = {}`; for each field of the
statement in order: an instant field by `handleOf` (R47), any other by `checkField(ft, eval(e), "'m[key].f'", w)`;
then every timer of the type set to `null`; then `mapPut(st[m], key, rec, m, max, w)`. G: `{ const k = checkKey(T,
[[k]], q(m), w); mapPut(v[q(m)] as any, k, { "f": fieldValue, …, "t": null, … }, q(m), max, w); }`. *Proof.* The key
first (IH, SH); then the object literal's properties in order (LR): each field's value evaluated and checked before
the next, with `checkField`'s path built at run time from `JSON.stringify(k)`, which is I's `showKey(key)`; the timers
`null`. The record has the same own keys in the same order (identifiers, no `__proto__`, H1). `mapPut` (SH) replaces
in place or appends, or refuses with `runtime.capacity_exceeded`, after every field is evaluated, on both sides. ∎
*Check:* `coll.put` (a full map, a replaced entry, a division by zero in the first field, a none key).

**R52 (`m[k].f = e`).** I: the key (`checkKey`), then `rec = entryOf(st[m], key, m, w)`, then the value (R47 for an
instant field, else `checkField`), then `rec[f] = value`. G: `{ const k = …; const e = entryOf(v[q(m)] as any, k,
q(m), w); e[q(f)] = fieldValue; }`. The same order: key, entry, value; then the write into the same record (the run
form's record, ≡ by ~). ∎ *Check:* `coll.setField` (a missing entry before a division by zero in the value).

**R53 (`remove m[k]`, `remove e from s`).** I: `checkKey(…, eval(k), c, w)`, then `collRemove(st[c], key, isMap)`,
which deletes in place in a `CollRun`. G: `v[q(c)] = collRemove(v[q(c)] as any, checkKey(T, [[k]], q(c), w),
isMap) as any`; `collRemove` returns the same `Map`, so the assignment rewrites the same object. ∎

**R54 (`add e to s`).** I: `checkKey(t.key, eval(e), s, w)`, then `setAdd(st[s], v, s, max, w)`. G:
`setAdd(v[q(s)] as any, checkKey(T, [[e]], q(s), w), q(s), max, w)`. ∎ *Check:* `coll.remove and add`.

**R55 (`for x in c { body }`).** I without `pick` (H5, Q2): `left = collKeys(st[c], isMap)` (a copy), then for each
key in order, `env.set(x, k)` and `exec(body)`; then `env.delete(x)`. G: `for (const l<i>_x of collKeys(v[q(c)] as
any, isMap)) { [[body]] }`. The keys are the same copy taken at the start (SH), so a body that removes or adds entries
does not change the visit on either side; by the inner induction on the iterations, each iteration starts from
corresponding configurations with x bound to the same key (V8) and ends in corresponding ones (S(body)). An error
ends both at the same key. With `pick` I may visit in another order: outside the statement (Q2). ∎

**R56 (`if c { … } else { … }`).** I: `exec(eval(c) ? then : else)`. G: `if (c) { … } else { … }`, the `else` written
when the source has one (an empty `else` runs nothing on either side). JavaScript's truth test of a boolean value. ∎
*Check:* `for and if`.

**R57 (`start T after d`).** I: `at = { base: "now", off: eval(d) }`; push `{ timer: T, at }`. G: `x.start(q(T), {
base: "now", off: ([[d]]) as number }, w)`, which pushes `{ timer, at }` since `at` is not `null`. The same object
shape (`base`, then `off`). ∎

**R58 (`start T at t`).** I: `at = timeOf(t)`; if `null`, `RuntimeErr("'start T at': the instant is none", "line
N", runtime.instant_none)`; else push. G: `x.start(q(T), ref(t), "line N")`, which makes the same test and error
(with `where`, divergence E fixed by M2), else pushes. ∎

**R59 (`start T at d`, d a date).** I: push `dateTimer(T, eval(d), s.date, "line N")`. G: `x.startDate(q(T), [[d]],
{ name, g, a, n, off }, "line N")`, which pushes `dateTimer(timer, d, spec, where)` (SH). `dateTimer` reads `name`,
`n`, and `g`, `a` through `format`, all in the literal. ∎ *Check:* `date.timer` (none, the last unit, beyond it).

**R60 (`cancel T`).** I: push `{ timer: T, cancel: true }`. G: `x.cancel(q(T))`, the same push. ∎

**R61 (`start m[k].t after d`, `start m[k].t at e`).** I (`entryTimer`): `key = checkKey(…, eval(k), m, w)`; `rec =
entryOf(st[m], key, m, w)`; `at` = `{ base: "now", off: eval(d) }` or `timeOf(e)`; if `null`, `RuntimeErr("'start
m[…].t at': the instant is none", w, instant_none)`; `rec[t] = armAt(this.clock, at)`. G: `{ const k = …; const e =
entryOf(…, k, q(m), w); e[q(t)] = x.arm(at, "'start m[…].t at': the instant is none", w); }`, `x.arm` testing `null`
with that message and `where`, then `armAt(clock(), at)` (SH). The same order: key, entry, reference, test, then the
clock (an internal `Error` without one, at the same point: I's getter is evaluated as `armAt`'s argument after the
test). `armAt` makes one `make` call, or one `test` and possibly one `make`, the same on both sides. ∎

**R62 (`cancel m[k].t`).** I: the key, then `e = entryIf(st[m], key)`; if present, `e[t] = null`. G: `{ const k = …;
const e = entryIf(v[q(m)] as any, k); if (e) e[q(t)] = null; }`. ∎ *Checks:* `entry timers` (an absent entry, a none
key, a none instant), `entry timer handler` (`on m[h].t`: port `"m.t"`, message `""`, the key in `ctx.key`).

## 5. The module lemmas: R63 to R69

**R63 (the imports).** V4. ∎ *Check:* `module.imports`.

**R64 (the type data `Ti`).** Each `const Ti: RType = js(t)` is, by V3(b), a value structurally equal to the `RType` t
at the place that names `Ti` (the generator's `typeRef` keeps a list of the JSON texts, so `Ti` is exactly `js(t)` for
the t it was made for), and the helpers read a type only by its properties (SH). ∎ *Check:* `module.type data`.

**R65 (the service data).** `service = js(serviceToData({ ...service, portByName: undefined }))`; the runtime reads it
with `serviceFromData`, which is `fromData` and rebuilds `portByName` from `ports` with the same port objects. By V3,
the result equals the typechecker's service up to `loc`, `undefined` properties and `portByName`, which is rebuilt
equal (same keys in the same order, mapping to the ports of the rebuilt list). This is PO17-D's service part. ∎
*Check:* `module.service data`.

**R66 (the component's data).** `name`, `variables` (name and type of each, in order), `per`, `timers`, `clocks`,
`lines` (`name`, `R`, `N`) are written with `js` of the typechecker's values, and `collections: "map"` exactly when a
variable is a map or a set; V3. The runtime's `entryTimersOf(variables)` is then the same function of equal data as
the interpreter's. This is PO17-D's component part. ∎ *Check:* `module.component data`.

**R67 (`init`).** V11. ∎ *Check:* `module.init`.

**R68 (the handlers).** The handler object has one property per entry of `component.handlers`, keyed `q(key)` in the
same order (`p?m`, `T?`, `m.t?`), each the arrow function `(v, a, x) => { [[body]] }`. `hasHandler` and the
dispatch of `run` are V11's. A timer's handler receives `[]` and the context's `key` (the entry's key for `on
m[k].t`), as I binds `h.key` to `ctx.key` and has no parameters. ∎ *Checks:* `module.handlers`, `entry timer handler`.

**R69 (the reads, item 9).** I (`DslComponent.read`): an environment with the parameters bound to the arguments and the
instance's key, the value of `e` on the variables, then `checkRead(type, value, what, where)`, whose error carries the
read's line. G: `(v, a, x) => checkRead(T, [[e]], what, w)`, the same function (SH), with `v` the variables, `a[i]` the
i-th parameter and `x.inst` the instance's key. `[[e]]` is the image of `e` under R1 to R45, whose lemmas are about an
expression in any environment of parameters; a read has no port, no key and no local but the names its aggregates bind. The
typechecker refuses in `e` every form that calls `x` for more than `x.inst` (RD1: externals, the clock, counters, `new`),
so the template has no effect, and no template of an expression assigns to `v`. The runtime gives the read the same form of
a map or a set as it gives a handler. ∎ *Checks:* `module.reads`, and `run-timed.ts --frontend`, which runs the module's
read beside the interpreter's at each read.

## 6. V12: the evaluation order, collected

After M2 every template evaluates its holes in I's order and fails at I's point; the places where that was not so
before M2 are now proved in their lemmas:

| Point | I | G after M2 | Lemma |
|---|---|---|---|
| an external's arguments | each evaluated and refused (bigint) before the next | `x.arg` on every argument that may be a bigint (A, A') | R24, R42 |
| a date operation | both operands, then the none test | `dateBin` after both (C) | R35, R36, R43 |
| a calendar function | both arguments, then the none test | `calendar` after both (B) | R37, R44 |
| two instants | both references, then the none test | `x.ref`/`x.shift` carry none; `x.test` after both (K) | R39, R45 |
| two timeline values | both references, then the none test with `where` | `x.lineTest` after both, with `where` (F, L) | R41, R45 |
| `start T at t` | the none test with `where` | `x.start` with `where` (E) | R58 |
| an entry's timer | key, entry, reference, test, clock | the same, `x.arm` with message and `where` | R61 |
| a send | the key, then each argument evaluated and checked before the next | the same | R49, R50 |
| a put | the key, each field evaluated and checked in order, then the capacity | the same | R51 |
| a field write | key, entry, value | the same | R52 |
| `and`, `or` | short circuit | short circuit | R22, R23 |

No side condition of class O (order) remains. The one side condition that does not hold is of class V (value): F1.

## 7. V13: the theorem

**Theorem (V13, the component).** Let P satisfy H1 and let code be the module `generateTs` writes for P (after M2).
Suppose every plain arithmetic node of code satisfies the side condition of R9 to R11 as corrected in section 9 (the
bounds of both operands within the safe integers; *SC-F1*). Then PO17-C holds for P and code: `init` and `hasHandler`
agree (V11), and for every handler h, every V, args, choose and ctx satisfying H2 to H6, `componentImpl(code).run` and
`DslComponent(P).run` give the same observation O1 to O4.

**Proof.** By V11, the run of h starts on both sides from configurations σ0 ~ γ0 (V8), with empty logs. The body of h
is a statement list; by sequencing (section 4) and induction on its syntax, each statement s satisfies S(s): the
statement lemmas R46 to R62 prove it from E of its expressions and S of its sub-statements (the `if`'s branches, the
`for`'s body), and the expression lemmas R1 to R45 prove E from E of the sub-expressions (structural induction; the
aggregates and the `for` add an inner induction on the finitely many keys copied at the start). The dispatch lemmas
(D in section 3, and the statements' in section 4) ensure each node is matched with its own template. The templates use
only their holes, the context `x`, the shared helpers (SH), the `Ti` (R64) and names that mean what the lemmas say
(V4), and erasure changes nothing (V5). So the run ends on both sides either normally in σn ~ γn, or with ≡ thrown
values after equal logs. In the first case V11's conversion gives ≡ variables, the same sends and timer operations;
in the second the thrown values are ≡. The logs are equal throughout: O1. The inputs are not changed by either run
(V11): O4. With V2 and PO17-D (R65, R66, V3) this gives PO17 for a step of a program that meets SC-F1. ∎

**What it assumes.** H1 to H6 (the well-typed inputs of po17-proof.md 1.2 and 1.3, made explicit), the engine (A1),
the toolchain (A2, which carries V5), the runtime the module was made for (A3, monitored after M2 by `version` and
`checkModuleVersion`), a host that leaves the built-ins alone (A4), and the interpreter as the reference (A5).

**What it does not give.** For a program with a plain arithmetic node whose operand bounds are not safe, PO17-C fails
(finding F1, probes in section 9). V13 as po17-proof.md states it is about the validator of M4: it follows from this
theorem once the validator checks the side conditions listed in the lemmas (including SC-F1), since a module the
validator accepts is then an image under the rules with their side conditions met, which is all the proof above uses.

## 8. The bounded checks

`packages/vizlang/test/po17-lemmas.ts` (run with `npm run test:po17-lemmas -w vizlang`, or `npx tsx
test/po17-lemmas.ts` in `packages/vizlang`). No runtime dependency: it parses and typechecks each program, writes the
module with `generateTs` into a temporary directory (the runtime imported from the sources), loads it, and runs each
handler through `DslComponent.run` and `componentImpl(generated).run` on the same inputs, each side on its own copy.
The environment is a concrete clock (now = 1000), a counter for timeline `H` (now = 50) and one for `L` (now = 80),
`today` for `Day` and `Half`, a `fresh` that counts, and a `choose` whose answer depends on the name and arguments (so that a short circuit or a wrong
argument changes the log), with an external `stop` that throws an object, which must come out of both runs as itself.
Everything is logged (O1) and the comparison is strict (section 0). Inputs: every value of a small domain, crossed
with the edge values (0, ±1, the ends of the range, ±(2^53 − 1), operands whose product is beyond 2^53, none for
each kind that has it). The module checks (R63 to R69, V2, V3, the shared helpers) compare the module's data with
the typechecker's.

**Coverage.** Every rule has at least one check; the script fails if one has none, or if a check runs no case.

| Rule | Lemma | Checks (cases) |
|---|---|---|
| R1–R5 | §3 atoms | `atoms` (2) |
| R6 | §3 R6 | `id.enum.*` ×8, `id.bindings`, `id.per` (22) |
| R7 | §3 R7 | `new` (1) |
| R8 | §3 R8 | `today`, `today.two` (4) |
| R9 | §3 R9–R11 | `int.small +`, `int.edge +`, `int.exact +`, `bounds.sum at the limit`, `bounds.sum past the limit (finding F1)`, `finding F1: …` ×5 (169) |
| R10 | §3 R9–R11 | `int.* -`, `bounds.difference past the limit (finding F1)`, `finding F1: …` ×5 (167) |
| R11 | §3 R9–R11 | `int.* *`, `int.exact` of every operator, `int.negative-zero`, `bounds.product at/past the limit`, `finding F1: …` ×5 (468) |
| R12, R13 | §3 R12–R13 | `int.* /`, `int.* %`, `bounds.quotient`, `bounds.remainder` (200 each) |
| R14 | §3 R14 | `int.negative-zero`, `int.neg`, `finding F1: … negation` (23) |
| R15–R17 | §3 R15–R17 | `int.min`, `int.max`, `int.abs` (45, 45, 9) |
| R18 | §3 R18 | `int.round_div` and `int.round_div.edge`, each of five modes (750) |
| R19 | §3 R19 | `int.* <`, `<=`, `>`, `>=` (620) |
| R20 | §3 R20 | `int.* ==`, `!=`, `ordered ==`, `ordered !=`, `eq.kinds` (358) |
| R21–R23 | §3 R21–R23 | `bool` (4) |
| R24, R42 | §3 R24, R42 | `call.order`, `call.beyond`, `call.helper`, `call.thrown`, `bool`, `finding F1: … argument` (29) |
| R25–R27 | §3 R25–R27 | `coll.read`, `bounds.size, count and sum` (36–45) |
| R28, R29 | §3 R28–R29 | `coll.aggregates`, `bounds.size, count and sum` (27) |
| R30–R33 | §2 V7 | `bounds.*` ×9 and the F1 checks (30, 9, 18, 130) |
| R34 | §3 R34 | `ordered <` … `>=` (48) |
| R35, R36, R43 | §3 R35, R36 | `date.arith`, `date.compare`, `date.form: …` ×16 (≈400 each) |
| R37, R44 | §3 R37 | `date.calendar`, `date.form: …` ×16, `date.domain: …` ×8 (466) |
| R38, R39 | §3 R38–R39 | `time.compare`, `time.form: …` ×10 (366) |
| R40, R41 | §3 R40–R41 | `timeline.compare`, `timeline.form: …` ×9 (228), `timelines.two: …` ×7 (126) |
| R45 | §3 R45 | the time, timeline and entry-timer checks (762) |
| R46 | §4 R46 | `assign.*` ×7, `assign.range` (21) |
| R47, R48 | §4 R47–R48 | `time.store and timers`, `coll.put`, `coll.setField`; `timeline.store`, `timelines.two: …` ×7 (78; 130) |
| R49, R50 | §4 R49–R50 | `send`, `send.keyed` (24, 6) |
| R51–R54 | §4 R51–R54 | `coll.put`, `coll.setField`, `coll.remove and add` (36 each) |
| R55, R56 | §4 R55–R56 | `for and if` (27) |
| R57, R58, R60 | §4 | `time.store and timers` (6) |
| R59 | §4 R59 | `date.timer` (4) |
| R61, R62 | §4 R61–R62 | `entry timers`, `entry timer handler` (42, 36) |
| R63 | §5, V4 | `module.imports` (4) |
| R64 | §5, V3 | `module.type data` (4) |
| R65 | §5, V3 | `module.service data` (16) |
| R66 | §5 | `module.component data` (4) |
| R67 | §5, V11 | `module.init` (4) |
| R68 | §5, V11 | `module.handlers`, `entry timer handler` (38) |
| R69 | §5 | `module.reads` |
| V2 | §2 V2 | `V2.reduction` (a three-level search, every step compared) |
| G3 | SH | `shared helpers` (26 helpers, the same function objects) |

**Results** (the script run on a scratch copy of `origin/fix/po17-m2` at 142ec74, Node 20):

- **156 checks, 4,288 cases; 149 pass, 7 fail.** The 7 failures are the probes of finding F1 (five `finding F1: …`
  checks and two `bounds.… (finding F1)` checks). Every other check passes: every rule's lemma agrees with the
  bounded run on its domain. Time: about 1.5 s with a warm transform cache, about 12 s cold.
- **On the current release** (`release/0.2` at 8a0a3ab, without M2) the same script fails 29 checks: the 7 of F1 and
  22 that are the divergences M2 fixes (A, A' in `call.order`; B and C in `date.form`/`date.calendar`; D in
  `int.small *`, `int.neg`, `int.negative-zero`, `bounds.product at the limit`; E in `time.store and timers` and
  `entry timers`; F and L in `timeline.form`/`timeline.compare`; K in `time.form: b = t < m[n].s`; and `shared
  helpers`, since `dateBin` does not exist there). So the checks see each divergence of po17-proof.md section 2.
- **The three fixes of #43 reverted** one at a time in a copy of the M2 sources (G3's requirement): `checkAssign`
  without ordered fails `assign.ordered`; the bigint refusal removed from `x.arg` fails `call.order`; the
  interpreter's own-property test replaced by `in` fails all eight `id.enum.*`. Since M5 these reverts are run by the
  gate G3 (`test/po17-gates.ts`), on copies of the sources. #43's fix in `call` itself, reverted alone, failed no check:
  `x.arg` refuses every argument that may be beyond 2^53 first, and the validator refuses a module that passes one
  bare (R24), so no validated module reaches `call`'s own check. M5 added `call.helper`, which runs the module of
  `call.beyond` with `x.arg` taken out, so that this revert fails a check too.

The script is part of `npm test` (and so of `npm run check`) since M2 (#51) and the F1 fix (#54) are on the release:
all 156 checks pass there, in about a second (157 since M5 added `call.helper`, 165 since O6 of
item5-proof.md added `date.domain`, 173 since the two timelines). Before them it failed by design (7
checks, the F1 probes, on the M2 code; 29 on the release before M2). `npm run test:po17-lemmas -w vizlang` runs it
alone.

## 9. Findings

### F1 (fixed in #54): a plain `+`, `-` or `*` whose operands may be exact integers beyond 2^53

This section describes the generator before #54, as found; the guard is now the one of R9 to R11.

**Where.** `gen/ts.ts`, `expr`, case `bin`, operators `+`, `-`, `*`: the plain form was written when `safe(e) &&
!(e.op === "*" && negZero(e))`. `safe(e)` bounds the node's result only. Rules R9 to R11 (and, through R24's
`mayBeBig`, the external arguments).

**Why the proof fails.** The plain template is exact only for number operands (section 3, R9 to R11); an operand is a
number when its value is safe (V6(a)), which V7 guarantees when the operand's bounds are safe, not when the node's
are. For `+` and `-` the bounds of two unsafe operands can cancel; for `*`, a factor whose range is `[0, 0]` makes the
product's bounds safe whatever the other factor's. The operand is then an exact intermediate, a bigint, from a helper
(`imul`, `iadd`, `isub`, `sumOf`, `roundDiv`, …) below the node.

**Probes** (each a bounded check of the script; the outputs are the script's on the generator before #54; all pass
now):

```
var k: int[94906266..94906267] = 94906266        // k * k > 2^53 - 1
var x: int[-10..10] = 0
x = k * k - k * k       interpreter: x = 0      generated: runtime.out_of_range "'x' = 0 is outside int[-10..10]" (0n)
x = k * k - k * k + 1   interpreter: x = 1      generated: TypeError "Cannot mix BigInt and other types"
x = -(k * k - k * k)    interpreter: x = 0      generated: TypeError
b = k * k - k * k == 0  interpreter: b = true   generated: b = false (0n === 0 is false)
b = f(k * k - k * k)    interpreter: f(0) is called   generated: runtime.beyond_exact, f is not called

on cli?Go(a, b) with a: int[0..9007199254740991], b: int[0..1]
x = a + b - 1  (a = 2^53 - 1, b = 1)   interpreter: x = 2^53 - 1   generated: TypeError
on cli?Go(a, b) with a: int[-9007199254740991..0], b: int[0..1]
x = a - b + 1  (a = -(2^53 - 1), b = 1)  interpreter: x = -(2^53 - 1)   generated: TypeError
```

The second form is ordinary code (a counter near the top of a full-width range, plus one, minus one). Every value of
every variable, argument and send in these probes is within its declared type; the programs typecheck.

**Why nothing caught it.** The conformance suite has no program of this shape; the prototype's structural validator
copied the generator's side condition (the node's bounds) into its rule, so it accepted the same code; the
prototype's lemma checks did not run an operand beyond 2^53 under a safe node.

**Proposed change (for the owner).** In the case `+`, `-`, `*`, write the plain form only when `safe(e) && safe(e.l)
&& safe(e.r)` (and, for `*`, not `negZero(e)`); the side condition of R9 to R11 becomes "the bounds of the node and
of both operands lie within the safe integers" (SC-F1), which the proof of section 3 then closes, and the validator of
M4 checks it. Unary `-` needs nothing (R14: its operand's bounds are safe iff the node's are). With SC-F1, a plain
node's value is again always a safe number, so R24's use of `safe(ei)` in `mayBeBig` closes too. The cost: programs
whose nodes have unsafe operands use the exact helpers there, as their operands already do. The change alters no
verdict of `viz check` (the checker runs the interpreter, not the generated code); it changes the generated text of
the affected programs only.

**Status: fixed in the generator** (PR #54, this exact change, with the conformance case `po17-f1-operand-beyond`,
which fails on the previous generator), in line with decision Q4 (fix the generator rather than validate around it).
With it, every program meets SC-F1 by construction, and V13 holds without a restriction; the validator of M4 still
checks SC-F1.

### Other observations (they close, but the owner may want them)

- **O-a. Instant comparisons have no `where`.** I's `runtime.instant_none` for two instants compared (R39) has no
  `where`, unlike the timeline case (R41) and `start T at t` (R58). G gives none either, so the observation agrees
  (Q3 is met). Whether `viz check` should name the line there is a question for the spec, not for PO17.
- **O-b. The interpreter's `init` shares the declaration's empty collections.** `DslComponent.init` returns
  `v.init`, the same `[]` object of the typechecked component on every call; only the top object is new. The values
  are equal (V11), nothing writes into them, and the statement asks "a new object each time" of the generated side
  only; noted for the reviewer of V11.
- **O-c. The hypotheses of the statement.** po17-proof.md 1.2 states the inputs by type. The proofs also use: a
  collection has at most `max` entries and distinct keys (V7's bound of `size` and `count`), a record has every field
  and timer of its type, and the context gives every clock, counter and date clock the component uses (H2, H5). They
  are what a step's state satisfies (V6), so the statement is unchanged in substance; section 1.1 makes them explicit.
  A key or instance key is opaque (a rule of the typechecker), so its bound is never used.

## 10. What is not verified

- **The proofs are written, not machine-checked** (Q7 (a)); they need the review this document asks for.
- **V3's conditions** (no record key `$map`, `$set` or `__proto__` in the data of a service or a type) are argued
  from the typechecker's fixed property names and checked on four modules; no exhaustive inspection of every place a
  user name can become a record key of `RService` was made (the reserved-name rule covers variables, map fields and
  enum values; the timers of a map's entries are field names of its type and are assumed covered by it).
- **SH's determinism** of the shared helpers is by inspection of `impl.ts`; the calendar (`dates.ts`) and the order of
  decimals (`ordered.ts`) are used as functions of their arguments, not proved correct (they are shared, so they need
  not be for PO17).
- **The bounded checks run one or a few programs per rule**, on small domains and edge values, on one engine (Node
  20 on Windows). They are evidence for the lemmas, not a proof; the corpus validation is M4/M5's (G1, G4).
- **V2's check explores three levels of one program**, not the corpus.
- **The M2 code was read and run from a scratch copy of `origin/fix/po17-m2` (142ec74)**, not from the release; if
  M2 changes before it merges, the lemmas R24, R35 to R45, R58, R61 must be read again against it.
- On the release with M2 and F1 merged into this branch: `npx tsx test/po17-lemmas.ts`, 156 checks, 4,288 cases,
  0 failed, rules covered 72 of 72; `npx tsc --noEmit` passes. CI runs it with `npm run check`.

## 11. For the reviewer

1. Check D (section 3) and the statements' dispatch (section 4) against `expr`/`stmts` and `eval`/`exec`: each AST
   node is matched to its own template.
2. Check V7's cases against `bounds` line by line, and the claim of R9 to R11 that the node's bound is not enough
   (F1's probes).
3. Check SH: that each helper the templates call is re-exported, not re-implemented, and reads only its arguments.
4. Check R24's side condition (`mayBeBig`'s exclusions) and R38/R40's (`type.none_stored_only`).
5. Decide F1 (section 9).
