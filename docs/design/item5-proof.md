# Item 5: engine E4 for opaque values and dates (PO7, PO8): the proof

The proof document of item 5 of the 0.2 design (docs/design/0.2-design.md, "Engine E4 for opaque values and dates",
obligations PO7 and PO8). It extends engine E4, the BDD engine of 0.1 (`viz check --engine bdd`), to opaque values
and to dates, and proves that its verdicts are those of the default search. **Status: reviewed and decided
(section 12); milestone M1, opaque values, is built (section 10).** "Today" below is E4 before M1.

## 1. Goal

E4 (docs/spec.md, "Engine E4"; `packages/vizlang/src/check/e4.ts`) keeps the control of a state explicit (a
*skeleton*, the state with each integer replaced by a placeholder `$j`) and its integers as a set, in a BDD over their
bits. A range of 10^9 costs its bits, not its values. Today it refuses every program with an opaque value
(`e4Refusal`: "it has opaque values") and every form of 0.1, dates included. Item 5 admits:

- **opaque values** (`type Token = opaque`), in variables, message fields, externals that are not `pure`, and
  properties that bind them;
- **dates** (F5b): date values in variables and message fields, `d ± n`, `d1 − d2`, the comparisons, `==` and `!=` with
  `none`, the calendar functions, and the clock of dates (`now(D)`, the windows `D[a..b]`) in a program without
  `time`;
- **values of `duration` types** (`type Grace = duration { 3d, 7d }`) in variables and message fields, explicit in
  the skeleton like an enum, and as the right operand of `d ± ·` (O5 (a), section 12).

The keyed forms (keys, `new`, `per`, maps and sets), `time`, timers at a date, ordered values, timelines, brokers and
`pure` externals stay outside E4 in 0.2 (section 11).

## 2. The obligation

Let E2 name the default search, as the 0.2 design does: the explicit search with renaming of opaque values (E1 in
the engine table of docs/design/0.1-language.md), listing of integers and dates, and zones for the clocks of dates
(E3); that is `search` in `check/explore.ts` for the forms of 0.x and `exploreKeyed` in `check/keyed.ts` for the
forms of 0.1. "E4 agrees with E2" (written E4 ≡ E2) means what the E4 differential test checks today
(`test/differential/run-e4.ts`):

1. the same `result` (`proved`, `violation`, or `violation` of kind `unreachable_goal`);
2. for a violation, E4 finds a failure at the same breadth-first level as E2's, E2's kind and property are among the
   failures E4 finds at that level, and E4's counterexample has that level's length and is replayed by `viz run`.

The test also checks what E4 says of the failure it reports: its kind, property, code and values are those of the
replay, and where E2 gives the same counterexample they are E2's. The details are then the same too, but for words: E4
writes a detail as the search of the forms of 0.1 does (`check/keyed.ts`), and the search of 0.x says more (the state of
the protocol and what it allows there, the fields of a message sent outside it, why a `precedes each` fails). When E2
reports another failure of the same level, the two are not compared: both are failures of the program.

`inconclusive` (a budget, a BDD limit) is a resource limit, never a verdict, and is outside ≡: two results that are both
inconclusive are not counted as agreement.

**PO7 (opaque values).** For every program P in E4's subset of section 3, E4(P) ≡ E2(P). In particular the encoding
needs only k distinct names per opaque type, where k is the data-independence bound of P (Lemma 4), and the
abstraction of opaque values by their equality pattern is exact: it is the quotient of the concrete transition
system by the permutations of the opaque domain, and the verdicts of the quotient are the concrete ones.

**PO8 (dates).** For the same P with dates, every date operation is encoded as the exact relation of its concrete
function on the values the operation can receive, its runtime errors included, and E4(P) ≡ E2(P).

## 3. The design

### 3.1 Opaque values live in the skeleton

An opaque value is never put in the BDD. It stays in the skeleton, in canonical form: in each opaque type, the first
value a fixed traversal of the skeleton meets is `#1`, the next new one `#2`, and so on, as the codec of E2 writes it
(`check/state.ts`, "the values of the classes that the search renames are written in canonical form"). The
environment chooses a message's opaque fields one after the other, as E2 does (`forEachChoice` in
`check/domains.ts`): each field takes one of the values present in the skeleton, one of the fresh values that an
earlier field of the same message took, or one new fresh value. With n values of a type present and j fresh ones
already taken by earlier fields of the message, the new one is `#(n + j + 1)`; so a message with two fields of one
opaque type has, among its choices, two distinct fresh values (`#(n + 1)`, `#(n + 2)`), and a handler that fails only
when they differ is explored. An `==` or `!=` between opaque values is decided on the names, explicitly: it is not a
choice of the BDD. The skeleton's key is the JSON of the skeleton after the renaming (with E4's placeholders `$j`
numbered by the same traversal, `canon` in `e4.ts`).

The design's PO7 speaks of "k slots". With 3.1 the slots are the names `#1` … `#k` of the skeleton; Q1 records the
alternatives that put them in the BDD.

### 3.2 Dates are integer places, and `none` is in the skeleton

A date value is its unit index (0 for the first unit, as in 0.1). A date place in the skeleton holds either `none`
(explicitly, as an opaque place does) or a placeholder `$j` whose value is an integer place of the BDD, with the
range [0, N − 1] of its type. `==` and `!=` between dates accept `none` on either side, as 0.1 defines them (the
interpreter returns `l === r` and `l !== r` on the evaluated operands, `check/impl.ts`): two `none`s are equal, a
`none` and a date are not, and two dates are equal when their unit indices are. Each operand is, on the skeleton,
either `none` (the literal, or a place holding `none`) or an integer of the BDD (a placeholder, or the result of a
date operation, which is never `none`), so E4 decides the `none` part on the skeleton: if both operands are `none`,
`==` is true; if exactly one is, `==` is false; only when neither is, `==` is E4's integer comparison of the two,
tried both ways under its condition; `!=` is the negation in each case. Any other date operation on a `none`
(`<`, `<=`, `>`, `>=`, `d ± n`, `d1 − d2`, a calendar function) is the runtime error `runtime.date_none` of 0.1, and sending a `none` date is
`runtime.none_sent`, each raised explicitly.

