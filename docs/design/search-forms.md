# States that the search takes for one: names, orders, the memo

The search stores one state for each canonical form (`canonical` in `src/check/keyed.ts`), and drops answers of `pure` externals that no call can ask for again.
This note says why nothing is lost by it, for every form of the step function (`src/run/step.ts`), with a broker or without. It has three lemmas: the names of values do
not matter (N1), nor does the order of the lists that have none (N2), nor an answer whose values are gone (N3). What the search does for the messages that wait at a
broker is not here: it is section 4.1 of [f9-redelivery-proof.md](f9-redelivery-proof.md), which uses these three.

Two rules of the search are taken as they are:

- **R-for.** A `for` whose body does not commute is explored in every order of the entries. A body commutes when it only writes fields of `c[x]`, reads `c` only as `c[x].f`, sends nothing, calls no external, makes no `new` and starts no timer.
- **R-agg.** An aggregate (`sum`, `count`, `exists`, `all`) whose body does not commute is explored in every order of the entries too. A body, its `where` included, commutes when it calls no external that a property names and makes no `new`.

The typechecker decides both on the syntax (`commutes`; docs/spec.md, "What the checker explores with collections"). **Without R-agg Lemma N2 is false.** Each call is an event, so in `exists x in m: ok(x)` the calls come in the order of
the entries, and a property such as `after ok(_) is true never non(_) is true` sees it. A search that runs such an aggregate in the one order in which it stores the entries can say `proved` of a program with a violation.

A *choice* of a step is what the action leaves open: the results of external calls, whether a `for each` starts to watch a value, the order of the entries where the two rules ask for it, and with time the sides of a guard. The search tries every one.

## Lemma N1 (names)

Let `π` map each opaque type one to one onto itself, and each ordered type onto itself keeping its order. For every state `s`, action `a` and choices `r`: the step of `π(a)` from `π(s)` with `r`, where `new` gives `π(v)` for `v`, is `π` of the step of
`a` from `s` with `r`. So is the answer of `checkState`.

*Proof.* An opaque or ordered value goes through the step function and the handler in these ways only:
1. it is moved, whole, by itself or inside a message, a record or an entry;
2. it is compared by `===` with another value, or with `none`: `==`, a key of a map, a set, a conversation or a record, the names of a monitor, an entry of the memo (its text is that of its arguments), the used keys, a watched key;
3. two ordered values are compared by `<`;
4. it is asked whether it is among the values of the state, or of part of it: `introduce`, `tidy`, `forget`;
5. it is taken from outside the state: `new` (outside the state before the step, and not made in it: item5-proof.md, 4.3), and an argument that `checkReads` tries;
6. it is written in a text for the user, or passed to an external, whose answer is in `r`.

`π` commutes with 1 and 6, keeps the answers of 2 and 3, and maps the values of a state onto those of its image, so it keeps 4. In 5, `new` is given `π(v)`; `checkReads` tries the values there and one new one, or one in each gap, and `π` maps the patterns of equality and order that this makes onto themselves. (Of several
reads or arguments that fail, another may be named, with another code. The failure is a `runtime_error` on both sides.) Lists keep their order under `π`. Message ids, counts, budgets, protocol states, clocks and zones have no such value in them. ∎

*Message ids* are names of their own kind: they are only compared, and a new one is one that the state does not have. So states that differ by a one-to-one renaming of ids have the same results too, up to it.

*Several types in one state.* The lemma has one `π` for each type. The search has one list of names for all the opaque types, and one, in one order, for all the ordered types. It offers each name, and each gap of the second list, to a field of any type of that sort. That is no loss and no addition. For the opaque types it is Lemma U of
f9-redelivery-proof.md. For the ordered ones: values of two types are never compared, so any way to put the values of the types into one line, each type in its own order, gives the same steps, and the search offers a new value in every gap of the line it has. When two types share a name `v`, write `(v, T)` for it at the places of type `T`: each comparison gives what it gave.

## Lemma N2 (lists that have no order)

Let `s′` be `s` with the entries of its maps and sets, of its memo and of its used keys listed in another order. Take a search with R-for and R-agg, and no cut (no run asks for a 13th external result). Then each action has the same results from `s` and from `s′`, over all choices: the same kinds of failure, and next states that are again so related. The events
are the same but for calls to externals that no property names, which may come in another order within one aggregate.

