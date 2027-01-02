# Item 5: engine E4 for opaque values and dates (PO7, PO8): the proof

The proof document of item 5 of the 0.2 design (docs/design/0.2-design.md, "Engine E4 for opaque values and dates",
obligations PO7 and PO8). It extends engine E4, the BDD engine of 0.1 (`viz check --engine bdd`), to opaque values
and to dates, and proves that its verdicts are those of the default search. **Status: reviewed and decided
(section 12); milestones M1, opaque values, M2, date values, and M3, the clock of dates, are built (section 10).**
"Today" below is E4 before M1.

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

The place's range is the one of its own type, not of the program: a stored or sent date passed the range check of its
type, a date of a peer's message was chosen in it, and an initial value was checked by the typechecker. So a handler
that reads a place knows the interval [0, N − 1] of its value (and [lo, hi] for an integer place), although every place
has the bits of the widest range of the program. The intervals of 3.3 start from these.

**Named zones** (item 4). A date value of a type with a named zone is the same integer: its unit index in the labels
`a + i·G`. What a value can do reads the labels only, never the zone's table: the range check (`checkValue`: "a date is
checked by its label alone"), the arithmetic, the comparisons, and the calendar functions and the text of a date, whose
code takes only G and the first unit (`Pick<DateSpec, "g" | "a">` in `lang/dates.ts`). A unit that the zone's clock
never shows (an *empty* unit) is a value like the others: E2 lets a peer send every index of the range, and the
arithmetic gives it. Units of unequal length are instants of the clock, not values. So Lemmas 6 to 8 hold for a named
zone as they are, with no table of E4 for it, and only the clock (3.4) needs item 4's boundaries.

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
- The calendar functions (`add_months(d, n)` with n a constant or any integer expression, `month_start`, `day_start`,
  `weekday`) are **piecewise-affine tables**. For a function F and the interval [lo, hi] the operand can take (E4's
  `SymInt` carries it, from the ranges of the places' types through the arithmetic), the encoder computes, with the
  functions of `lang/dates.ts` themselves (through `calendar` in `check/impl.ts`, which raises their runtime errors),
  the maximal pieces [a_p, b_p] of [lo, hi] of two kinds: **value pieces**, on which F returns F(x) = x + c_p or F(x) =
  c_p, and **error pieces**, on which F raises a runtime error of 0.1 with code e_p (`add_months(@9999-12-01, 1)` raises
  `runtime.months_out_of_range`, the dates beyond the years 0001 to 9999); for `add_months` with an n that is not a
  constant, the pieces are taken for each value v of n's interval, one row per v. The encoding is a multiplexer on the
  bits: n's row and, in it, the operand's piece are selected by comparisons of n and of the operand with the bounds, and
  give three things as functions of the bits: the code raised, if any, whether x is added, and c_p. First each code is
  one choice, tried both ways as a range check is: on the path that takes it the handler ends in the runtime error, the
  violation E2 reports for the same operand; on the other the result is a bit-vector, the sum of c_p and of x where the
  piece adds it, with no choice (so `add_months(@9999-12-01, n)` returns on the path n = 0 and raises
  `runtime.months_out_of_range` on the path n = 1, the same operand on both). The pieces are not paths of the handler: a
  table of a thousand months gives one path that returns, not a thousand with the same skeleton. The table is **checked
  exhaustively** when it is built: for every x in [lo, hi] (and every n), F(x) is computed once; if it returns, x lies
  in a value piece that gives that value; if it raises, x lies in an error piece with that code; and the pieces of a row
  are a partition of [lo, hi]. Only a table that fails this check (a disagreement between the table and F, never F's own
  runtime error) stops the build, with an internal error. The number of pieces is about the number of months (for
  `add_months` and `month_start`; twice it where the days are clamped to a month's end), of days (`day_start`) or of
  weeks (`weekday`, with units of a day; with shorter ones, of days) in the interval.

  **The calendar's domain.** An operand is an intermediate date, which no range check bounds (`d + k` with k up to the
  bounds of an integer type), and F is defined on the domain D of the shared calendar only: the indices x whose local
  instant lies in [−8.64·10^15 ms + 31 days, 8.64·10^15 ms) (`inCalendar` in `lang/dates.ts`; O6). For any other operand
  `calendar` raises `runtime.calendar_out_of_range`, after the test for `none` and before it looks at n. D is an
  interval of indices, [D_lo, D_hi] (`calendarRange` in `lang/dates.ts`), since the local instant grows with the index.
  So D's complement needs no table: when the operand's interval is not inside D, E4 first makes the choice D_lo ≤ x ≤
  D_hi on the operand's bits, whatever their width; the path outside ends in `runtime.calendar_out_of_range`, and the
  path inside builds the table on [lo, hi] ∩ D. An operand beyond 2^53 units is an exact integer of the circuits and
  lies outside D, as the interpreter's exact integer does. (Before O6 was built this was a stop, `inconclusive` with a
  code `limit.e4_calendar_domain`; no operand is left for it, so the code does not exist.)

  **The table budget.** The calls of F are counted before any is made: a table costs the size of [lo, hi] ∩ D, times
  the size of n's interval for `add_months` (one for a constant). A table is built once per function, date type (its G
  and first unit) and pair of intervals and kept, and the calls of all the tables of a search are charged to one budget,
  the state budget (`--max-states`, 10,000,000 by default), as the state budget bounds the stretches of a start
  (`limit.date_stretches`) and the units of a message's dates (`limit.date_units`) before they are listed. A table that
  would take the total beyond the budget is not built: E4 stops with `inconclusive` and the code
  `limit.e4_calendar_calls`, whatever the order in which the BDD's node limit would meet the guards. (`add_months(d, n)`
  with n in [0, 10^9] needs 10^9 + 1 calls for a single date, hours of work; the budget stops it before the first call.)
  Rows of consecutive n that are equal are kept once. Only 119,988 numbers of months take one operand to a date in the
  years 0001 to 9999, so the rows kept are at most those, the months of the interval and one for each side, whatever n's
  interval is, and the budget bounds the memory of a table too.
  **The work of a dropped listing.** At a skeleton with a cut run, E4 takes runs that no state lists (section 5, "The
  cut of a run"). A table that only such a run reads must not be charged, since it would decide the result; but when it
  was built, its calls were made. So they are counted apart. Let C be the calls charged, those of the tables that listed
  runs read, and I those of the tables that dropped listings built. Every table is charged when a run reads it, and
  refused where C would pass the budget B. The first listing of an action, the only one that can be dropped, may also
  build a table only where I and the calls of the tables it built itself, with this one, stay within B: otherwise it is
  *given up*, which says nothing of the program, and the action is listed again, false before true, where only listed
  runs are taken. When that listing meets no cut, every run of the action is listed and its tables are built and
  charged, so the first listing is taken again, to its end, and gives the runs in the order they always have. Reaching
  the bound I ≤ B has no answer of its own.
  *The bound.* When a listing is dropped, the calls it charged are taken off C and those of the tables it built are
  added to I, which was the test at each of them: I ≤ B always. A table built and not in I was built by a listing that
  was not dropped, or by one that cannot be, and is charged. So a search makes at most C + I ≤ 2B calls, and a check,
  which has at most two searches (3.4), at most 4B, however many actions are cut. (Before this rule C alone was kept,
  and set back at each drop: a message with 200 values of a duration made 4,000,000 calls with a budget of 25,000.) A
  program where no run is cut drops no listing before it ends, so I = 0 there, and no first listing is given up: the
  calls it built are among those charged, within B. ∎
  *What the bound can change.* Compare the check with the one that has no such bound.
  (1) A proof, and an unreachable goal, are the same in both. A listing is given up only where I > 0, so after another
  was dropped. That one was cut, or met a limit, or was given up in its turn. If the listing that followed it met no cut
  after a limit, the search ended there; so the first listing dropped, of a search that goes on, was followed by one
  that met a cut, and that cut is of a state the search reached. Past a cut no search claims a proof or an unreachable
  goal (section 5), with the bound or without, and the other search of the check, if no limit stops it, reaches the same
  state (Lemma 10).
  (2) Any other violation is real in both: it is met by a listed run, from the values that the run stands for, neither
  of which depends on the bound, and `viz run` replays it.
  (3) If neither meets a limit of the BDD nodes or of JavaScript, the result and the code are the same. Where the second
  listing meets a cut, it is the one that decides without the bound too. Where it meets none, the first is taken again,
  as without the bound; or a table passes B, and so it does in the first listing without the bound, since the tables of
  the action are the same in any order (a cut hidden in the stopped run apart: there both end with this limit too). Only
  the table that the reason names can be another.
  (4) Where another limit is in reach (the BDD nodes, the stack of JavaScript), it can be met in one and not in the
  other: a listing given up does not make the nodes of its other runs, and the second listing makes some that the first
  does not. So which limit is met first can differ, and the code with it (`limit.e4_resources` for
  `limit.e4_calendar_calls`), and so can whether one is met: one check finds the violation, or tells the cut, where the
  other ends with `limit.e4_resources`. By (1) and (2) the two never give two verdicts that disagree. ∎
- A window `D[a..b]` on a message field is a comparison with `now(D) + a` and `now(D) + b`, tried both ways, the
  outside branch being the rejection of 0.1 (`Delivery.reason` `"window"`).

### 3.4 The clock of dates, without `time`

In a program without `time` (no `time` block, no timer, no time variable, no timed property, no contract timeout),
the clocks of dates move only by their boundary steps. When two clocks reach a boundary at the same instant, E2 takes
them in **separate steps**, in the clocks' declaration order (`tick` in `run/step.ts`: a unit ends "after the units of
the clocks before it that end at the same instant"), and the state between them is a state of the search, at the
same instant, where only the next of those boundary steps is enabled (every other step needs `now < end` of the
clock still due). `Clocks` (`lang/dates.ts`) keeps such an instant once in its segments, so E4 does not index
segments: it indexes **boundary events**.

**The event list.** Let 0 be the first instant where the ranges of all the clocks overlap and `span` the first instant
after it at which one of them ends. The event list holds the pairs (instant, clock) of the boundary steps that E2 can
take, sorted by instant and, at one instant, by the clocks' declaration order, E events in all, each with the unit its
clock enters:

- **Only the boundaries strictly inside (0, span).** At `span` a range ends, and there E2 takes no boundary step of any
  clock: the clock whose range ends is in its last unit that is not empty, which no `tick` leaves, and `tick` of another
  clock needs `now < end` of every clock before it and of every clock in its last unit. So a boundary that another clock
  has at `span` is not an event (rule O4 (a) of item4-proof.md, the same in `viz run`), nor is one after it.
- **One event per tick.** With a named zone, a clock's boundaries at one instant (the empty units between them, Lemma 3
  of item 4) make one event, whose unit is the next one that is not empty (`Clocks.next`; item4-proof.md 5.2 (1)). Empty
  units at the start of a range are passed before the run starts, and those at its end are never entered. Events of
  different clocks at one instant stay separate.