### 3.3 The date operations

- `d ± n`, `d1 − d2`, and the comparisons are the integer circuits of E4 (two's complement adders on a width that
  holds every value of the operands' intervals; each comparison a choice tried both ways under its condition). The
  range check where a date is stored or sent is E4's range check, tried both ways. The right operand of `d ± ·` is
  a number of units or a **duration** (docs/spec.md, "Dates": with `1d`, `d + 7` and `d + 7d` are the same date).
  A duration counts units: the typechecker refuses any value of it that is not a whole number of units
  (`type.duration_not_whole_units`, `dateOp` in `lang/typecheck.ts`), and the interpreter divides it by G before the
  addition (`e.unit`, `check/impl.ts`; `dateBin` in the generated code). E4 does the same: a duration literal v is
  the constant v/G, a whole number, and the circuit adds that constant, never the v ms (with G = 1d, `d + 7d` adds 7,
  not 604,800,000). A value of a `duration` type (a variable or a field of a type such as `duration { 3d, 7d }`) is
  explicit in the skeleton, like an enum (O5 (a), section 12): assigned, copied or received in a message field (each
  value of the type a choice of the environment, as for an enum field), it stays on the skeleton, never in the BDD,
  so on each skeleton `d ± g` has a single right operand v, the skeleton's value, and the circuit adds the constant
  v/G. The typechecker tests every value of the type (`dateOp` refuses the program if any of them is not a whole
  number of units), so v/G is whole for every skeleton. A duration place multiplies skeletons by at most the size of
  its type's set.
- The calendar functions (`add_months(d, n)` with n a constant or an integer place, `month_start`, `day_start`,
  `weekday`) are **piecewise-affine tables**. For a function F and the interval [lo, hi] the operand can take (E4's
  `SymInt` carries it), the encoder computes, with the functions of `lang/dates.ts` themselves (through `calendar` in
  `check/impl.ts`, which raises their runtime errors), the maximal pieces [a_p, b_p] of [lo, hi] of two kinds: **value
  pieces**, on which F returns F(x) = x + c_p or F(x) = c_p, and **error pieces**, on which F raises a runtime error
  of 0.1 with code e_p (`add_months(@9999-12-01, 1)` raises `runtime.months_out_of_range`, the dates beyond the years
  0001 to 9999); for `add_months` with an integer place n, the pieces are taken for each value v of n's interval, one
  table per v. The encoding is a multiplexer: with an integer place n, the table of v is guarded by n = v (a
  comparison on n's bits), and within it, as for every other function, the operand's piece is selected by
  comparisons on the operand's bits; each comparison is tried both ways under its condition, as every comparison of
  E4 (so `add_months(@9999-12-01, n)` returns on the path n = 0 and raises `runtime.months_out_of_range` on the path
  n = 1, the same operand on both); on a value piece the result is its affine form, and on an error piece the
  path ends in the runtime error with code e_p, the violation E2 reports for the same operand. The table is **checked
  exhaustively** when it is built: for every x in [lo, hi] (and every n), F(x) is computed once; if it returns, x lies
  in a value piece that gives that value; if it raises, x lies in an error piece with that code. Only a table that
  fails this check (a disagreement between the table and F, never F's own runtime error) stops the build, with an
  internal error. The number of pieces
  is about the number of months (for `add_months` and `month_start`), of days (`day_start`) or of weeks times 7
  (`weekday`) in the interval.

  **The calendar's domain.** (What this paragraph says of 0.1 is how it was before O6 was built: since then `calendar`
  raises `runtime.calendar_out_of_range` for every operand outside D, `inCalendar` in `lang/dates.ts` is D, and M2
  encodes D's complement as an error piece with that code in place of the stop `limit.e4_calendar_domain`; section
  12.) An operand is an intermediate date, which no range check bounds (`d + k` with k up to the
  bounds of an integer type), and F returns an integer or raises a 0.1 error only inside the range of JavaScript's
  `Date` (|t| ≤ 8.64·10^15 ms, less a month at its start, where `month_start` would leave it). Beyond it, `add_months`,
  `month_start` and `weekday` return NaN today (with G = 1d, the unit 10^8 days after 2027-01-01 already does), which
  is neither a value nor a runtime error of 0.1. What E2 does next depends on the operation that reads it: an integer
  operation (`add_months(d + k, 1) − d`) fails with the JavaScript engine's own message, not a code of 0.1, and a
  comparison (`add_months(d + k, 1) > d`) is false, silently. E4 does not encode that case. Let D be the indices x
  whose local instant lies in [−8.64·10^15 ms + 31 days, 8.64·10^15 ms): on D every F returns an integer or raises
  its 0.1 error. Before a table is built, if the operand's interval [lo, hi] is not inside D (n's interval plays no
  part: `add_months` checks its result's year itself), E4 stops with `inconclusive` and the code
  `limit.e4_calendar_domain`, which is not a verdict, so ≡ is kept. Defining the case in the shared calendar is open
  item O6.

  **The table budget.** The calls of F are counted before any is made: a table costs hi − lo + 1 calls, times the
  size of n's interval for `add_months` with an integer place n. A table is built once per function, date type and
  pair of intervals and kept, and the calls of all the tables of a check are charged to one budget, the state budget
  (`--max-states`, 10,000,000 by default), as the state budget bounds the stretches of a start (`limit.date_stretches`)
  and the units of a message's dates (`limit.date_units`) before they are listed. A table that would take the total
  beyond the budget is not built: E4 stops with `inconclusive` and the code `limit.e4_calendar_calls`, whatever the
  order in which the BDD's node limit would meet the guards. (`add_months(d, n)` with n in [0, 10^9] needs 10^9 + 1
  calls for a single date, hours of work; the budget stops it before the first call.)
- A window `D[a..b]` on a message field is a comparison with `now(D) + a` and `now(D) + b`, tried both ways, the
  outside branch being the rejection of 0.1 (`Delivery.reason` `"window"`).

### 3.4 The clock of dates, without `time`

In a program without `time` (no `time` block, no timer, no time variable, no timed property, no contract timeout),
the clocks of dates move only by their boundary steps. When two clocks reach a boundary at the same instant, E2 takes
them in **separate steps**, in the clocks' declaration order (`tick` in `run/step.ts`: a unit ends "after the units of
the clocks before it that end at the same instant"), and the state between them is a state of the search, at the
same instant, where only the next of those boundary steps is enabled (every other step needs `now < end` of the
clock still due). `Clocks` (`lang/dates.ts`) keeps such an instant once in its segments, so E4 does not index
segments: it indexes **boundary events**. Let the event list be the pairs (instant, clock) of every boundary of every
clock in the run's range, sorted by instant and, at one instant, by the clocks' declaration order, E events in all.
E4 keeps one integer place `pos` in the BDD, the number of events taken (0 ≤ pos ≤ E), and a flag in the skeleton
saying whether the run has started. A position is a **segment start** when it is 0 or its last taken event lies at
an earlier instant than its next one (or no next one exists): the positions where E2's start can stand and time can
pass. The start (`begin`) sets `pos` to any segment start: one skeleton and the set of all segment starts, where E2
has one state per segment. A boundary step is `pos := pos + 1`, under `pos < E` and the range guards of 0.1; every
other action is taken under the condition that `pos` is a segment start (no boundary due at the current instant), a
table of 3.3's kind over `pos`. `now(D_c)` for clock c is the unit of clock c at position `pos` (the destination unit of
its last event among the first `pos`, or its unit at the run's first instant if it has none), a piecewise-affine
function of `pos` encoded as in 3.3. With the named zones of item 4 the event list is built from that item's f(L_i),
with one event per tick of a clock, as item 4's boundary step makes it (item4-proof.md 5.2 (1)): a clock's boundaries
at one instant (the empty units between them, Lemma 3 of item 4) make one event, whose destination unit is the next
non-empty unit, so the event list has one event where E2 takes one boundary step; events of different clocks at one
instant stay separate, as above. Nothing else changes.

A program with `time` or a timer at a date stays outside E4 (open item O3).

### 3.5 The subset

E4 accepts a program iff it uses only: the forms of 0.x that E4 accepts today (integers, enums, bools, `+` and `-`,
plain ports, faults, externals that are not `pure`, properties that bind no integer field); opaque types in variables,
fields and the arguments of externals that are not `pure`, and properties that bind opaque fields; date types in
variables and fields, values of `duration` types in variables and fields (explicit in the skeleton, 3.3), the
operations of 3.3 (the right operand of `d ± ·` an integer, a duration literal or a value of a `duration` type), and
`now(D)` and windows under the conditions of 3.4. `e4Refusal` keeps refusing everything else, with the reason.

## 4. The proof of PO7

### 4.1 The concrete system and its symmetries

Let C(P) be the concrete transition system of P: states as the semantics defines them (docs/spec.md, "Semantics"),
with opaque values drawn from an infinite set 𝕆_T for each opaque type T; an edge for every successor of every
enabled action, with every choice of the environment (a present value or any other value of 𝕆_T) and every
combination of external results. Its initial state holds no opaque value (opaque variables start as `none`).

Let Π be the group of the permutations π of ⋃_T 𝕆_T that map each 𝕆_T to itself. π acts on a state by renaming
every opaque value it holds (variables, messages in flight, the clients' last messages, property monitors), and on an
action by renaming the values it carries.

**Lemma 1 (equivariance).** For every state s, action a, results r of the externals and π ∈ Π: the step of a from s
with r ends in s′ with events e iff the step of π(a) from π(s) with r ends in π(s′) with events π(e); and s is a
violation (of any kind) iff π(s) is.

*Proof.* By induction on the step function (`run/step.ts`) and the handler (`check/impl.ts`). A handler reads an
opaque value only to move it (assignment, send, argument of an external) or to compare it with `==` or `!=`
(docs/spec.md, "Types": "can only be moved, stored and compared with == / !="); a renaming that is a bijection
preserves the result of every such comparison and commutes with every move. The results of an external that is not
`pure` are chosen by the environment independently of its arguments (both are explored), so the same r is available
on both sides. A property monitor's transitions compare the values it binds with the values of events by equality
only, so the monitor of π(s) is the renamed monitor of s, and it fails on one side iff on the other. Deadlock and
obligation are decided from the enabled actions and the protocol states, which a renaming does not change. Goals
match events by equality in the same way. The environment's choices are closed under π, field by field: for each
opaque field, "a value present in s", "the value an earlier field of the message took" and "any value not present in
s nor taken by an earlier field" are each mapped by π onto the same choice from π(s), since π maps the values present
in s onto those present in π(s) and the earlier fields' values onto π of them. ∎

**Lemma 2 (the quotient is exact and keeps levels).** Let C/Π be the system whose states are the orbits [s] = { π(s) }
and with an edge [s] → [s′] iff some member of [s] has an edge to some member of [s′]. Then:
(a) [s′] is reachable in C/Π at breadth-first level ℓ iff some member of [s′] is reachable in C at level ℓ;
(b) a violation of a given kind and property is reachable at level ℓ in C iff in C/Π;
(c) a goal is reachable in C iff in C/Π.

*Proof.* By Lemma 1, if s → s′ then for every π, π(s) → π(s′); so from any member of [s] there is an edge to a member
of [s′] whenever some member of [s] has one. Then (a) by induction on ℓ: the initial orbit is a singleton (no
opaque value), and every path of C/Π lifts to a path of C of the same length, starting at the initial state, by
choosing at each step the member the previous step reached; every path of C projects to one of C/Π. (b) and (c)
follow, since violations and goals are invariant under Π (Lemma 1). ∎

**Lemma 3 (canonical form).** For skeletons σ1 and σ2 of states without integers (or with integers replaced by
placeholders numbered by the traversal), canon(σ1) = canon(σ2) iff σ2 = π(σ1) for some π ∈ Π.

*Proof.* The traversal of the skeleton is structural: it visits the places in a fixed order that depends on the
shape of the state (variables in declaration order, queues in order, monitors in order), not on the values in them,
since E4's subset has no collection whose order depends on its entries (maps and sets are refused). Renaming each
type's values by first appearance is then a bijection onto `#1 … #n`, so σ and canon(σ) are in one orbit; and two
skeletons in one orbit have the same equality pattern at every position of the traversal, hence the same canonical
names. The placeholders `$j` are numbered by the same structural traversal, so the renaming does not touch them. ∎

**Lemma 4 (the data-independence bound k).** Let p_T be the number of places of type T in a state of P (variables,
fields of the messages a queue can hold, the clients' last messages, the values property monitors bind), a finite
number fixed by the declared queue sizes and the program. Every canonical skeleton uses names among `#1 … #p_T`, and
the environment's fresh values in one message are `#(n + 1) … #(n + f)` with n ≤ p_T and f ≤ f_T, the greatest number
of fields of type T in one message. So k_T = p_T + f_T names suffice for T, and E4 never needs more.

*Proof.* A state holds at most p_T values of T, so at most p_T distinct ones, named `#1 … #n` with n ≤ p_T by the
canonical renaming. Within one message, each field needs one value not present in the state nor taken by an earlier
field (any one is in the same orbit, by Lemma 1, applied to the state extended by the fields chosen so far), and the
next unused name is one; a message takes at most f_T of them. ∎

### 4.2 E4 computes the quotient, with integers as sets

An E4 state at level ℓ is a pair (σ, S): σ a canonical skeleton, S a set of valuations of its integer places. It
stands for the set γ(σ, S) = { [σ[v]] : v ∈ S } of orbits of C/Π, where σ[v] puts the values v in the placeholders.

**Lemma 5 (one step).** For every (σ, S) and every action a of the skeleton (with its choice of opaque values among
those of σ and the fresh one), E4's successors of (σ, S) by a, each under its path condition and after
canonicalization, stand for exactly the orbits that C/Π reaches from γ(σ, S) by a.

*Proof.* Without opaque values this is the existing argument of E4 (its header in `e4.ts`: the handler runs over
bit-vectors; every comparison, every range check of a stored or sent value and every check of an external's argument
is a choice tried both ways under its condition; per path the image of S under the path's relation is the set of next
valuations). The checks are those of the interpreter, one for one:
in the subset, an integer raises a runtime error in `DslComponent` in exactly two ways, `runtime.out_of_range` (a value
stored in a variable or sent in a field) and `runtime.beyond_exact` (an argument of an external beyond ±(2^53 - 1));
an intermediate value has no check, since the circuits and the interpreter's integers are both exact. (Until the fix
of defect 46 of the review of PR #18, E4 made no choice for the second, so this lemma did not hold for a program that
reaches it: E4 could answer `proved` where E2 reports the error. `SymComponent.exact` makes it.) With opaque values,
each `==` and `!=` on them is decided on σ's names, the same for every v ∈ S (they do not depend on integers), so it does not split S. The
successor skeleton is canonicalized (Lemma 3), and canonicalization permutes only opaque names, not placeholders,
so the relation between the placeholders of the two skeletons is unchanged. By Lemma 1, applied field by field, the
choice of the fresh value `#(n + j + 1)` for a field after j fresh ones stands for every choice of a value not present
in σ nor taken by an earlier field of the message, and the choices of 3.1 cover every equality pattern of a message's
fields with the state's values and with each other. ∎

**Theorem 1 (PO7).** For every program P in the subset, E4(P) ≡ E2(P).

*Proof.* By induction on the levels, with Lemma 5, the union over E4's states at level ℓ of γ(σ, S) is the set of
orbits of C/Π first reached at level ℓ (E4 keeps, per skeleton, the values reached for the first time, as today).
A failure is found by E4 at the first level where a member of some γ(σ, S) fails, which by Lemma 2 is the first
level where C has a failure of that kind and property. E2 renames opaque values in the same way (docs/spec.md,
"Values"; the codec of `check/state.ts`) and, for groups of integers used like opaque values, renames them within
their regions; both are quotients of C by symmetries that preserve violations and levels (the same argument as
Lemmas 1 and 2, with the region-preserving permutations of the integer groups), so E2's first failing level is also
C's, and E2's kind and property are among those failing in C at that level. With no failure at any level, both
explore every reachable orbit and return `proved` (or `unreachable_goal` for a goal no orbit reaches, Lemma 2 (c)).
E4's counterexample is built as today (values picked in the failing set, a predecessor at each level), with one
addition: at each step the replay runs the concrete step function from the concrete state and keeps the successor
whose canonical skeleton and integers are those of the witness's next state (as E2's `replay` does), giving each new
opaque value a name not used before in the trace (`TraceFresh`). So `viz run` replays it, and its length is the
level's (for a program with a clock of dates, `viz run` replays its conversion, Theorem 2's proof). ∎

