# PO9: the cap of 12 external calls only cuts the search (the proof)

The proof gate of item 6 of the 0.2 design (docs/design/0.2-design.md, "The cap of 12 external calls (D6)"). It
states what the checker does when a handler run needs more than 12 external calls, and shows that this changes no
verdict except the ones the cap itself produced. **Status: draft for review.** The code lands only after this proof
is reviewed, and the changed verdicts go to a human (section 6).

## 1. What 0.1 does

In the semantics (docs/spec.md, "Events", rule 3), each call to an external predicate returns `true` or `false`, and
every combination of results is a separate successor. A handler run is finite (a handler has no unbounded loop), so
a run with k calls has at most 2^k successors for one order of its loops; a `for` or an aggregate whose body does not commute
multiplies that by the orders the checker lists (up to n! for n entries), even with no external call. The checker lists them by trying every sequence of results. It stops
at 12: a run that needs a 13th result is a violation of kind `runtime_error` ("more than 12 external calls"), with
a counterexample that ends there. The cap is in two places that the three engines share:

- `src/check/explore.ts` (engine E2, a single component): the stack of result sequences, `choices.length >= 12`.
- `src/run/step.ts` (the step function, `MAX_EXTERNAL_CALLS = 12`): used by the keyed checker, engine E4, `viz run`
  and the runtime, through `need_external`.

The defect: the counterexample is not a behavior of the program. The program can make a 13th call; only the search
does not follow it. A resource limit is presented as a violation, which principle 2 of the 0.2 design forbids.
Nothing tests the cap today.

## 2. The change

The cap becomes a bound of the search, not a rule of the semantics:

1. **The checkers (E2, keyed, E4).** A handler run that needs a 13th result, counted as 0.1 counts it in each
   engine, is *cut*. E2 counts every call (`explore.ts`); it has no memo, since a program with a `pure` external
   goes to the keyed checker. The keyed checker counts only the results it asks for, so a call that the memo of a
   `pure` external answers does not count (`step.ts`); E4 refuses a program with a `pure` external. The count is the one each
   engine has today; a run that 0.1 did not cap is not cut. The search records the cut (the handler, the state,
   the 12 results so far) and does not follow that run. (E4 lists the runs of an action from a set of states: it cuts
   the states of the cut run, and no other of the skeleton; docs/design/item5-proof.md, section 5.) A cut counts as a
   successor that the search does not
   follow (section 3). Every other successor of the state is followed as before, except one: once a run of an
   action at a state is cut, the search lists no more runs of that same action at that state (its remaining
   choices of external results, of order in a `for` that does not commute, of watch). This bounds the work a cut
   costs: at most what 0.1 spent on that action before its cap stopped the whole search, so a program that
   reaches a cut never takes longer per action than 0.1 took to return the cap's error. It is sound: it only
   leaves runs unexplored, and an unexplored run can only turn a verdict into `inconclusive` (the cut is recorded,
   so neither `proved` nor `unreachable_goal` is claimed), never into a wrong violation or a wrong proof. The
   successors of that action that were listed before the cut are followed as usual. A `deadlock` or `obligation` at
   that state is not decided (it has a cut, section 3).
2. **The verdict.**
   - A *reportable* violation found by the search is reported, as before: one of a trace kind, or a `deadlock` or
     `obligation` decided at a state with no cut (section 3). Each engine picks among those it finds by its own
     rule, as in 0.1 (E4 still prefers a failure of a state to a failure of a step on the same level).
   - Otherwise, if any cut happened, the result is `inconclusive`, with the reason: the cut handler and its state,
     and that this is a bound of the search, not a verdict.
   - Otherwise the result is what 0.1 gives.
   - A search that stops on a resource limit of its own (the state budget, `max_states`, or a limit of E4) returns
     that `inconclusive`, with the limit as its reason; the cut is not named. If no cut happened before the limit,
     the limit is reached at the same point as in 0.1 (5 (b)), with the same count. If one did, the pruning may
     have left out runs that 0.1 explored on the way, so the limit may be reached later, or not at all, and the
     result can differ from 0.1's: section 5 (e) lists this as an expected change.
3. **`viz run` and the runtime.** The step function has no cap when nothing searches: the runtime calls the
   adapters as often as the handler calls them, and `viz run` asks for as many results as the run needs (Q2,
   section 7).

The bound 12 stays, as a constant of the search. It can become an option later; that changes nothing below.