- **Units of unequal length** change the instants of the events, which only the counterexample reads.

E4 keeps one integer place `pos` in the BDD, the number of events taken (0 ≤ pos ≤ E). Before the run starts the place
is absent from the skeleton, so the skeleton says whether it has. A position is a **segment start** when it is 0 or E,
or its last taken event lies at an earlier instant than its next one: the positions where E2's start can stand and time
can pass (an event is never at `span`, so E is one).

- **The start** (`begin`) sets `pos` to any segment start: one skeleton and the set of all segment starts, where E2 has
  one state per segment.
- **A boundary step** is `pos := pos + 1`, under `pos < E`. The guards of E2's `tick` need no other test: they say which
  clock is next and that none is after the last event, and the list has both.
- **Every other action** is taken under the condition that `pos` is a segment start (no boundary due at the current
  instant).
- **`now(D_c)`** for clock c is the unit of clock c at position `pos` (the unit its last event among the first `pos`
  enters, or its unit at the run's first instant if it has none), a table of 3.3's kind over `pos`: maximal pieces on
  which it is `pos` plus a constant or a constant. Its interval is that of the units the clock shows inside the span,
  not the type's range.
- **A window** `D[a..b]` is the test of 3.3, against `now(D)` at the position of the delivery, at the same point of the
  step as in E2 (after the protocol allows the message, before the monitors see it).

**The list is checked** before it is used, as a calendar table is: the events are made by the steps E2 takes
(`Clocks.next`), and at every segment start the unit of each clock is compared with the one that `Clocks.at` gives for
the instant, the function that `viz run` and the runtime read; the pieces of each `now(D_c)` are compared with the list
at every position. A difference is an internal error, never a verdict.

**Two searches.** A clock's units pass one per level, so a state that holds an old date (a stored `now(D)`, or the last
message a client sent, whose date was in its window) is new again at each later position: the levels of a program with a
year of minutes are half a million, though its skeletons are a few. So E4 first searches with a boundary step that takes
any number of events at once (`pos` becomes any later position, up to E). It reaches exactly the states of the search by
levels (Lemma 10), in a few rounds. If it ends with no failure and no limit, E4 has its result: `proved` or
`unreachable_goal` or, when a run was cut, `inconclusive` with that cut. In every other case, and when it met cuts that
are told in two ways (the result names the first of them, and which that is depends on the levels), it says nothing: E4
searches by levels as above, and the result, its reason included, is that search's. The tables that the first search
made are kept for it (each is built once in a check), and charged again to its own budget, so that its result is the one
it has alone. (`states` is the same number in both; `transitions` counts the symbolic steps of the search that gave the
result.)

**The cost of the list** is one entry per event, so it is bounded before it is made, by E2's own test: when the
stretches a run can start in may be more than the state budget (`Clocks.maxSegments`, which counts each clock's
boundaries, so it bounds E too), E4 ends with E2's `inconclusive`, `limit.date_stretches`. The sets of positions and the
pieces are made on the bits of the place from the top, a block of 2^k positions inside one piece at a time, so that a
list of millions of events with few pieces makes few nodes.

A program with `time` or a timer at a date stays outside E4 (open item O3).

### 3.5 The subset

E4 accepts a program iff it uses only: the forms of 0.x that E4 accepts today (integers, enums, bools, `+` and `-`,
plain ports, faults, externals that are not `pure`, properties that bind no integer field); opaque types in variables,
fields and the arguments of externals that are not `pure`, and properties that bind opaque fields; date types in
variables and fields, values of `duration` types in variables and fields (explicit in the skeleton, 3.3), the
operations of 3.3 (the right operand of `d ± ·` an integer, a duration literal or a value of a `duration` type), and
`now(D)` and windows under the conditions of 3.4. `e4Refusal` keeps refusing everything else, with the reason. In
particular:

- a property that binds a date field, like one that binds an integer field (open item O8): the monitors of the step
  function compare what they bind with `===`, and two placeholders are not two values;
- request clauses, reads and senders (item 9): their rules, their deadlines and the values a read is evaluated for are
  not in the proof; no date changes that;
- `start T at d` and every other timer, and all of `time` (O3): a timer needs `time { timer lag … }`.

### 3.6 What was built since this document was reviewed, and what it changes here