## 5. The proof of PO8

**Lemma 6 (date values).** The map from a concrete date value to E4's representation (`none` in the skeleton, or a
placeholder whose BDD value is the unit index) is a bijection onto the skeleton-and-valuation pairs with the index in
[0, N − 1], and E4 adds no other value: the range check of 3.3 makes every out-of-range store or send the runtime
error of 0.1 on the path where it fails.

**Lemma 7 (linear operations).** `d ± n`, `d1 − d2` and the comparisons are E4's integer operations on unit
indices (for `==` and `!=`, once 3.2 has decided the cases with a `none` on the skeleton), after a duration operand
of `d ± ·` is converted to its number of units; 0.1 defines them as exactly these operations (docs/spec.md, "Dates":
"Inside, a date is its unit index", and a duration in `d ± ·` is a whole number of units), so the existing
exactness of E4's circuits (two's complement on a width that holds the operands' intervals) carries over.

*Proof of the conversion.* The interpreter evaluates `d ± v` for a duration v as the integer operation on d and v/G
(`e.unit` = G, `check/impl.ts`), and the typechecker has refused the program unless every value v the operand can
take is a multiple of G (`dateOp`, `type.duration_not_whole_units`, which tests each value of a `duration` type),
so v/G is a whole number. In E4's subset (3.5) the operand is either a literal, a single v, or a value of a
`duration` type, which the skeleton holds explicitly (3.3), so that on each skeleton it is again a single v, the
skeleton's value, exactly the value the interpreter reads in the concrete state that the skeleton represents (a
duration place is explicit, as an enum place is: the skeleton holds the concrete value itself, and Theorem 1's
induction treats it as it treats an enum place). In both cases E4's constant v/G is the interpreter's right operand, and the integer operation that
follows is the same on both sides. ∎