## 3. Definitions

**The graph.** Let G be the transition system of a program as the semantics of 0.2 defines it: states, and an edge
for every successor of every enabled action (a message, a timer, a fault, time passing), with every combination of
external results. G has no cap: in 0.2 the cap is not a rule of the semantics (section 2). The code PR changes
`docs/spec.md` with the code: it removes the rule that a 13th external call is a `runtime_error` (rule 5.3), and
states the bound of section 7, Q2. Let G₁₂ be what the search builds: the same initial state, and from each state s
it reaches, for each action enabled at s, the runs of that action in the order the engine lists them, up to the
first run that needs more than 12 *counted* results. That run is a *cut* of the action at s, and the runs listed
after it are not in G₁₂ (the pruning of section 2.1); every run listed before it, and every run of an action with no
cut, gives its edge of G. So an edge of G that needs at most 12 counted results is in G₁₂ unless its action was cut
at s before the engine listed it, and a state is *cut* when at least one of its actions is. A counted result is one the engine asks for, as section 2.1 counts them: every call in E2, and in the keyed
checker every call that the memo of a `pure` external does not answer (a memo answer is fixed by an earlier result
of the same run, so it adds no combination). So a keyed run that calls one `pure` external 13 times with the same
arguments needs at most 1 counted result and is an edge of G₁₂: 1 in the handler that makes the first such call,
and 0 in a later handler when the memo that the state carries already holds the entry (`step.ts` loads it from the
state and saves it into the successor). Where the state drops an entry (an opaque or ordered argument, with
`keepMemo` unset), a later call counts again.