| Change of 0.1 or 0.2 | Effect on the encoding and the theorems |
|---|---|
| `runtime.calendar_out_of_range` (O6) | D's complement is an error piece selected by two comparisons, not a stop: 3.3, Lemma 8, G6; the code `limit.e4_calendar_domain` is dropped |
| Named zones (item 4) | none for values (3.2). For the clock, 3.4 takes item 4's boundaries, one event per tick; units of unequal length and empty units are there only |
| The end of the first range (item 4, O4 (a)) | 3.4: the event list ends before that instant. "Every boundary of the run's range", as this document said, would let E4 end the units of another clock at the instant where a range ends, a state that E2 does not have |
| The start of a counterexample (item 4, M4) | Theorem 2: the default search writes the last whole ms of the start's segment, not its first instant; E4 writes the same |
| Late responses of the runtime (item 4, M5) | none: the runtime's monitor, not the checker's |
| `start T at d` and its date arithmetic | none: a timer (O3). Its deadline is an instant of the clock, not a value |
| Requests, reads and senders (item 9) | none: refused (3.5) |
| The order of evaluation (PO17): both operands before a `none` in either, every argument of a calendar function before its `none`, the domain before n | `SymComponent` keeps it, so that the first error of a path is the interpreter's (Lemma 7, Lemma 8) |
| The empty unit of a first or last unit of a range (item 4) | none for values: `N` counts it, and E2 lists it |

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

### 4.3 The values that `new` makes

`new` is outside E4's subset; it is in the forms of 0.1, whose search (`check/keyed.ts`) renames opaque values as
above. The runtime gives a random name, which the run never had. The step function gives the smallest name that it may,
and the question is which names those are. It is asked while a handler runs, and then the state is not all that holds
values: the message that is delivered has left its queue, and a conversation whose timeout fires is gone, while the
handler has the fields, the sender and the key.

*The rule.* Write H(s) for the opaque values of a state s: in its variables, queues, conversations, the clients' last
messages, the records, the monitors, the memo and the used keys, and the key of the instance (of a `per` component).
In a step from s, each `new` gives a value that is not in H(s) and that no `new` before it in the step gave. So it is
the state *before* the step that counts.

*The premise NV: new values are new.* In a step of the runtime from s, each `new` gives a value that is not in H(s)
and that no `new` before it in the step gave. Here s is the state of the *model* before the step, in the run that the
proof gives for the runtime's (durable-l0.md, section 3). The step function keeps this by its rule. Of the runtime it is a
premise, and it asks more than that the values of `new` never repeat: no value of `new` may be one that *a peer sent*
and the state holds. Take `mine = new  if mine == v { send cli!Bad } else { send cli!Ok }` in the handler of a
message A(v), and a source that counts: `#id-1`, `#id-2` and so on never repeat. When a peer sends A(`#id-1`) first,
the handler would send `Bad`, which is proved never to happen.

*What the proofs need, what the runtime refuses, and what the host answers for* are three things.

- *The proofs need NV,* and no more: nothing about a value that left s (Lemma 12). A value that the instance never had
  is enough for it: none that `new` gave it, none that a peer sent it, and not its key.
- *The runtime refuses* a value of the host's own source that it holds of the instance, or that the step made, and one
  that is not opaque (`null` would be stored as `none`). It holds
  s in three places: the state of the instance; the conversations that only a broker is in, which are stored apart
  (f9-redelivery-proof.md, 9.3); and the jobs whose `Ack` the broker does not know, each with its key, on a port with
  `dead_letter`: the broker may still report that it gave such a job up, and in that run the `Ack` was lost and the
  broker has the job until then. The record of one is kept until another message of its key comes, or its dead letter is
  reported, or 256 later jobs of the port ended without an `Ack` that the broker took; no report comes after that (HR1
  there, 9.4). The runtime can refuse a little more than NV asks: it keeps records of `dedup` that the model has
  forgotten, and messages that the peer took and has not settled. And there is one message of s that it does not have
  and no step asks for: a job that the contract rejected and that the broker then gave up is the client's last message
  in the model (durable-l0.md, "`last` after a rejected send"). Only a `resend` reads that message, and it needs `dup`:
  its copy is the first case below. So Lemma 11 holds with that message left out of H(s).
- *The host answers for the rest.* Two cases of the rest are in s (B19 in f9-redelivery-proof.md, 9.12). One is a copy
  that is still to come of a job that is over, on a port with `redeliver` and `dup`: the model's network has it, and the
  runtime keeps of such a job its id and a hash, so it cannot see that a new value is one of its fields. If it is, the
  copy brings the handler a value that it takes for its own new one, and a proved property can fail. The other is a job
  whose `Ack` the broker does not know and whose record has no fields, for as long as that record is kept. The fields are
  on record only where `fresh` is the host's own and the port has `dead_letter`, as each commit writes them; so a record
  that an older version wrote, or that was made with the default source or by a program without `dead_letter` on the
  port, has none, and of such a job the key alone is looked for. All else is not in s, and is the host's duty to its
  peers: no value twice, in another instance or after it left this one, and none that a peer sent before.

So each source keeps NV in its own way:

| Source | NV |
|---|---|
| the default, `#` and a random UUID | assumed, with a probability. Its 122 random bits are drawn by `node:crypto`, whatever the run had and a peer sent before. Of the N values that an instance ever had, made or sent, the chance that one of `new` met an earlier one is below N²/2^123 |
| `fresh`, a function of the host | by construction for what the runtime holds: it looks for the value there and among those that the step made, and refuses the step that gets one of them (`runtime.new_not_fresh`), or a value that is not opaque (`runtime.not_opaque`). Assumed for the copy of a job that is over, and for the fields of a job that are not on record: the host keeps its duty (docs/spec.md, "Generating code and running it"). No other part of that duty is a premise of a proof about one instance (Lemma 12); cutoff-proof.md asks it for all of them (H2) |
| `fresh: "model"` and `fresh: { avoid }` | the rule above, on the state of the instance alone (a message on its way to the component is one that its peer sends later: durable-l0.md, section 3). What a broker holds beside it is for `avoid` to give. They give a name again once it left the state, and two instances get the same names, so they are for tests |

NV is a row of the ledger of assumptions (durable-proof.md, 1.3).

**Lemma 11 (`new` in one step).** Let NV hold, and let π be one-to-one on H(s). Let the runtime's step of a from s,
with results r of the externals, end in s′ with the events e, and let u_1, u_2, … be the values that its `new`s made.
Then the step of π(a) from π(s) with r, by the rule, ends in π′(s′) with the events π′(e), where π′ is π on H(s) and
takes u_k to the k-th value that the rule gives. And π′ is one-to-one on H(s) and the u_k: two values of the step, of
its events and of the state after it are equal in the one exactly when they are in the other. The converse holds too:
each step by the rule is such a step of the runtime.

*Proof.* (1) *Every opaque value that the step holds is in H(s), or one of its `new`s made it.* A handler runs in
three actions: a delivery, a timer and a timeout. None brings an opaque value: a delivery names a message in a queue
of s, a timer an entry of s, a timeout a conversation of s. The handler starts with the fields and the sender of that
message, the key of the conversation or of the entry, the key of the instance, and the variables and collections of s.
From there it only moves values (the variable of a `for` is an element of a collection; what it removes, drops or
sends is one of these), and an external gives a boolean. The events of the step carry values of the handler, and the
monitors, the records and the memo hold those and the ones of s.

(2) *π′ is one-to-one.* It is on H(s). A u_k is not in H(s) and is none of the u_j before it, by NV. The value of the
rule is not in H(π(s)) = π(H(s)), and is none of those made before it in the step.

(3) The handler reads an opaque value only with `==` and `!=`, and so do the monitors (Lemma 1). By induction on what
it does, both runs hold at each point the same values up to π′, which is one-to-one there by (1) and (2). So they take
the same branches, make the same calls, and come to the same `new`s. A `for each` that is not watching may start to
watch a value that `new` makes, in both. For the converse take the inverse of π′: the runtime has names without end
that the run never had. ∎