**Lemma 8 (calendar functions).** For every calendar function F and operand interval [lo, hi] inside the calendar's
domain D of 3.3, and for `add_months` with an integer place n also n's interval [n_lo, n_hi], the paths of the
multiplexer of 3.3 are exact: the value paths relate the arguments' bits and the result's bits by exactly { (x, n,
F(x, n)) : lo ≤ x ≤ hi, n_lo ≤ n ≤ n_hi, F returns at (x, n) }, and the error paths are taken by exactly the arguments
{ (x, n) : lo ≤ x ≤ hi, n_lo ≤ n ≤ n_hi, F raises at (x, n) }, each ending in the runtime error with F's code (for a
function of the operand alone, or `add_months` with a constant n, the same with n fixed).

*Proof.* For each value v of n, the guard n = v selects v's table, and the guards of the values of [n_lo, n_hi] are
disjoint and cover it; within a table, the pieces cover [lo, hi] and are disjoint (they are built as a partition of [lo,
hi] into value and error pieces); the selection by comparisons on n and on the operand is exact (E4's comparison
circuits, each tried both ways under its condition), on each value piece the affine form equals F at every point, and on
each error piece F raises the piece's code at every point, which the exhaustive check of 3.3 verifies for every x (and
every n) before the search starts; a table that fails the check stops the build with an internal error, never a verdict.
On D, F returns an integer or raises its 0.1 error at every point, so the check meets no third outcome; an interval
that leaves D, or a table beyond the budget, is not built and E4 stops with `inconclusive` (3.3), which ≡ leaves out.
F itself is the function of `lang/dates.ts`, the one implementation shared with the interpreter, `viz run`, the runtime
and the generated code. ∎