*Proof.* A key is found by equality, `size` is a number, the memo has one entry for a call, and the used keys are asked for membership. The timers of entries are one action each. What else reads a collection is a `for` or an aggregate.
- *A `for` whose body does not commute* is run in every order, and the orders of `s` are those of `s′`.
- *A `for` whose body commutes* writes fields of its own entry only, reads the collection only there, reads no variable that it writes, sends nothing, calls nothing and makes nothing, so each entry gets what it gets in any order. An instant that it stores gets another handle, and a permutation of the clocks commutes with every operation on a zone.
- *An aggregate whose body does not commute* is run in every order, by R-agg.
- *An aggregate whose body commutes.* It evaluates every entry, also when the result is known before. The term of an entry depends on the entry, on what the handler does not change meanwhile, and on the results of the calls made for that entry. `count`, `exists`, `all` and `sum`, over exact integers, do not depend on the order of the terms.
  Take a run from `s`, and give each entry the same results in the order of `s′`. That is a run too, since the search lists every result of every call; for a `pure` external there is one result for each list of arguments, whichever entry asks first, and the memo keeps the same answers in another order. It has the same terms, so the same value and the same
  state after it. Its calls are to externals that no property names. A goal names none either (`type.goal_outcome`), and `only if` is a property, so nothing reads those events. If the body fails for an entry there is a run with a `runtime_error` in either order, perhaps for another entry, so its code, its line and the calls before it may differ. ∎

Of a failure only the kind and the property are claimed.

*Why there must be no cut.* When an entry fails, the calls made before it are others in another order, and there may be more of them. So one order can come to the 13th result where another one ends in the failure first. A cut gives `inconclusive`, and never `proved`.

## Lemma N3 (the memo)

The search drops an entry of the memo when an opaque or ordered argument of it is nowhere else in the state (used keys do not count). When it meets no cut, and no waiting message is forgotten, it has the failures and goals of the search that drops none, at the same levels. (The *level* of a state is the number of actions before it.)

*Proof.* As for Lemma K of [item9-proof.md](item9-proof.md), 6.12, whose proof uses this for the counterexample. Write `M` for the whole memo and `M′` for the cut one.

*(1) What `M` does, `M′` does.* Relate states that are equal up to a `π` of Lemma N1 but for `M′ ⊆ π(M)`. A call that `M` answers is answered alike by `M′`, or is a free choice there, and the same answer is one choice. A call that `M` does not answer is free in both. No guard and no check on a state reads the memo. Two places read which values it
*has*. `introduce` offers a choice of a `for each` for a value that the state does not have. A value that only the memo had is absent with `M′`, so when it comes back there is one choice more, and its answer "not watched" is the step of `M`. `new` takes a name that the state before the step does not have and that the step has not made, and what is new for `M` is new for `M′`.

*(2) What `M′` does, `M` does.* Take a run with `M′`. Build one with `M` in which each value that the environment or `new` brings, and that is not in the state before the step, is one that never was in the run (of the same gap, for an ordered one). In the run so built a value that left the state never comes back. An entry is dropped only when a value of it has left
the rest of the state; all entries with that value go in the same step, so the value leaves the state. So an entry of `M` whose values are all in the state is in `M′`. A call whose values are all in the state is then answered alike, and one with a value brought in this step has an entry in neither. `introduce` and `new` agree as well: a value that comes
from outside the state before the step with `M′` was never in the run with `M`, so it is absent from `M` too, and has the same choices.

Each step stands for one step, so levels stay. ∎

A free choice where the whole memo had an answer counts among the 12 results of a run, so the search may be cut where the other is not: this is why there must be no cut. Where waiting messages are forgotten a value can come back from one, and (2) does not hold as it is: Lemmas M1 and M2 of f9-redelivery-proof.md are for that.

## What holds the step function to it

- `test/differential/run-collections.ts` compares the search with a reference that explores every order of every loop and aggregate, and with itself when it does so too; with `--calls` the programs have aggregates that call externals, and properties of the outcomes.
- `test/broker-lemmas.ts` takes states of random walks on programs with a broker, each beside the same state with other names and with its conversations, memo, used keys and records in another order, and compares the outcomes of every step. It leaves the entries of maps and sets where they are: those are the first test's.
- *What must be looked at again:* a new operation on an opaque or ordered value (the list in N1), a new reader of a collection or of the memo (N2, N3), and any change of what `commutes` means.