*A whole run.* A value may leave the state everywhere. Then its name is free, and a later `new` may take it. But a
peer may remember the value and send it again. So one more system stands between the runtime and the model. Let O(P)
be the step function in which each `new` gives *any* value that is not in H(s) and that no `new` before it in the step
gave, and in which a peer may put any value at all in an opaque field or a key.

**Lemma 12 (`new` over a whole run).** (a) Each run of the runtime in which NV holds is a run of O(P), with the same
values. (b) For each run s_0, s_1, … of O(P) there is a run of the model, and for each run of the model there is one
of O(P), of the same length, with maps π_i that are one-to-one on H(s_i), such that the i-th state of the model's run
is π_i(s_i) and the events of each step are the same up to the map π′ of that step. So the two break the same
properties at the same steps.

*Proof.* (a) What NV says of each value of `new` is all that O(P) asks of it, and what a peer sends is free in O(P).

(b) By induction on the steps. At the start there is no opaque value, or the key of the instance alone. A step with a
handler is Lemma 11, whose proof uses of the values of `new` only what O(P) says of them; π_(i+1) is π′ on H(s_(i+1)).
In a step where a peer sends the values x_1, …, x_f (the key first), each x_j is in H(s_i), or is an earlier x of the
message, or is neither. In the first two cases the model's peer sends its name. In the third it sends the name that
the model offers as one that the state does not have (4.1): that is not in π_i(H(s_i)) and not an earlier one, and
π_(i+1) takes x_j to it. This case does not ask where x_j was before: it may be a value that no run had, or *one that
the component had long ago and that left the state*. Let u be such a value, and let its old name be by now the name of
another value w, which a later `new` made. If w is in the state, then u gets another name than w has, and they are two
values in the model as in the run. If w is gone too, no step can compare the two (Lemma 11, (1)). The other actions of
the peers, the network and the clock bring no value. For the converse, let each value that the model's run brings or
makes at a step be one that the run of O(P) never had, which O(P) allows. ∎

So "equal" is kept over the whole run, and not in each step alone. The values to compare over time are those of the
run of O(P), which are the runtime's. A name of the model stands for one of them as long as the state holds it; after
that the same name can be another value, in the text of a counterexample too. The program and the properties never see
this, as all that they compare at a step is in the state before it or was made by it. What the program can still ask
about a value that its variables have lost is in H(s): the used keys, the records of `dedup`, and the memo of `pure`
externals. Where the search forgets one of these, the argument that it may is that of the place that forgets it
(item9-proof.md, Lemma K and 6.12; f9-redelivery-proof.md, Lemmas M1 and M2).

*Less is wrong, in both directions.* Leave out of the rule one value v of H(s) that a handler can hold. The rule takes
the smallest name, so there is a state in which it takes that of v. In the program `mine = new  if mine == v { A }
else { B }` the model then does A, which the runtime never does, and has no run that does B: with "never A" it reports
a violation that is none, and with "never B" it proves a property that the runtime breaks. Until this rule the step
function read the state *during* the step, and v was: a field or the sender of a message, on a port that the component
requires, and on one that it provides once the client has sent another message after it; and the key of a conversation
that its timeout closed.

*More is not wrong.* The rule also avoids what only the state held and the step took out (a value that a monitor
watched, a message in a conversation that closes). By Lemma 11 that changes names alone. So within one step, its
events and the states before and after it, a name means one value. It is also the rule of the runtime when it is asked
for the model's names (`fresh: { avoid }`).

*Checked.* `test/new-values.ts`: for each kind of value that a handler can hold, a program for each direction, in
every form of the search, in `viz run`, and played on the runtime with random names; and a value that comes back when
its name is another's. `test/differential/run-new.ts`: random programs, with the verdict against a reference whose
`new` never repeats, and the traces against the runtime in the same way, once with new values from the peers and once
with the ones that they remember. Both find the rule from before.
The reference shares with the checker the step function, all but the rule of `new`, and the renaming by first
appearance. What tests these is the runtime, which renames nothing and is given the values that the peers remember,
and the programs of `test/new-values.ts`, whose results are written by hand.

*Which name does not matter.* Two other rules that keep NV, one with the names from `#41` on and one with the second
smallest free name, were put in the place of this one: by each of the three, 160 programs (those of
`test/new-values.ts` and two more with a broker, in both directions, and 120 random ones) have the same verdict,
counts and length of the counterexample, also with two workers, and the runtime agrees with the model on all 226 pairs
of `test/durable-l0.ts --max-states 2000`, with 17 programs of `test/new-values.ts` added. (That test gives the
runtime the names of the model. So it says that the runtime does not ask which name it is, and not that the rule is
right: it agrees by the rule from before too, by which 16 of the 160 programs have another verdict.)

## 5. The proof of PO8

**Lemma 6 (date values).** The map from a concrete date value to E4's representation (`none` in the skeleton, or a
placeholder whose BDD value is the unit index) is a bijection onto the skeleton-and-valuation pairs with the index in
[0, N − 1], and E4 adds no other value: the range check of 3.3 makes every out-of-range store or send the runtime
error of 0.1 on the path where it fails.

*Proof.* A date enters a state in four ways: an initial value, which the typechecker keeps in the range; a field of a
peer's message, for which E2 lists every index of [0, N − 1] (`choices` in `check/keyed.ts`; never `none`, and empty
units of a named zone included) and E4 takes the whole interval as one set; a store, and a send, after the range check.
The check is `checkValue`'s: `none` is stored and not sent (`runtime.none_sent`), a computed index outside [0, N − 1],
beyond 2^53 or not, is `runtime.date_out_of_range`, any other is kept. E4 reads `none` on the skeleton and makes the
other test one choice under its condition. Every other step moves a date without reading it (queues, the clients' last
messages, faults); a program whose monitors would read one is refused (3.5). So at every place the index lies in its own
type's interval, as 3.2 uses it. ∎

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