**Lemma 9 (the clock as an event position).** In a program without `time`, consider a stored state of the 0.1
search whose date clocks have taken the first p boundary events. Let Z_p be: at a segment start p, the values the
clocks of dates take at the instants from b_p, the first instant of the segment that begins there, up to and
including b', the instant of the next event (time can stand at b' until that boundary step is taken); at a position p
inside a group of events at one instant b, the single instant b. Then the stored zone z lies between the first instant
and Z_p ({b_p} ⊆ z ⊆ Z_p; inside a group, z = {b}), and the zone after time passes, elapse(z) (`elapse` in
`check/timed.ts`: the zone let grow under the invariants of the state), is Z_p. The stored zones of one discrete state
can differ, but the expansion of a stored state reads only its discrete part and elapse(z), so the search over
(discrete state, event position) has the same reachable discrete states, at the same first levels, and the same first
failing level, with its kinds and properties, as the zone search.

*Proof.* The search stores a successor's zone as the step leaves it, before time passes, and lets time pass when it
expands the state (`expand` in `check/keyed.ts`: the checks on arrival read the discrete state, then
ze = elapse(z), and every step and its guards are evaluated on ze). Without `time`, no step makes a clock other than a
date clock's end, no guard reads a clock except the date clocks' `now < end` (every non-boundary step) and
`now >= end` (the boundary step), the only invariants are `now <= end` of each date clock, and no property has a time
bound, so there is no alarm. Every zone with {b_p} ⊆ z ⊆ Z_p has elapse(z) = Z_p: elapse is monotone for inclusion,
time passing from b_p under the invariants reaches every instant up to b' and no later one, and Z_p is closed under
it. By induction on the search (`run/step.ts`): `begin` chooses a segment and stores the instants of the whole segment
(the time left in it any of [0, its length], `begin` in `run/step.ts`), which is Z_p. A non-boundary step at a
segment start p is taken from elapse(z) = Z_p under `now < end` of every clock, which keeps the instants of Z_p before
b', b_p among them; it resets nothing, so it stores a zone between {b_p} and Z_p. The boundary step of the first event
at b', taken at b' (`now >= end`), stores the single instant b' at position p + 1: if more events lie at b', that is
Z_{p+1}, and every clock still due has `end = b' = now`, so time cannot pass and elapse leaves it; otherwise p + 1 is
a segment start with b_{p+1} = b', and the stored zone is its first instant. Inside a group at b no non-boundary step
is enabled, and the only step is the next event of the group, in declaration order (the guard of `tick` on the clocks
before it), with the same result. So elapse(z) is a function of p, and E4's condition "`pos` is a segment start" on
the other actions is exactly E2's guard `now < end` of every clock, evaluated on elapse(z).

Several stored zones of one discrete state at a segment start can arrive: a `begin` into the segment stores Z_p, a
boundary step into it stores {b_p}, a non-boundary step stores the instants before b'. They have the same elapse(z),
so their expansions give the same successors and the same failures. Inclusion (D3) keeps a zone only if no stored zone
of the same discrete state contains it. A zone it drops is contained in one stored before it, at the same or an
earlier level (breadth-first), whose expansion gives the same successors and failures. A zone it keeps beside an
earlier one is expanded at the same or a later level and adds no successor and no failure that the earlier one did not
give at an earlier or the same level. So, whichever copies the store keeps, each discrete state is first reached at
the same level, and the first level at which a failure is found, with its kinds and properties, is the same. Both
searches take the same actions (`begin`, boundary steps one event at a time, the other actions) in the same
breadth-first order, so these first levels are those of the search over (discrete state, event position). ∎

**Theorem 2 (PO8).** For every program P in the subset, E4(P) ≡ E2(P).

*Proof.* Lemmas 6 to 9 make every date operation and the clock exact relations on the BDD, which is the hypothesis of
Lemma 5 for the new operations; Theorem 1's induction then applies unchanged. The windows are comparisons (Lemma 7).