**Trace kinds.** A violation is of a trace kind when it is an event or an error at the end of a finite path:
`property`, `send_outside_protocol`, `queue_full`, `missing_handler`, `runtime_error` (other than the cap's),
`too_many_conversations`. A violation rests on an *absence* when it claims that something cannot happen: `deadlock`
(no action but faults is enabled), `obligation` (with every client quiet, nothing else can happen), and
`unreachable_goal` (no path reaches the goal). `proved` is an absence too: no path reaches a violation.

**Counting a cut as a successor.** `deadlock` and `obligation` are decided at one state, from the number of its
successors of each sort (`free` and `quiet` in `explore.ts`). A cut run is a run of an enabled action, so it counts
in those numbers, as the edges it stands for would.

## 4. Lemma 1: the search adds nothing

Every edge of G₁₂ is an edge of G, with the same target state and the same events. (The pruning only removes
edges, so it cannot break this; what it removes is accounted for in (b), (c) and (d), where every claim that needs
all the edges of a state is made only at a state with no cut.)

A successor with at most 12 counted results is computed from its sequence of results by the same code with the cap and
without it: the cap is checked only when a call needs a result beyond the 12th (`explore.ts`: when `NeedChoice` is
thrown with 12 results; `step.ts`: when `need_external` would be returned with 12). So a run that needs at most 12
results never reaches the check, and its successor does not depend on it.

## 5. Theorem: only the cap's verdicts change

**(a) A trace-kind violation reported is a violation of the program.** Its counterexample is a path of G₁₂ that
ends in the event or error, and every edge of it is an edge of G (Lemma 1), so the path is a run of the program.

**(b) Without a cut, nothing changes.** If the search reaches no cut, the search of 0.2 and the search of 0.1 visit
the same states with the same successors in the same order (by induction on the search: each visited state gets
the same successors in both, since none needs more than 12 counted results), up to the point where either stops.
If the search finishes, G₁₂ restricted to the reached states is G restricted to its reachable states. If it stops
early on a violation (E2 returns on a `property` or `queue_full` before it runs the next branch), the claim is only
about the explored prefix: both searches ran it in the same order, and stopped at the same violation, which (a)
covers; an unexplored branch that would have needed a 13th result is not a cut, since neither search ran it. Either
way the verdict is 0.1's, byte for byte.

**(c) `deadlock` and `obligation` stay sound with cuts.** The engines decide them differently, and each decision is
unchanged at a state with no cut:
- E2 decides from counts: the successors of the state that are not faults (`free`), and those that are not a new
  message from a client (`quiet`). At a state with no cut every handler run there is listed in full, as in 0.1, so
  the counts, and the decision, are 0.1's.
- The keyed search and E4 decide with `checkState`, from the state alone: an action is enabled when the state has
  what fires it (a queued message, an armed timer), whatever its handler then does, a `runtime_error` included. D6
  changes neither the state nor that test, so at every state the decision is 0.1's.

At a state with a cut, no engine reports either (section 2: only a `deadlock` or `obligation` at a state with no
cut is reportable), so nothing about that state's successors in G is claimed: a run past the cut may end in a
successor or in an error (a `runtime_error` such as reading a missing map entry), and either way no verdict rests on
it. In E2, counting the cut as a successor (section 3) keeps the counts of such a state from reading as zero; in the
keyed search and E4 the cut action is enabled by the state already (a cut needs a run of a handler, so a queued
message or an armed timer), and `checkState` never calls such a state a deadlock.

**(d) Absences are not claimed past a cut.** `proved` and `unreachable_goal` need every reachable state. With a cut,
states reachable only through the cut run, or through a run of the same action that the pruning did not list, may
be missing, so neither is claimed: the result is `inconclusive` (section 2).

**(e) The order of the search.** The checker reports the first violation it meets. In 0.1, the cap's
`runtime_error` was a violation, so the search stopped at the first cut. In 0.2 it goes on. Take a program:

- If 0.1's verdict was not the cap's `runtime_error`, then either the 0.1 search ended before any cut, or met
  none, and the 0.2 search visits the same states in the same order up to that point (by (b) on that part), so it
  ends the same way; or, in E4, a cut and the reported failure are on the same level, and 0.1 reported the failure
  because E4 picks a failure of a state before one of a step. That failure is reportable in 0.2 (a `deadlock` or
  `obligation` at a state with no cut, by (c), or a trace kind), and E4 picks it by the same rule, so the verdict
  is the same: the same result, kind and detail (message, counterexample). The state count is not part of that
  claim in this case: the pruning can leave out successors of the cut action on that level that 0.1 visited before
  it stopped, so `states` can be lower. This is the only case where `states` can change for a verdict that does not;
  everywhere else (b) gives the same count.
- If 0.1's verdict was a resource limit's `inconclusive` (the state budget, a limit of E4), and the 0.1 search met
  no capped run before the limit, the 0.2 search follows the same successors up to it (by (b) on that part) and
  returns the same `inconclusive`, with the same reason and count. If the 0.1 search did meet a capped run before
  the limit (in E4, which finishes a level before it reports a step's failure and checks the budget first), the
  0.2 search prunes that action's other runs, which 0.1 explored and counted. So 0.2 can reach the limit later
  with another count, not reach it and return a cut's `inconclusive`, or find a reportable violation. This is an
  *expected change*: the regression list shows it apart (section 6).
- If 0.1's verdict was the cap's `runtime_error`, the 0.2 verdict is a reportable violation found later (a trace
  kind, or a `deadlock` or `obligation` at a state with no cut, sound by (c)), or `inconclusive`.

So **the programs whose 0.1 verdict is the cap's `runtime_error` change**, each to a violation of the program or
to `inconclusive`; and two expected changes come from the pruning, both only where 0.1 met a capped run: in E4, the
state count of a verdict that stays the same (the same-level case above), and a resource limit's `inconclusive`
(the case above). No other verdict changes. Sections 2 and 5 give one verdict: a reportable violation if the search
finds one, else `inconclusive` if it cut, else 0.1's. That is PO9's statement.

## 6. The regression update (for a human)

PO9's test obligation is the regression gate, with the changed verdicts reviewed by a human. By (e), the gate can
be exact: before the change, run every program of the corpus (the examples, the replay and conformance cases, the
differential programs at their fixed seeds) and keep each verdict; after it, run them again and list every
difference. The list may contain only the changes (e) allows: a program whose old verdict was the cap's
`runtime_error`, and the two E4 cases below; any other difference fails the gate, since (e) says it cannot happen.
The gate compares the *whole* verdict, every field the
checker returns (`explore.ts`, the verdict type): the result, the kind, the property, the message and detail, the
counterexample, the state and transition counts, the reason of an `inconclusive`, and the budget. The only field
left out is `ms`, the wall-clock time that the `timing` option adds, which is not part of a verdict. A difference in
any other field is listed. Then:

- a program whose 0.1 verdict was the cap's `runtime_error`: listed as a change of verdict;
- a program whose counts changed while every other field stayed the same: listed apart, with both counts; it must
  be one of (e)'s E4 same-level cases (a capped run on the level of the reported failure);
- a program whose 0.1 verdict was a resource limit's `inconclusive`: listed apart, with both verdicts; it must be
  one where 0.1 met a capped run before the limit (the record of section 2.1 shows it);
- any other difference fails the gate.

To tell the last two cases apart, the run before the change also records, for each program, whether its search
met a capped run before it ended, even where the verdict did not report it. The record is taken where each engine
meets the cap: in E2, the first `NeedChoice` past 12 results (`explore.ts`); in the keyed checker and E4, the
`RuntimeErr` "more than 12 external calls" that the shared step throws for the 13th result not answered by the
memo (`step.ts`), which comes before any `NeedChoice` there. The list goes to the owner with the code.

The tests add what the corpus lacks today (nothing hits the cap):

- A handler with 13 independent calls and no violation: `inconclusive`, with the reason naming the handler (0.1:
  `runtime_error`).
- The same with a reachable `property` violation in another handler: that violation (0.1: `runtime_error` or the
  violation, by the order of the search, as (e) says).
- A cut at a state where the component owes a response: no `deadlock` there.
- A cut at one state and a `deadlock` at another, with no cut: the `deadlock`.
- In E4, a cut and a `deadlock` on the same level: the `deadlock`, as in 0.1.
- In the keyed checker, a handler that calls one `pure` external 13 times with the same arguments: not cut (the
  memo answers 12 of them), the verdict of 0.1. (E2 hands such a program to the keyed checker, and E4 refuses it,
  both as in 0.1.)
- In E4, a cut and then the state budget on the same level: the state budget's `inconclusive`, with its reason, as
  in 0.1.
- A handler with exactly 12 calls: the verdict of 0.1, unchanged.
- In each engine (E2, keyed, E4), the same verdicts.
- `viz run` and the runtime: a handler with 13 calls runs (decision Q2).
- Q2's linear cost: the runtime and `viz run` run a handler once per step, whatever its number of calls (a counter of
  handler runs: 1 per step, against n + 1 today for n external results, which replay about n(n+1)/2 calls); the result of a step with inline answers equals the result of
  the replay with the same answers, on every handler of the corpus; and the time of a handler that makes 10,000
  calls (a `for` over a `map ... max 10000`, one call per entry) is measured and stated in the PR, with 1,000 calls
  beside it to show the growth is linear.
- A cut in a `for` over 20 entries that does not commute, with one call per entry: the search stops listing that
  action's runs at its first cut, and returns in about the time 0.1 took to return the cap's error (a regression
  test with a time limit).
- Q2's linear cost also covers the work inside a step: a `for` over 10,000 entries in the runtime's normal order,
  10,000 *distinct* calls to a `pure` external, and a handler that puts 10,000 results into a second map, each
  measured beside 1,000.
- Explicit loop orders unchanged: `order: [1, 0]` over A, B, C visits B, A, C, and the checker's order choices give
  the same state counts as in 0.1, on every program of the corpus with a loop that does not commute.
- The collections as maps give the same states: every step of the corpus gives the same successor, byte for byte,
  as the list form.
- Q2's bound: `viz check` reports each handler's bound B on its external calls, and the code PR states the
  largest B in the corpus.

## 7. Decisions (the owner, 2026-12-12)

- **Q1. Old programs.** The 0.2 design keeps `runtime_error` for "programs older than 0.1's forms" unless a
  reviewed regression update changes them. **Decided: one rule for every program**, through the regression
  update of section 6. By (e), the programs whose verdict changes are the ones whose verdict was the cap's
  `runtime_error`, which was not a behavior of the program; each becomes a real violation or `inconclusive`. Two
  expected changes come from the pruning, both only where 0.1 met a capped run, both in E4: the state count of a
  verdict that stays the same, and a resource limit's `inconclusive`. The owner sees all of them, listed apart. Two rules would keep a known-wrong verdict for some programs, and the language has no
  marker that tells the two kinds of program apart.
- **Q2. `viz run` and the runtime.** **Decided: no cap outside the search.** The cap exists because the
  checker lists 2^k combinations; the runtime gets one answer per call from the adapter, and `viz run` asks for one
  result per call, so neither lists anything. A runtime that refuses the 13th call refuses a step of the program
  for a reason of the checker. A proved program never meets this: (d) says a proof is only given when no reachable
  run needs more than 12 counted results (section 3), so every run the runtime can take was checked.

  **The cost without the cap, and its bound.** Today `viz run` and the runtime *replay*: each external result
  ends the step with `need_external`, and the step runs the handler again from its start with one more result
  (`run/run.ts`, `runtime/index.ts`). A run with n calls then runs the handler n + 1 times, with about n(n+1)/2
  calls replayed: under the cap, at most 91, but without it quadratic in n. So the cap is removed together with the
  replay, as follows.
  - *The number of calls is bounded by the program.* A handler has no `while` and no recursion; its only loops are
    `for x in c` and the aggregates over a collection `c`, which run at most `max N` times, the capacity that is part
    of the program's meaning (`docs/spec.md`, collections). So every handler has a static bound B: the sum, over its
    call sites, of the product of the capacities of the loops and aggregates around the site. No run of it makes
    more than B calls. B is finite for every program the language accepts, so the runtime needs no limit of its
    own; `viz check` reports B for each handler, so the owner sees it.
  - *The cost is linear in the calls.* In 0.2 the step takes the results either as a list (the search, which must
    list every combination and keeps the replay under its cut of 12) or as a function that answers a call where it
    is made (`viz run` and the runtime). With the function, a step runs the handler once, and its n calls cost n
    answers: the cost is linear in n and bounded by B. The work inside that one run is then linear in what the
    handler executes: its calls, the loop bodies it runs (two nested loops over n entries run n² bodies, which the
    program asks for and B and the capacities bound), and the sizes of the collections it touches. No operation
    adds work beyond that, which the code PR makes so where it is not today:
    - *Collections.* Every operation on a map or a set (`m[k] = …`, `m[k].f = …`, `remove`, `add`, `in`, `m[k].f`)
      scans the list of entries today (`impl.ts`, `mapPut` and its neighbours), so n insertions into a growing map
      cost about n²/2 comparisons. In a run, each collection the handler touches is held as an insertion-ordered
      map from key (or element) to entry: a put replaces the entry in place or appends it, a removal deletes it and
      keeps the order of the rest, a look-up is direct. That is the order the list has today (a replacement keeps
      its place, an insertion goes at the end, a removal closes the gap), so converting it back to the list when
      the run ends gives the same state. The conversion costs the collection's size, once per run.
    - *Loops.* In the normal order (no `order` list and no `fork`, as in `viz run` and the runtime), a `for` takes
      the entries present when it starts from a list it walks with a forward index, instead of removing each one
      from the front of the remaining list (`impl.ts`, `left.splice`, n²/2 moves over n entries). Every other order
      (an `order` list, or the checker's choices for a body that does not commute) keeps today's rule: each index
      picks among the entries not visited yet, so `order: [1, 0]` over A, B, C still visits B, A, C. Those orders
      are the search's work, not the runtime's. The state budget does not bound them: the checker lists the orders of
      a loop inside the expansion of one state, before the budget can stop it, so a body that does not commute
      over n entries costs up to n! runs of one action, with or without an external call. That is 0.1's cost,
      which PO9 does not change (`docs/limitations.md` lists it); the order is finite, since n is at most the
      collection's `max N`. A limit on that work (the runs listed for one action, with an `inconclusive` that
      names it) belongs to item 11, the speed of the engines, and is recorded there.
    - *The memo* of the pure externals is a map keyed by the external's name and its serialized arguments instead of
      a list searched on every call (`step.ts`, `memo.find`, n(n-1)/2 comparisons over n distinct calls). The order
      the map keeps its entries in is the order they were added, so the memo the state carries is the same list as
      before.
  - *The two give the same step.* A handler run is a function of the state, the action and the results in the
    order the calls are made: nothing else enters it (the clock, the fresh values and the memo of the pure
    externals come from the state and the action). The replay with the results r₁ … rₙ and the run with a function
    that answers r₁ … rₙ in that order make the same calls with the same arguments, by induction on the calls: the
    run up to call k depends only on r₁ … rₖ₋₁. So they end in the same successor with the same events. A pure
    external still goes to the memo first, and `checkPure` still asks twice, in both. This is what the tests of
    section 6 check, on every handler of the corpus.

## 8. For the reviewer

1. Check that the six trace kinds of section 3 are each an event or an error at the end of a finite path, in all
   three engines, and that no other kind rests on an absence.
2. Check that `free` and `quiet` (E2), and their counterparts in the keyed checker and E4, are the only places where
   a verdict is decided from the number of successors.
3. Check (e) against the order of each engine's search (E2's stack, the keyed checker's queue, E4's frontier).