*Order of the errors.* The interpreter evaluates both operands, left first, then raises `runtime.date_none` if either
is `none` (never for `==` and `!=`), then converts and computes. `SymComponent` does the same in the same order, and the
choices of a path are made in that order, so on every valuation of a path that ends in an error the interpreter ends in
the same one: its code, its line, and (through the replay, which is the interpreter's run) its text. ∎

**Lemma 8 (calendar functions).** Let F be a calendar function, [lo, hi] an interval that holds the operand on the path
and, for `add_months`, [n_lo, n_hi] one that holds n. The encoding of 3.3 is exact: of the valuations of the path,
exactly those whose operand x lies outside D take the error `runtime.calendar_out_of_range`; of the others, exactly
those where F raises at (x, n) take the error with F's code; and on the rest the result's bits are those of F(x, n).

*Proof.* The interpreter evaluates every argument, raises `runtime.date_none` for a `none` operand, which E4 decides on
the skeleton at the same point, and calls `calendar`, which tests D before n. `inCalendar` is a + x·G ∈ [T_0, T_1) for
two constants, G > 0, so D is the interval of the indices between ⌈(T_0 − a)/G⌉ and ⌈(T_1 − a)/G⌉ − 1; `calendarRange`
computes these two, and E4 checks before it uses them that `inCalendar` holds of both and not of the index before the
first nor of the one after the last, which, for an interval, makes them its ends. The comparison circuits are exact on
operands of any width, so the first choice splits the path as the interpreter does (an exact integer beyond 2^53 is
outside D for both: |D_lo|, |D_hi| < 2^53). When the interval is inside D the choice is not made, and no valuation would
take its other side.

On the inside path x ∈ [lo, hi] ∩ D and n ∈ [n_lo, n_hi]. The selection by the comparisons n ≤ v and x ≤ b_p, in halves
over the rows and over the pieces of a row, reaches for each such (x, n) the row of n and the first piece with x ≤ b_p,
which is the piece that holds x, since the pieces of a row are a partition of the interval in increasing order. The
exhaustive check has established, before the table is used, that this piece gives the outcome of F at (x, n): the code
it raises, or its value as x + c_p or c_p. So the choice on a code is taken by exactly the valuations where F raises it,
and on the other side the vector (x or 0) + c_p is F(x, n), on a width that holds both terms, cut to the width that
holds the least and the greatest value of the value pieces. A table that fails the check stops the check of the program
with an internal error, and a table beyond the budget with `inconclusive`, neither a verdict. On D, F returns an integer
or raises its 0.1 error at every point (O6), so the check meets no third outcome; it would stop at one. n is given to F
as the interpreter has it, a number within ±(2^53 − 1) and an exact integer beyond, where `add_months` raises
`runtime.months_out_of_range` for every operand, as it does for each n that leaves the years 0001 to 9999.
F itself is the function of `lang/dates.ts`, the one implementation shared with the interpreter, `viz run`, the runtime
and the generated code. ∎

**Lemma 9 (the clock as an event position).** In a program without `time`, consider a stored state of the 0.1
search whose date clocks have taken the first p boundary events. Let b_p be the instant of the p-th event, or 0 for
p = 0, and b' the instant of the next one, or `span` for p = E. Let Z_p be: at a segment start p, the values the
clocks of dates take at the instants from b_p up to and including b' (time can stand at b' until that boundary step is
taken, and at `span`, where nothing more happens); at a position p inside a group of events at one instant b, the single
instant b. Then the stored zone z lies between the first instant and Z_p ({b_p} ⊆ z ⊆ Z_p; inside a group, z = {b}), and
the zone after time passes, elapse(z) (`elapse` in `check/timed.ts`: the zone let grow under the invariants of the
state), is Z_p. The stored zones of one discrete state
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
before it), with the same result. At `span`, which only p = E reaches, no step is enabled at all: the clock whose range
ends has `end = now`, which stops every step but its own `tick`, and it is in its last unit, which has none (a clock's
end is at `span` only in that unit, since an event is strictly before `span`). E4's position E enables the other steps
at the instants before `span`, as E2 does, and no boundary step.

The segment starts are the segments of `begin`: `Clocks.bounds` lists 0, `span` and every instant strictly between them
at which some clock reaches a label, and a clock reaches a label there exactly when a unit of it that is not empty ends
there (Lemma 3 of item 4), that is, when it has an event there; so the segments begin at 0 and at the distinct instants
of the events, one segment start each, and `begin` gives each clock the unit of that instant (`Clocks.at`), the one that
its events up to it have entered. So elapse(z) is a function of p, and E4's condition "`pos` is a segment start" on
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

**Lemma 10 (any number of boundary steps at once).** Let S be the search of 3.4 and S* the same search with the boundary
step replaced by `pos := q` for every q with `pos` < q ≤ E. If S* runs to its end with no failure and no limit, then S,
when no limit stops it, reaches the same pairs of a skeleton and a valuation with no failure, meets the same cuts (the
same action at the same state, by the same call), and reaches the same goals. So the result of S is that of S*, and when
S* met no cut, or cuts that are all told by one text, it is the same to the letter, the cut it names and the count of
its skeletons included.

*Proof.* A boundary step of S is one of S* (q = `pos` + 1). A step of S* from `pos` to q is q − `pos` boundary steps of
S, which are enabled whatever the rest of the state is, change nothing but `pos` and give no failure. Every other step
is a run of an action from one state. S and S* list the runs of an action from a set of states at once, and what they
list for one state does not depend on the others of its set: the ways in which the listing of a run can end are the
following.

- *A choice* on the integers (`need_test`) splits the set of the run in two, and both parts are listed; *a result* of an
  external (`need_external`) is listed with both values for every state of the run. An action that is not enabled ends
  with nothing, for the whole skeleton. A run whose set is empty is dropped, and stands for no state.
- *A successor or a failure* holds for exactly the states of its set (Lemma 5).
- *A cut* drops runs of the action, for the states that are cut and no other (below). Which runs it drops at a state s
  depends on s alone: they are those after the first cut run of the action at s, in the order of its results, whatever
  set s is listed in.
- *A limit* (the skeletons over the budget, the BDD nodes, the places of a state, the calls of the calendar tables, the
  depth of the stack) ends the search, whole, wherever a listed run meets it. S* met none.

So for every state s and action a, S and S* list the same runs R(s, a), and cut a at s in both or in neither. By
induction on the steps, S reaches no state that S* does not reach (its first state is the same, its boundary steps are
steps of S*, its other steps are in R(s, a) from the same state s), and S* reaches none that S does not, by the first
paragraph. A failure, a cut and a goal are read on a state or on one of those runs, or on the listing of R(s, a), so S
meets those that S* met: no failure, and the same cuts and goals. A search with no failure that ends is `inconclusive`
with `limit.external_calls` when it met a cut, and otherwise `proved` or `unreachable_goal` by the goals. The text of a
cut is made of the action and the call, and no value: when all the cuts have one text, the first one of S has it, in
whatever order S meets them. ∎

Each condition is needed. A failure of S* is met at a round that is not a level, and a limit can stop S* before a
violation that S finds at a small level. Two cuts of different texts, one unit later and two units later, are met by S*
in one round, and it can take the later one first (`test/e4-clock.ts` has such a program): only then does a cut leave
the result to S. Without a failure or a limit, a cut hides nothing that S would find, because it is of one state
(below); when E4 cut whole skeletons, what a cut hid depended on the set, and this lemma did not hold.

Levels are not kept, so S* gives no violation, only the results that no level enters. That includes a cut: a day of
minutes with a cut ends in a few rounds, where the search by levels takes more than a thousand.

**The cut of a run (D6).** The default search lists the runs of an action at a state in the order of the results of its
externals, false before true, up to the first run that needs a 13th result, and none after it (docs/design/po9-proof.md,
section 2). E4 lists the runs of an action from a set, so it takes the states of a cut run off the runs listed after it,
and off no other: at a skeleton where one action has a cut run, it lists the runs in the same order, false before true
for each result, and keeps the set K of the states cut so far; a run with the set G stands for G less K. For one state s
of the set, the runs whose set holds s come in the order in which the default search lists them at s: at each result the
whole subtree of false comes before that of true, and a choice on the integers only separates s from other states. So s
is in G less K exactly when the run comes before the first cut run at s, which is when the default search lists it. A
run is taken from its set less K, the states cut before it, and not at all when none is left. Whether a skeleton has a
cut run is found by a first listing, in the order true before false, which can take runs that stand for no state. When
one is cut, that listing is dropped with the tables it charged, and a limit it met is none of the search, since it may
be of a run that the second listing does not take: the budget of the calendar's calls is that of the runs that are
listed (the calls that the dropped listing made have a bound of their own, 3.3), and only its BDD nodes stay counted
(open item O11). A limit of a run that is listed is met again by the second listing, which takes that run too. The
second listing goes on past a run stopped by the calendar's budget, without its successors, only to see whether another
run is cut. If one is, the result is the limit it met first, which is that of a listed run: every cut before it was
seen. If none is, it is the limit of the first listing, as for a program with no cut. (A cut that comes later in the
very run that was stopped is not seen; the limit told can then be that of a run after it: another table's, or that of
the BDD nodes, with the code `limit.e4_resources` in place of `limit.e4_calendar_calls`. The result is `inconclusive`
either way: open item O11.) A skeleton is thus never cut as a whole: the states with other integers, or at other
positions of the clock, go on. Where no run is cut the order changes nothing, and E4 keeps the one it had (gate G4).
Both engines then end `inconclusive`, with `limit.external_calls`, on the same programs: those with a cut and
no failure in what is listed.