The witness of a program with a clock of dates holds the checker's actions `begin` and boundary steps (`tick`), which
`viz run` refuses (`run/run.ts`: "action 'begin' is the checker's: a trace gives the start of the run as 'start',
and the units of a date end as time passes"). Before the replay, E4 converts them as E2 does (`check/keyed.ts`, the
counterexample's `start` and `advance`), with the instants of the event list in place of E2's solved zones: `begin`
at the segment start p becomes the run's `start`, the first instant b_p of that segment (any instant of the segment
gives the same discrete state, Lemma 9); a boundary step whose event lies at an instant b' later than the current one
becomes `advance` by b' minus the current instant, and the further events at b' add nothing, since `viz run`'s
`advance` takes every boundary at b' at its instant, in the clocks' declaration order, as the event list does; every
other action is kept, at the current instant. The level, and so the length ≡ compares, counts the search's actions,
`begin` and each boundary step included, as E2's level does. The replay of the converted trace is checked as today
(the kind and property of the failure); a mismatch is an internal error, never a verdict. ∎

## 6. Effect on the search and the counts

- **Programs E4 accepted before** (no opaque value, no date; not a value of a `duration` type, which E4 now refuses): the renaming is the identity and the new code paths are
  not entered, so E4's output is unchanged, byte for byte (gate G4).
- **The default engines** are not changed: E4 stays opt-in (`--engine bdd`), so PO18 holds for them trivially.
- **E4's `states`** counts skeletons, as today. On a search that runs to the end (`proved`, `unreachable_goal`), every
  skeleton E4 stores is the projection (integers forgotten, the event position dropped) of some state E2 stores, so
  E4's count is at most E2's (gate G3), except where a message copied on a requires port gets an id that E2's state
  does not have (open item O7). Opaque values multiply skeletons by their equality patterns (as they multiply
  E2's states), and a value of a `duration` type by at most its type's size (as in E2); dates cost bits, not units: a
  range of ten years of minutes (about 5.3 million units) is 23 bits a place.
- **The clock of dates**: one skeleton for every start, where E2 has one state per segment (3.4).
- **The limits** are E4's: 4,000,000 BDD nodes, 64 integer places, `--max-states` skeletons; dates and `pos` count as
  places. A calendar table is built in time linear in the operand's interval (the exhaustive check), which a program
  with a wide interval and many calendar calls pays once per call site; `add_months(d, n)` with an integer place n
  builds one table per value of n's interval, so its build checks every pair and costs the product of the two
  interval sizes (a date interval of ten years of days, about 3,650 units, and n in [−120, 120] are about 880,000
  calls of `add_months`); beyond the place limit the result is E4's `inconclusive`. These calls are counted before any
  is made and charged to the state budget (3.3, "The table budget"): beyond it, `inconclusive` with
  `limit.e4_calendar_calls`; an operand interval outside the calendar's domain gives `limit.e4_calendar_domain`.

## 7. The generated code and the runtime

E4 is a way of checking; it does not change the semantics. A `proved` from E4 is a `proved` of E2 (Theorems 1 and 2),
so the link from the model to the running code is the same as for E2: PO17 (translation validation of the generated
handlers against the interpreter) and the durable runtime's PO1. The runtime and the generated code are not touched.
A counterexample from E4 is an ordinary trace with concrete values, which `viz run` replays and which the conformance
format accepts. The verdict's ledger (item 10) names the engine (`"engine": "bdd"`), and the cache key (PO16)
includes it.

## 8. The assumption ledger

E4 adds no assumption about the world. What its verdicts rest on, beyond E2's own ledger:

| Id | Assumption | Side | How it is reported or checked |
|---|---|---|---|
| E-1 | The BDD package (`check/bdd.ts`) computes the Boolean functions it claims (apply, quantification, the canonical form) | proven by its construction where its header argues it, and tested (G1, G2) | a disagreement with E2 is a test failure |
| E-2 | `lang/dates.ts` is the reference for the calendar | the shared implementation, as for every engine and the runtime | — |
| E-3 | The JavaScript engine (PO17's A1) | assumed, named, unchanged | — |

## 9. Gates and mutations

- **G1. Differential, opaque values.** A new generator of random programs with opaque types (fields, variables, `==`
  and `!=`, value-bound properties, faults, messages with two or more fields of one opaque type), 3,000 seeds: E4 ≡ E2
  on each, in the sense of section 2, and every counterexample replayed.
- **G2. Differential, dates.** A new generator with dates (arithmetic with integers, duration literals and values
  of `duration` types, which it assigns from literals, variables and message fields and adds to dates; comparisons,
  every calendar function, windows, one or two clocks (with boundaries that coincide, a day and an hour clock), fixed
  offsets and, once item 4 lands, named zones), 3,000 seeds: E4 ≡ E2. Ranges kept small enough for E2 to finish.
- **G3. The count bound.** On every program of G1, G2 and the corpus that E4 accepts and both engines prove, E4's
  `states` is at most E2's. (On a violation the bound is not claimed: E4 finishes the failing level, E2 may stop
  inside it.) Nor where copies on a requires port give messages ids that split skeletons (open item O7); the counts of
  O7's programs are held by `test/e4-opaque.ts`. The run fails if the bound was compared on too few proofs.
- **The edges of the exact integers** (Lemma 5's two integer checks). `run-e4.ts --edge`: the programs of
  `generate-ints.ts` with their ranges at 2^53 - 1 or at -(2^53 - 1), and externals that take sums, differences and
  negations; 1,000 seeds, compared as in G1. `test/e4.ts` has each place of a check at both ends and the mutations.
- **G4. Regression.** Every program E4 accepted before item 5 (the E4 seeds of `run-e4.ts` and `test/e4.ts`) gives
  the same output, byte for byte.
- **G5. Wide ranges.** A date type of ten years of minutes with arithmetic and a calendar function, and an opaque
  program with an integer of range 10^9: E4 decides them within the default budget, where E2 is `inconclusive`.
- **G6. Calendar tables.** For each function and 1,000 random intervals and granularities (intervals that reach the
  ends of the years 0001 to 9999 included, where `add_months` raises its error), and for `add_months` with an integer
  place, 1,000 random pairs of an operand interval and an interval of n (n's intervals that cross 0 and that take the
  operand beyond 9999-12 or before 0001-01 for some n only), and short intervals at both ends of the calendar's
  domain D, the table's exhaustive check passes over every (x, n), and a table with one piece moved by one unit, an
  error piece taken as a value piece, or one n's table selected for another n, fails it. An interval one unit beyond
  D builds no table and stops with `limit.e4_calendar_domain`, and a table whose count of calls exceeds what is left
  of the budget stops with `limit.e4_calendar_calls`, both before any call of F.
- **Mutations**, each of which must fail a gate: the canonical renaming skipped (G3 by the count bound, and G1 on a
  program whose verdict depends on two equal values arriving apart); the fresh value taken among the present ones
  (G1); one fresh value per message instead of one per field (G1, on a handler that fails only when two fields of a
  message differ); `!=` on opaque values decided as `==` (G1); a monitor's bound value dropped from the traversal
  (G1), or its second bound value only (a directed program); a new value of a counterexample named among those of
  another type (a directed program); the code or the detail of a failure wrong (G1); a calendar piece off by one at a
  month's end (G6, G2); an error piece encoded as a value piece, or dropped
  (G2, on `add_months` near 9999-12; G6); `weekday` with the wrong origin (G2); the `none` flag of a date ignored by
  `== none` (G2); `d1 == d2` with both dates `none` decided as false, or with one `none` raising an error (G2); the
  range check of a stored date skipped (G2); the start restricted to the first segment (G2, on a program violated
  only when it starts late); a boundary step allowed after the last event (G2); a duration literal, or a value of a
  `duration` type, added in ms instead of in units (G2); the environment's choices of a `duration` field restricted
  to one value of its type (G2, on a handler that fails only for another value); the domain test or the budget
  skipped (G6); the witness's `begin` or a boundary step left in the trace given to `viz run` (G2, on any violation
  of a program with a clock); two boundary events
  at one instant taken in one step, or another action allowed between them (G2, with two clocks whose boundaries
  coincide and a property that sees the state between them); a clock's boundaries at one instant (an empty unit of a
  named zone) taken as two events (G2, on an hourly Europe/Paris clock across 2027-03-28).

## 10. Milestones

| | Milestone | Content |
|---|---|---|
| M0 | This document reviewed, section 12 decided (2026-12-19) | — |
| M1 | Opaque values (built 2026-12-21) | canonical skeletons, the opaque domain of the environment, the replay with fresh names; G1, G3, G4. In `check/e4.ts` (`Places`, `choices`, `nameValues`); G1 and G3 in `test/differential/run-e4.ts --opaque` (3,000 seeds, in `npm test`), G3 and the mutations on opaque values also in `test/e4-opaque.ts` with the corpus, G4 in `run-e4.ts`, `test/e4.ts` and `test/e4-opaque.ts` against `test/differential/e4-golden.json`, recorded with E4 as it was |
| O6 | The calendar's domain in 0.1 (built) | `runtime.calendar_out_of_range` for an operand of a calendar function outside D, in every engine, before M2 (section 12) |
| M2 | Date values | `none` in the skeleton, the range check, the linear operations (duration literals and values of `duration` types in units); the calendar tables, their check, the calendar's domain and the table budget (`limit.e4_calendar_domain`, `limit.e4_calendar_calls`); G2 (without the clock), G6 |
| M3 | The clock of dates | the event list and `pos`, `begin`, the boundary step, `now(D)` as a table, windows, the witness's `start` and `advance`; G2 complete, G5 |
| M4 | Documentation | docs/spec.md "Engine E4" (the subset), the refusal messages |

M1 and M2 are independent. M3 needs M2; with item 4, the boundary list is item 4's.

## 11. Open items

- **O1. The keyed forms** (keys, `new`, `per`, maps and sets) stay outside E4, as the design says. Proposed: the same
  skeleton renaming for keys and `new` (Lemmas 1 to 4 hold for them: keys are opaque), and for collections a
  canonical order of entries that does not read the integers in the BDD (entries sorted by their skeleton part, with
  ties split as E2 splits them), which needs a proof that a tie never hides two orders with different integer sets.
- **O2. Integers used like opaque values** are kept as BDD integers, not renamed (E2 renames them). This is exact
  (Theorem 1 does not need it) and costs nothing in skeletons; renaming them inside the BDD (a symmetry on bits) is a
  possible later reduction, with its own proof.