**Theorem 2 (PO8).** For every program P in the subset, E4(P) ≡ E2(P).

*Without a clock of dates (M2).* E2 is then the search of `check/keyed.ts` (a date makes a program one of the forms of
0.1), over the same step function: it lists the indices of a date field as it lists an integer's values and a duration's
as an enum's, renames opaque values, and has no zone, since the program has no `time` and no clock. Lemmas 6 to 8 make
each date operation and each of its errors an exact relation, which is the hypothesis of Lemma 5, and Theorem 1's
induction applies. The counterexample is Theorem 1's, with each date of a peer's message written as a trace writes it
(`@2027-03-28`, `datesOf` in `lang/dates.ts`, as E2 writes it), which `viz run` reads back to the same index. A named
zone changes none of this (3.2); the result names it (`tz`), as E2's does.

*With it (M3).* Lemmas 6 to 9 make every date operation and the clock exact relations on the BDD, which is the
hypothesis of Lemma 5 for the new operations; Theorem 1's induction then applies unchanged. The windows are comparisons
(Lemma 7).

The witness of a program with a clock of dates holds the checker's actions `begin` and boundary steps (`tick`), which
`viz run` refuses (`run/run.ts`: "action 'begin' is the checker's: a trace gives the start of the run as 'start',
and the units of a date end as time passes"). Before the replay, E4 converts them as E2 does (`check/keyed.ts`, the
counterexample's `start` and `advance`), with the instants of the event list in place of E2's solved zones:

- A failure of the state before the start (a component that owes a response in its first state) has no `begin`: the
  trace is a start at the first instant and no action, as E2 writes it. No other failure comes before the start: that
  state has no message and no event, so no property, no obligation and no goal is decided there, and an error while the
  initial values are made has no trace in either engine.
- `begin` at the segment start p becomes the run's `start`. Any instant of the segment gives the same discrete states
  (Lemma 9); E2 writes one ms before the segment's end, and E4 writes the same: b' − 1 ms, with b' the instant of the
  next event, or `span`. (E2 solves for the earliest instants, and the first unknown it fixes is the time left in the
  segment, as small as the steps allow. The step after `begin` is not a boundary step: a counterexample is a shortest
  trace, and the position a boundary step leads to from the start is also one of `begin`, a level earlier, or lies
  inside a group whose last step leads to one. So it needs `now` before the segment's end, and the least time left is
  one tick, 1 ms, which every segment has, its ends being whole ms.)
- A boundary step whose event lies at an instant b' later than the current one becomes `advance` by b' minus the current
  instant, and the further events at b' add nothing, since `viz run`'s `advance` takes every boundary at b' at its
  instant, in the clocks' declaration order, as the event list does (and none at `span`, which no event has).
- Every other action is kept, at the current instant, as E2's earliest instants are.

So for one segment and one list of actions E4 writes E2's counterexample, `start` included. That start is a whole number
of ms, so open item O7 of item 4 (a start whose decimals do not fit its number) does not touch it. The level, and so the
length ≡ compares, counts the search's actions, `begin` and each boundary step included, as E2's level does. The replay
of the converted trace is checked as today (the kind and property of the failure); a mismatch is an internal error,
never a verdict. ∎

## 6. Effect on the search and the counts

- **Programs E4 accepted before** (no opaque value, no date; not a value of a `duration` type, which E4 now refuses):
  the renaming is the identity and the new code paths are not entered, so E4's output is unchanged, byte for byte (gate
  G4), but for a program with a cut run. There the output is the default search's where it was not (section 5, "The cut
  of a run"; section 12): a violation where E4 said `inconclusive`, at the values of an integer that are not cut, or,
  with no integer in the program, on the false side of a result whose true side is cut; or `inconclusive` where E4 found
  a violation that only a run after the cut meets.