- **O3. `time` and timers at a date in E4.** A program with zones and wide integers would need a product of zones and
  BDDs (a zone per skeleton and integer set, or integers in the zone's constraints). Proposed: wait for 0.3's
  symbolic backend, whose scope (IC3, k-induction over an encoding proven exact) covers clocks and integers in one
  encoding; until then such programs are checked by E2.
- **O4. Ordered values, timelines, brokers, `pure` externals.** Ordered values are renamed by rank in E2; a rank
  renaming of the skeleton is the analogue of 3.1 and is proposed with O1. `pure` externals need the memo, keyed by
  arguments, inside the skeleton, which holds for opaque arguments and needs a relation for integer ones.
- **O5. Values of `duration` types** (`type Grace = duration { 3d, 7d }` in a variable or a field, then `d + g`).
  **Decided: (a)** (section 12), and written into sections 1, 3.3, 3.5 and 6, Lemma 7, G2 and the mutations.
  Solutions: (a) the value in the skeleton, explicit like an enum, so that `d ± g` adds the constant v/G of the
  skeleton's value; (b) an integer place of the BDD holding v/G, with a range check against the type's set; (c)
  refused. Impact: (a) reuses the explicit places of 3.1 and multiplies skeletons by the size of the set, which is
  small; (b) keeps one skeleton but needs a set-membership encoding and its proof; (c) keeps E2 for them.
  **Recommended: (a)**, with a G2 generator that assigns and adds them.
- **O6. The calendar beyond JavaScript's `Date` range.** In 0.1, `add_months`, `month_start` and `weekday` return NaN
  for an operand whose local instant is beyond `Date`'s range; the interpreter's next integer operation then fails
  with the JavaScript engine's own message, and a comparison with the NaN is false (3.3, "The calendar's domain").
  Solutions: (a) the shared calendar (`lang/dates.ts`, through `calendar` in `check/impl.ts`, which the interpreter
  and the generated code both call) raises a 0.1 runtime error with a code for every operand outside D, and E4 encodes
  D's complement as an error piece like `runtime.months_out_of_range`; (b) keep E4's stop at D's ends (this document)
  and leave 0.1 as it is. Impact: (a) makes the case a defined runtime error in E2, `viz run`, the runtime and E4
  alike, and changes the verdicts of E2 on the programs that reach it (a review of the regression gate, AGENTS.md's
  rule on verdicts), with a conformance case for the generated code; (b) changes nothing in 0.1 but leaves E2's
  outcome there an engine message or a comparison decided on a NaN. **Recommended: (a)**, in its own change before M2,
  with the new code in the registry.
- **O7. The ids of copied messages.** The step function gives a message of a requires port an id when the network copies
  it (`dup` in `run/step.ts`), and E4's skeleton holds it; the state of the 0.x search has no such id. Two orders of
  copying, or two copies of one message, then give several skeletons where E2 has one state, so the bound of section 6
  (gate G3) does not hold there, with or without opaque values, in E4 as it was before this item too: a provider that
  sends `Ev` in a loop with `queue 2` and `dup 1` is proved with 15 skeletons and 12 states of E2 (30 and 26 with an
  opaque field), and with `queue 1` and `dup 2` with 19 and 16. The verdicts are not affected: E4 explores more
  skeletons, each a state of the step function. Solutions: (a) leave the ids out of the skeleton, with a proof that two
  states equal but for their ids stay so. Steps of the subset do read ids: `dup` gives a message one only if it has none,
  and `freshId` takes the least one not in the state. So the proof must show that these reads change ids only, never
  which actions are enabled, a value or a monitor, and that the steps that tell copies apart by id (`reorder`, a loss on
  a requires port) are outside the subset; (b) number them by
  first appearance, as the opaque values, which joins only a part of the skeletons; (c) keep them and the exception to
  G3. Impact: (a) gives the bound back and changes `states` and `transitions` of programs E4 accepted before item 5
  (G4's record, a review by a human). **Recommended: (a)**, in its own change.

## 12. Decisions for the owner

**Decided by the owner (2026-12-19), under the condition that each obeys the principles of the design, each as
recommended:** Q1 (a), Q2 (a), Q3 (a), with (b) only if a measured program needs it and then with its own proof,
Q4 (a), Q5 (a).

**Confirmed by the owner (2026-12-20):** Q3 stays (a), with the build cost of `add_months` with an integer place
stated as the product of the two interval sizes (section 6).

- **Q1. Where opaque values are encoded.** (a) In the skeleton, canonically renamed (3.1); (b) as slot indices in the
  BDD (⌈log2 k⌉ bits a place) with the symmetry handled in the BDD (a canonical representative per orbit, computed
  on sets); (c) as slot indices in the BDD without symmetry reduction (exact by Lemma 4, but up to k! times more
  valuations). Impact: (a) reuses E2's proven renaming, keeps every equality test explicit, and multiplies skeletons
  by equality patterns; (b) can be smaller when many opaque places are independent of the control, but canonical
  forms over sets of valuations are a new and hard proof; (c) is simple and can be much larger. **Recommended: (a).**
- **Q2. The clock of dates in E4.** (a) Included through the segment index (3.4, Lemma 9); (b) dates as values only,
  refusing `now(D)` and windows. Impact: (a) covers nearly every program with dates (they read `now(D)`) and gives one
  skeleton for all starts; (b) is smaller but leaves E4 of little use for dates. **Recommended: (a).**
- **Q3. Encoding of the calendar functions.** (a) Piecewise-affine multiplexers with an exhaustive check per table
  (3.3); (b) relational encodings with fresh existential bits (`weekday` as a division with remainder); (c) refusing
  calendar functions in E4. Impact: (a) is exact by an executable check of the shared implementation and costs time
  linear in the interval once per call site (for `add_months(d, n)` with an integer place n, the product of the
  two intervals' sizes); (b) is smaller for huge intervals but each encoding needs its own proof; (c) is safe and
  restrictive. **Recommended: (a)**, with (b) only if a measured program needs it.
- **Q4. `none` of a date.** (a) In the skeleton (3.2); (b) as a sentinel value N in the BDD. Impact: (a) keeps every
  `== none` explicit and the BDD range exact; (b) halves nothing measurable and mixes a runtime error into the
  arithmetic. **Recommended: (a).**
- **Q5. The size of the differential gates.** (a) 3,000 seeds each for G1 and G2 in the differential workflow, 300 in
  `npm test`; (b) 300 only. **Recommended: (a)**, as for the other differential generators.

**Decided under the owner's standing approval (2026-12-20):** O5 as recommended, (a): a value of a `duration` type is
explicit in the skeleton, like an enum, with a G2 generator that assigns and adds them. The table budget and the codes
`limit.e4_calendar_domain` and `limit.e4_calendar_calls` (3.3) as written; both are bounds of the search, not verdicts.
O6 is left to the owner: its recommendation changes verdicts of E2.

**Decided by the owner (2026-12-20):** O6 as recommended, (a): the shared calendar raises a 0.1 runtime error with a
code for every operand outside D, in E2, `viz run`, the runtime and the generated code alike, and E4 encodes D's
complement as an error piece; in its own change before M2, with the new code in the registry, a conformance case for
the generated code, and the changed verdicts of E2 reviewed by a human in the regression gate.

**Built (O6):** the code is `runtime.calendar_out_of_range`, raised by `calendar` (`check/impl.ts`) after the none test
and before `add_months` looks at its months, with the call's line, for all four functions (`day_start` too, whose value
outside D was still an integer) and for an operand beyond 2^53 units. D is `inCalendar` (`lang/dates.ts`). Gates:
`test/dates.ts` (both ends of D on seven date types, 13 mutations of the check, and `viz check` with `viz run`), the
lemma checks `date.domain` (`test/po17-lemmas.ts`) and the conformance case `calendar-domain`. No example, conformance
or exactness case that existed before changes its verdict: none reaches a date outside D.