- **The default engines** are not changed: E4 stays opt-in (`--engine bdd`), so PO18 holds for them trivially.
- **E4's `states`** counts skeletons, as today. On a search that runs to the end (`proved`, `unreachable_goal`), every
  skeleton E4 stores is the projection (integers forgotten, the event position dropped) of some state E2 stores, so
  E4's count is at most E2's (gate G3), except where a message copied on a requires port gets an id that E2's state
  does not have (open item O7). Opaque values multiply skeletons by their equality patterns (as they multiply
  E2's states), and a value of a `duration` type by at most its type's size (as in E2); dates cost bits, not units: a
  range of ten years of minutes (about 5.3 million units) is 23 bits a place.
- **The clock of dates**: one skeleton for every start, where E2 has one state per segment (3.4). The skeleton of the
  state before the start stands for E2's one state there, so the count bound holds.
- **The limits** are E4's: 4,000,000 BDD nodes, 64 integer places, `--max-states` skeletons; dates and `pos` count as
  places. A calendar table is built in time linear in the operand's interval (the exhaustive check), which a program
  with a wide interval and many calendar calls pays once per function, type and interval; `add_months(d, n)` with an n
  that is not a constant builds one row per value of n's interval, so its build checks every pair and costs the product
  of the two interval sizes (a date interval of ten years of days, about 3,650 units, and n in [−120, 120] are about
  880,000 calls of `add_months`); beyond the place limit the result is E4's `inconclusive`. These calls are counted
  before any is made and charged to the state budget (3.3, "The table budget"): beyond it, `inconclusive` with
  `limit.e4_calendar_calls`. The part of an interval outside the calendar's domain costs no call.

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
| E-1 | The BDD package (`check/bdd.ts`) computes the Boolean functions it claims (apply, quantification, the canonical form) | proven by its construction where its header argues it (the table of the results of its operations compares the whole key and forgets none before `clearMemo`, so an operation computes each sub-problem once and ends; when the table is full, at 2^24 results, the check is `inconclusive`), and tested (G1, G2, `test/bdd.ts`) | a disagreement with E2, with truth tables or with the implementation before (`test/bdd-reference.ts`: numbers, steps and both limits) is a test failure |
| E-2 | `lang/dates.ts` is the reference for the calendar | the shared implementation, as for every engine and the runtime | — |
| E-3 | The JavaScript engine (PO17's A1) | assumed, named, unchanged | — |

NV, the premise of 4.3 about `new`, is not among them, since E4 takes no `new`. Its row is in durable-proof.md, 1.3.

## 9. Gates and mutations

- **G1. Differential, opaque values.** A new generator of random programs with opaque types (fields, variables, `==`
  and `!=`, value-bound properties, faults, messages with two or more fields of one opaque type), 3,000 seeds: E4 ≡ E2
  on each, in the sense of section 2, and every counterexample replayed.
- **G2. Differential, dates.** A new generator with dates (arithmetic with integers, duration literals and values of
  `duration` types, which it assigns from literals, variables and message fields and adds to dates; comparisons, every
  calendar function, windows, one or two clocks (with boundaries that coincide, a day and an hour clock), fixed offsets
  and, once item 4 lands, named zones), 3,000 seeds: E4 ≡ E2. Ranges kept small enough for E2 to finish. Its part
  without the clock is `run-e4.ts --dates` (M2, `generate-dates.ts`); its part with it is `run-e4.ts --clock` (M3,
  `generate-clock.ts`), and there the reference explorer takes the clocks from its own walk of every instant
  (`refEvents`), not from `Clocks`. The event list alone is compared with that walk on 700 sets of clocks, in fixed
  offsets and around the transitions of random zones (`test/e4-clock.ts`). The programs also have a second windowed
  field, a window on a requires port, `now(D)` as the argument of an external, negative integers, copies, and branches
  that answer nothing (a deadlock or an obligation). Where the counterexamples of the two engines pass the same units,
  their starts and the times between must be equal. The reference explorer (`reference.ts`, every value listed) checks
  each program without an opaque value too: what it finds at the first failing level is among E4's failures. A run of
  1,000 programs or more counts the cells they reach (each operation in a proof and in a failure that depends on it: the
  condition of `never cli!Err` reads it or, for a store, a send, an argument and what is read of the clock, a proof
  fails, or a failure is gone and all else proved, in a program with another operation. That program must load, or the
  run fails. For the clock it holds a date in place of `now(D)`, or its condition reads `now(D)` a unit early or late; a
  window is left out for a proof, and for a failure one unit shorter, since a window left out only adds runs; on a
  requires port, where a date out of its window is a deadlock, it is the reverse: the failure goes with the window, and
  a proof fails with a shorter one. The result of an external is free, so its argument is in a verdict only by its size:
  the greatest one is 2^53 - 1 or one more. A stored date is read back, and replaced by the first and by the last unit
  too, each a cell; a date that is sent is in no verdict but by its range, since no property binds one (O8), so its cell
  is the error of the range, and not that of a `none` sent; each runtime error of a date, a named zone in a proof and in
  a violation) and fails if one is empty.
- **G3. The count bound.** On every program of G1, G2 and the corpus that E4 accepts and both engines prove, E4's
  `states` is at most E2's. (On a violation the bound is not claimed: E4 finishes the failing level, E2 may stop
  inside it.) Nor where copies on a requires port give messages ids that split skeletons (open item O7); the counts of
  O7's programs are held by `test/e4-opaque.ts`. The run fails if the bound was compared on too few proofs.
- **The edges of the exact integers** (Lemma 5's two integer checks). `run-e4.ts --edge`: the programs of
  `generate-ints.ts` with their ranges at 2^53 - 1 or at -(2^53 - 1), and externals that take sums, differences and
  negations; 1,000 seeds, compared as in G1. `test/e4.ts` has each place of a check at both ends and the mutations.
- **G4. Regression.** Every program E4 accepted before item 5 (the E4 seeds of `run-e4.ts` and `test/e4.ts`, none of
  which has a run of more than 12 results) gives the same output, byte for byte. The programs with such runs are those
  of `generate-cuts.ts`, compared with E2.
- **G5. Wide ranges.** A date type of ten years of minutes with arithmetic and a calendar function, and an opaque
  program with an integer of range 10^9: E4 decides them within the default budget, where E2 is `inconclusive`. With the
  clock (the default engine is run with 20,000 states, and must be `inconclusive`): ten years of minutes with a window,
  a stored `now(D)` and the start of a month, proved; the same range in
  Paris, violated in its last minute; a year of hours and days (`test/e4-clock.ts`).
- **G6. Calendar tables** (`test/e4-dates.ts`). For each function and 1,000 random intervals and granularities
  (intervals that reach the ends of the years 0001 to 9999 included, where `add_months` raises its error), and for
  `add_months` with an integer place, 1,000 random pairs of an operand interval and an interval of n (n's intervals that
  cross 0 and that take the operand beyond 9999-12 or before 0001-01 for some n only), and short intervals at both ends
  of the calendar's domain D, the table's exhaustive check passes over every (x, n), and a table with one piece moved by
  one unit, an error piece taken as a value piece, or one n's row selected for another n, fails it. The multiplexer on
  the bits is compared with F at every (x, n) of small tables. An operand one unit beyond D on either side raises
  `runtime.calendar_out_of_range`, with E2's text and line, and costs no call; and a table whose count of calls exceeds
  what is left of the budget stops with `limit.e4_calendar_calls` before any call of F. The units outside D are not
  charged. Numbers of months whose dates are all beyond the years keep one row, not one each.
- **Mutations**, each of which must fail a gate (on the programs written beside it, which find it; the engine itself is
  run on all of them): the canonical renaming skipped (G3 by the count bound, and G1 on a program whose verdict depends
  on two equal values arriving apart); the fresh value taken among the present ones (G1); one fresh value per message
  instead of one per field (G1, on a handler that fails only when two fields of a message differ); `!=` on opaque values
  decided as `==` (G1); a monitor's bound value dropped from the traversal (G1), or its second bound value only (a
  directed program); a new value of a counterexample named among those of another type (a directed program); the code or
  the detail of a failure wrong (G1); a calendar piece off by one at a month's end (G6, G2); an error piece encoded as a
  value piece, or dropped (G2, on `add_months` near 9999-12; G6); `weekday` with the wrong origin (G2); the `none` flag
  of a date ignored by `== none` (G2); `d1 == d2` with both dates `none` decided as false, or with one `none` raising an
  error (G2); the range check of a stored date skipped (G2); the start restricted to the first segment (G2, on a program
  violated only when it starts late); a boundary step after the last event (as an event at the end of the first range,
  G2; the guard `pos < E` alone changes nothing, since no step is enabled beyond E); the first search of 3.4 without its
  boundary steps, or trusted for a violation (G2), where it meets two different cuts (a directed program), or not
  trusted at a cut (a day of minutes, by the BDD nodes), or trusted for a limit of its own (programs whose first search
  alone passes the budget of skeletons, or the nodes; an overflow of the stack, put in); a cut taken for the whole set
  of a skeleton, or for no state, or the results listed true first, an unreachable goal claimed past a cut, or another
  port or external named in it (random programs with runs of more than 12 results, `generate-cuts.ts`, here and in
  `test/d6.ts`); a run after a cut taken, its limit the result, or its calendar table charged, or not charged when a
  listed run reads it later; the calls of dropped listings without their bound, in every program, in those with a clock
  or in their search by levels alone, or not kept, or bounded without the tables that the listing built itself, counted
  at each point of a table; the last limit met by the listed runs told at a cut in place of the first; a listing given
  up told as a limit, or its runs left in the other order; the reason taken from a run after a cut (directed programs);
  the cut named by the first listing, or as one of the service's first port, and another count of skeletons at a cut
  (random programs, against every cut that E2 lists at its first level with one, and against E4's
  search by levels alone); an error of JavaScript's for a full stack, map, array or memory not taken for a limit, in the
  first search or in a handler, or any other `RangeError` taken for one (put in); the argument of an external taken as
  0, and no proof with a window on a requires port (G2, directed programs); a deadlock of the state before the start
  written as one after it, a boundary's time one ms longer, the results of the externals left out of the trace, only the
  first window of a message or only those of the provides ports looked at, a position read from 0 where the integers are
  negative (G2, directed programs); each search with tables of its own, or a table of the first not charged to the
  second; the list made before its budget; a duration literal, or a value of a `duration` type, added in ms instead of
  in units (G2); the environment's choices of a `duration` field restricted to one value of its type (G2, on a handler
  that fails only for another value); the choice on the calendar's domain skipped, or its ends moved by one, or the
  budget skipped (G6); the witness's `begin` or a boundary step left in the trace given to `viz run` (G2, on any
  violation of a program with a clock); two boundary events at one instant taken in one step, or another action allowed
  between them (G2, with two clocks whose boundaries coincide and a property that sees the state between them); a
  clock's boundaries at one instant (an empty unit of a named zone) taken as two events (G2, on an hourly Europe/Paris
  clock across 2027-03-28).

## 10. Milestones

| | Milestone | Content |
|---|---|---|
| M0 | This document reviewed, section 12 decided (2026-12-19) | — |
| M1 | Opaque values (built 2026-12-21) | canonical skeletons, the opaque domain of the environment, the replay with fresh names; G1, G3, G4. In `check/e4.ts` (`Places`, `choices`, `nameValues`); G1 and G3 in `test/differential/run-e4.ts --opaque` (3,000 seeds, in `npm test`), G3 and the mutations on opaque values also in `test/e4-opaque.ts` with the corpus, G4 in `run-e4.ts`, `test/e4.ts` and `test/e4-opaque.ts` against `test/differential/e4-golden.json`, recorded with E4 as it was |
| O6 | The calendar's domain in 0.1 (built) | `runtime.calendar_out_of_range` for an operand of a calendar function outside D, in every engine, before M2 (section 12) |
| M2 | Date values (built 2026-12-23) | `none` in the skeleton, the range check, the linear operations (duration literals and values of `duration` types in units); the calendar tables, their check, the calendar's domain as an error piece and the table budget (`limit.e4_calendar_calls`); named zones, for values; G2 (without the clock), G6. In `check/e4.ts` and `check/calendar-table.ts`; G2 in `test/differential/run-e4.ts --dates` (`generate-dates.ts`), G6, the directed programs and the mutations in `test/e4-dates.ts`. The clock of dates is refused, with its reason |
| M3 | The clock of dates (built 2026-12-23) | the event list and `pos`, `begin`, the boundary step, `now(D)` as a table, windows, the witness's `start` and `advance`, the first search of Lemma 10; G2 complete, G5. In `check/clock-list.ts` and `check/e4.ts`; G2 in `test/differential/run-e4.ts --clock` (`generate-clock.ts`), the list, the directed programs, G5 and the mutations in `test/e4-clock.ts` |
| M4 | Documentation | docs/spec.md "Engine E4" (the subset), the refusal messages |

M1 and M2 are independent. M3 needs M2; with item 4, the boundary list is item 4's. No clock of a named zone is refused:
Lemma 9 holds for item 4's boundaries as they are.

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
- **O8. Properties that bind an integer or a date.** `cli?Set(d) precedes each cli!Ok(d)` with d a date is refused, as
  with d an integer: the monitor would compare placeholders, not values. Solutions: (a) the bound values become places
  of the state (the traversal of Lemma 3 already visits them) and the monitor's comparison a choice of the BDD, tried
  both ways under its condition, through the step function's channel for symbolic tests, with the proof that a set of
  open entries whose equality depends on the valuation is split into skeletons that each decide it; (b) refused, as now.
  Impact: (a) covers these programs and can multiply skeletons by the equality patterns of the entries; (b) leaves them
  to E2. **Recommended: (a)**, in its own change, for integers and dates together.
- **O9. A table on the values of the path.** The interval of a table comes from the types, not from the guards:
  `if n <= 12 { x = add_months(d, n) }` with n in [0, 10^9] stops at the table budget, although only 13 rows can be
  used. Solutions: (a) the least and the greatest value of the operand in the path's set, read from the BDD (exact, and
  linear in its size), as the interval: Lemma 8 asks only that the interval hold the operand on the path; (b) no call
  for the numbers of months that take every operand of the interval beyond the years 0001 to 9999: they are those
  outside [12 − M_hi, 119,999 − M_lo], with M_lo and M_hi the months, counted from the year 0, of the interval's first
  and last operands. That is not "beyond 9,999 years": an operand is an intermediate date anywhere in D, which reaches
  the year 275,760, and from there 3,200,000 months back lead to a valid date. Impact: (a) builds more tables, one per
  interval met, each charged to the budget; (b) charges at most 119,988 rows more than the months of the interval, and
  needs a proof that the months decide the error. **Recommended: (a)**, when a program needs
  it: no verdict depends on it, only which programs end `inconclusive`.
- **O10. Long ranges with the clock: a late failure, and two clocks of very different units.** Two programs end
  `inconclusive` at the node limit where a proof with one clock takes seconds. The first fails only long after it starts
  (`now(Min) - a == 500000`): the search by levels goes through one level per unit, and its counterexample would have as
  many steps. The second relates a clock of minutes to one of days over ten years: the minute at position p is p less
  the days passed, a sum that changes at each day, and a set that ties it to a stored date has a part per day. Solutions
  for the first: (a) search the levels in halves with the relation "2^k boundary steps", as a BDD of its own per k, and
  write the time that passes as one step; the level of a failure is then found by its number, and needs a proof that the
  first is found; (b) as now. For the second: (a) one place per clock instead of the position, tied by the relation of
  the units that overlap; (b) as now. Impact: no verdict depends on either, only which programs end `inconclusive`.
  **Recommended:** (a) for both, when a program needs it, in its own change.


- **O11. The BDD nodes of runs that no state lists.** At a skeleton with a cut run, the first listing (section 5, "The
  cut of a run") can take runs that come after the cut at every state, and the nodes their sets make stay in the node
  table, so a check near the 4,000,000 nodes can end with `limit.e4_resources` for a run that the default search does
  not list. The time of the tables that only such a run reads is spent too, within the bound of 3.3. And a cut that
  comes later in a run that the calendar's budget stopped is not seen, so the limit told, its code included, can be
  that of a run after it. None of these gives a wrong verdict: what they change is an `inconclusive`, or one in place of
  a violation. Solutions: (a) list once, false before true, which takes no such run, and put the runs back in the order
  true before false where none is cut; (b) a mark of the node table, and its return to the mark when the listing is
  dropped, with the memo tables cleared of what came after. Impact: (a) is one listing in place
  of two; where no run is cut and two limits are in reach it can name the other one, which changes the reason of an
  `inconclusive` for programs with no cut (a review by a human); (b) changes no other output and costs a scan of the
  memo tables at each cut. **Recommended: (a)**, in its own change.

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

**Decided while building M2 (2026-12-23), each for the owner's veto:**

- **No code `limit.e4_calendar_domain`.** The domain's complement is an error piece (O6 as decided), so no operand is
  left that would give it, and a code that nothing gives would be a promise of the registry that no test can hold.
- **The pieces of a table are selected on the bits, not by paths** (3.3). One path per piece would be as exact and would
  run the handler once per month of the interval, for the same skeleton each time.
- **Dates of named zones are taken** in a program that reads no clock (3.2): their values need nothing of the zone.
- **The refusal of a program with other forms of 0.1 keeps its text**, dates in its list included, so that gate G4 holds
  for refusals too, byte for byte; a program refused only for a date a property binds says that. One text went: a
  program with a named zone was refused with "it names a time zone (…), and E4 has no dates yet", which is false since
  M2; with other forms of 0.1 it now has the text of those (`test/e4-opaque.ts` counts them in the corpus).

**Decided while building M3 (2026-12-23), each for the owner's veto:**

- **The event list ends before the end of the first range that ends.** The document listed every boundary of the run's
  range; item 4's rule O4 (a) takes none at that instant, and the default search neither.
- **The start of a counterexample is the default search's**, 1 ms before the end of the start's segment, where the
  document wrote the segment's first instant: AGENTS.md counts the counterexample as part of the verdict.
- **The stretches of a start are bounded as in the default search**, by `limit.date_stretches` with the same text, and
  not charged to the budget of the calendar tables: the list is no table of a function, and one budget for both would
  stop a range of ten years of minutes that calls one calendar function.
- **A cut is of one action at one state, in E4 as in the default search. Decided by the owner (2026-12-23), for the
  programs with a run that is cut** (section 5, "The cut of a run"). E4 cut the whole skeleton, and listed the results
  true first, so it could end `inconclusive` where the default search gives a violation, and the reverse. This is older
  than the clock (a program with an integer field shows it), and no recorded output of E4 changes with it. A run that
  comes after the cut at every state decides neither the result nor the calls charged to the calendar's budget; its BDD
  nodes are still counted, and can end a check with `limit.e4_resources` (open item O11).
- **A first search that passes the time at once** (3.4, Lemma 10). Without it a window over ten years of minutes ends
  `inconclusive`, and gate G5 does not hold for a program with a clock. It decides at a cut too, but where it met cuts
  of two texts: there the search by levels says which one is named, as in a program without a clock.
