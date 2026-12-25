# Item 11, the search with time: its states in the compact store (for review)

This document extends the store of `docs/design/item11-encoding.md` and `docs/design/item11-sharing.md` to the 0.1
search with time (`exploreKeyed` in `packages/vizlang/src/check/keyed.ts`), which kept the text of each state. It is the
step that section 3.5 of the encoding note left for later, with its own measurement.

Nothing here changes a verdict, a state count, a counterexample or the order of the search of a program that had a result
(PO18). One thing is new: some programs with a pure external, with time or without, ended in the internal error "the
counterexample cannot be replayed" (or "the replayed state … differs from the state found by the search"), and now have their
counterexample (3.4). Section 3 is the argument, section 5 the checks. The notation is that of the encoding note: `K(s)` is `canonical`'s key, `J(s)` its JSON
value, `E(s)` the bytes that `stateEncoder` writes, `D` the decoder.

## 1. What existed

A state with time is a pair `(s, z)`: its discrete part `s`, whose instants are handles numbered 1, 2, … in a fixed
order, and a zone `z` over those handles (`normalize`, `timed.ts`). For each successor the search

1. wrote `K(s)` and the text `K(s) | z` (`Zone.encode`: its bounds in order);
2. looked that text up in a `Map`: a state with the same text adds nothing;
3. else looked `K(s)` up in a second `Map`, which gave the states with that discrete part, and added nothing when `z` was
   inside the zone of one of them (D3);
4. else added the state: its text, its parsed body, its zone, its predecessor and its successor number.

At each expansion it called `canonical` again, for the values present.

On `test/conformance/cases/frontend-keyed` (15,221 states, 89,430 successors), self time: `canonical` 30%, `add` 10% (the
hash of the long texts and the parse), the walk of `orderedIn` 6%.

## 2. What changes

- **The discrete part is a record of the `StateStore`**, written by `stateEncoder`, as a whole state is without time.
  `disc[id]` is the record of state `id`; its zone, predecessor and successor number are in arrays beside it. Several
  states have one record: the store holds a discrete part once.
- **A successor is looked up once**, by its bytes, which gives its record `d` (an equal one or a new one). `byRecord[d]`
  lists the states with that record. The successor is added unless its zone is inside the zone of one of them. The first
  look-up of section 1, by the whole text, is gone (3.2), and no text of a zone is written. A record with more than 8 states
  has them in a table too (`ZoneTable`, `dbm.ts`), found by the record and the bounds of the zone, compared in full: most
  successors are a state already stored, and the scan of the list is for the others.
- **The state to expand** is the record decoded, and the values present are `#1 … #n`, with `n` stored with the record; where
  the memo of the pure externals alone holds two of them or more, they come in the order of `canonical`, as before (3.3).
- **The acceleration** (item 7) asks whether a successor has the discrete part of the state expanded: `disc[id] === d`. The
  periods skipped before a state are kept by its number (`skips`), as before.
- **The replay** of a counterexample compares the encoding with the record, and the zones by their bounds (`isStored`). Where
  periods were skipped, the same is asked of the state they lead to (`landing`). It adds no record (3.4).
- **A search that stops at a limit after a jump or a tail** gives way to the search without acceleration (item7-proof.md,
  section 8, Proposition D). It then empties its lists and lets go of the store (`StateStore.release`), so that the memory
  is that of one search.
- **A host's own component** keeps the text `K(s)` as its record, as it does without time (3.7 of the encoding note).
  Nothing of the component is inspected to tell it apart: it is looked up in a `WeakSet`.
- `opts.discrete` (tests only) receives the text of the discrete part of each successor that is not a stored state, as
  before, written from the record. The parallel search stays off with time.

With `canonical` gone from the search, three other costs came to the front. They are changes of the same code, each
measured by itself (section 4):

- **The options of a step** were spread together from two or three objects at every step with time. They are now one
  literal, with every key.
- **The order of the entries of a map or a set** in the encoder: the text that orders them was written by `JSON.stringify`
  with a function called at each value; `entryText` writes the same text in one walk.
- **What a step throws to ask for a choice** (`NeedTest`, `NeedWatch`, `NeedOrder`, `NeedChoice`) no longer runs the
  constructor of `Error`, which writes a stack trace that nothing reads. `instanceof Error` and the message are as before.

## 3. PO18: the two forms identify the same states

### 3.1 Records and discrete texts are in bijection

Claim: for two discrete parts `s1`, `s2` in normal form, `E(s1) = E(s2) ⇔ K(s1) = K(s2)`, and `D(E(s)) ≡ J(s)`.

This is 4.1 to 4.4 of the encoding note, whose statement is about any state. Its proof goes key by key, and the keys that
only a program with time has are in its table: `now`, `tm`, `tc` and `dk`, written as they are, and `te` of a conversation.
One key came after that table, `uk` (the used keys of `key fresh`, item 9): `canonical` writes
`s.uk.map((ks) => ks.map(rv).sort())` when `s.uk` is truthy, after `px`, and the encoder writes the same expression at the
same place, so step (b) of 4.3 (the calls of `rv` in the same order) and step (c) hold for it.

### 3.2 The search adds the same states

Let `Z(z)` be the text of a zone, and `z ⊆ z'` the test `within`: the same number of clocks, and each bound at most the
other's. The discrete parts of two states with equal `K` have the same handles 1 … k, so their zones are over the same
clocks in the same order.

- `Z(z) = Z(z')` implies `z ⊆ z'`: the text lists the bounds in order, and a bound's text (a whole number, or `i` for
  none) determines the number, `-0` and `0` aside, which compare as equal; so the bounds are equal pairwise.
- Every state stored was in the list of its discrete text (step 4 added it there), and is in the list of its record now.

So a successor whose text was found at step 2 would also have been stopped at step 3, by the state with that text. Steps 2
and 3 together therefore say: *not added exactly when a stored state has its `K` and a zone around its own*. By 3.1 "the
same `K`" is "the same record", so `byRecord[d]` is the list that step 3 read, in the same order, and the answer is the
same. By induction on the successors, the same states are added, in the same order, with the same ids, predecessors and
successor numbers. The table changes no answer: it says yes only for a stored state with the same record and the same bounds,
whose zone is around the successor's, and after a no the list is read.

A record may be written for a successor that is not added only if the record was there before: a new record has no state,
and its first successor is added. (In the acceleration, a zone is made before it is known to be stored; its record is the
one of the state expanded.) The number of states is the length of `disc`, not that of the store, so the budget is reached
at the same successor.

### 3.3 The state expanded and its choices

`D(E(s)) ≡ J(s)`, with the keys in the same order, is what `JSON.parse` of the text gave. The values present are
`canonical(J(s)).values`. By lemma 4.5 of the encoding note that is `#1 … #n` when the memo of the pure externals (`px`) alone
holds at most one value of the state, and else the same names, the last of them in some order. Its proof names three
places that need care; `uk` is a fourth:

- every opaque value of `uk` is also elsewhere in `s`, at a place that `canonical` renames before `uk`: `tidy` (`step.ts`)
  drops a used key that is no text of the rest of the state, the memo included. So the calls of `rv` on `uk`, in the stored
  order in one run and in the sorted one in the other, name nothing new, and the order does not matter.

(P1) holds with time: the places that `canonical` does not rename and that only time adds hold handles, units and numbers.

**Two values in the memo alone.** `tidy` drops the entries of the memo before it closes conversations, so an entry may outlive
by one state the conversation that held its values. With a `request` clause the reply closes the conversation in the step that
adds the entry. `zz(l)` and then `aa(k)` are then named in the order of the calls, `zz(#1)`, `aa(#2)`, and sorted, `aa(#2)`,
`zz(#1)`; `canonical` of that stored state meets `#2` first. The search with time took the values present in that order,
`#2, #1`, and it still does (`presentIn`): taking `#1, #2` would number the successors otherwise, and the first violation could
be another one. The test in `test/encode-timed.ts` has programs that had a result and where it would be: a message with `#2` in
the place of `#1`, or 1,530 states in the place of 1,528. `canonical` is called for such a state only: when `px` has two entries
or more, and the values outside `px` and `uk` are fewer than `n - 1`. When they are `n - 1` or `n`, the memo alone holds at
most one value, and the order is `#1 … #n`.

Closing the conversations before the memo is read would make (P2) of the first version true. It is not done: the entries would go
one step earlier, so two states would be one, and the state counts of programs that have a result would change (the random
program `forgotten 77`: 1,175 states in the place of 1,196).

### 3.4 The acceleration and the replay

`states[id]` was `K(s) | Z(zones[id])`, and the acceleration compared it with `K(s') | Z(zones[id])`: the same as
`K(s) = K(s')`, which is `disc[id] === d`. The replay compared the texts of a pair; it now asks for equal records and equal
texts of the zones, computed for the few states of the trace.

After a skip of periods, the replay asked two things of a firing `x` and the stored state `id`: that the text of the state
starts with `K(x) |`, and that the text of the landing is that of the state. The first is `K(x) = K(disc[id])`: a text `K` is one
JSON object, so no other `K` followed by `|` starts the same text. By 3.1 it is asked as an equality of codes. The second is
the comparison of the paragraph above, on the landing. The landing itself is made from the state before it, whose decoded
record is the parsed body kept before (3.3), and from the zones, which are the same objects.

**The replay adds no record.** It writes the code of a state in the store's buffer and compares it with one record
(`StateStore.equals`); only the search calls `intern` on it. So the number of records and `disc` are, after a replay, what the
search left. The parts that a code names (texts, and the fields kept once each) may get a new entry when the replay meets one
that no record has. This changes nothing: entries are only added, so no entry of a record changes; a code that names a
new entry equals no record, as it should; the counts and the budget are read from `disc` alone; and the search is over
when a replay starts, or, for a search without acceleration that starts after it, has a store of its own.

**The memo in the replay.** The replay takes, in the run's own state, the successor of the number that the search stored, or, with
a map or a set, the first with the stored form; and it asks for the stored form in both cases. Where the memo alone holds two
values, the run's state has its entries in the order of the calls, and the state that the search expanded has them sorted.
Two things may then differ:

- the order of the values present, so that the number is that of another successor. This happened with time only, where the
  search takes the order of `canonical` on the stored state;
- the names that `canonical` gives in the next state, when it still has both entries: it names the values in the order of the
  entries, which are those of the calls in one and sorted in the other, so the two stored forms differ though the states are the
  same up to names. This happened without time too.

The check then ended in an internal error, for a violation that is one of the program. Now, when the replay misses and the program has a
pure external, it starts again and keeps the memo of its state in the order of the stored form (`asStored`: the order that `canonical` finds on the very state
that the search stored). The state it expands is then the search's with each name replaced by the run's, the
entries of the memo in the same places, so `canonical` names the values of the two in the same order, in this state and in the
next: the successor of a number is the same in both, and so is its form. The order of the memo decides nothing else: a step
looks an answer up by its call. (In the search without time, which takes `#1 … #n`, the values are those of the run's state in the order that
gives the stored form, before its memo is sorted.) The first replay is as it was, so a counterexample found without this stays
the one it was; and `viz run` replays the new one before it is given, as for every program with a pure external.

With a map or a set the replay goes by pairs when the stored forms alone find no successor (item3-proof.md, 9.1): beside the run's
state it keeps its mate, with the entries in the search's order. Two entries that tie may stand in the run in the other order. Then
`canonical` exchanges their names in the run's state, and a memo sorted by those names is in another order than the search's,
which the names that the memo alone gives follow. So the mate does not take its memo from the run as it is: like its entries,
the memo is put in the order that it has in the mate's own successor (`orderedAs`), and then in that of the stored form. Before, this program ended in the internal error: a map with two
tied entries, each of them in a call with one of two values that no other place holds.

**The clocks in the text.** `canonical` sorts entries by their text, and the text of an entry with an instant or a timer has the number
of its clock. The search numbers the clocks 1, 2, … before it sorts (`normalize`: `handlesOf` meets the variables, then the entries in the order in which the
step left them), while in the run a clock has the number of the moment when it was made. So the texts of two entries that differ by their clocks alone may
compare one way in the search and the other way in the run, where one step sets the clock of the second entry first; and in the search itself, a
state that is sorted and then numbered again may be sorted otherwise (the text of clock 10 comes before that of clock 9: the entries that have them
change places at each sort). The names and the order therefore come from one state
in both: `formOf` of the successor as the step left it (without time, the successor, or the one that stands for its orbit),
which the search stores and on which the replay calls `canonical` (`formed`, `asStored`). Its result says which place each entry of a
collection and of the memo had, and the replay moves its own entries to those places. For an order that a stored form depends on, it sorts neither a state
with the run's clocks nor one already sorted. (The values that the environment may choose are still read from the run's own state. With a
collection their order decides nothing, since the first successor with the stored form is taken; without one there is no entry to sort.) Before, two tied entries with an instant set by one step, or with a timer started by one step, ended in the internal error.

**Lemma M.** *For a program of the language, let the second replay (the memo as stored) be at state `j` of the chain, whose stored
state is `r`. Without a map or a set, the state it expands is `r` with its values, message ids and clocks renamed one to one,
each list in the order of `r`, the used keys and the forgotten values aside, whether a step led there or a skip of periods. With one, that holds of the mate, and the run's
state is the mate up to the order of the entries and of the memo. With layer B (3.6) it holds up to the order of the conversations of its ports.*

The renaming of the clocks is one to one and need not keep the order of their numbers: the lemma does not say that the texts of two entries compare the same way in
the state and in `r`.

*Proof.* By induction on `j`. At the start there is no entry, no call and no conversation. For the step, take the renamed state `m` of
`r` (the run's own, or the mate). The step function reads names and the numbers of clocks by equality alone, and `m` has the lists of `r` in the same
order, so its successors are those of `r`, renamed, in their order when the values present are taken in that of `r`, and one of
them, `m'`, has the stored form of the next state `r'`. (Under layer B its conversations may be in another order: Lemma B1.) Whichever
successor with that form is taken, equal forms are one JSON text.

Let `f` be the state that `formed` makes of `m'`. This is where the order of the text counts, the numbers of the clocks in it, and it is
used on `f` only. `r'` is `canonical(f)`: the search made it from its own successor, whose form is the same text. `f` is `m'` with its clocks numbered by the
places where `handlesOf` meets them, so each list of `f` has the order that it has in `m'`, and the numbers do not depend on those that the run gave. `canonical` takes the
lists of `f` to those of `r'` by a permutation of each and a one-to-one renaming of the values, memo included, and the replay applies these
permutations to `m'`. So the result has the lists of `r'` in their order, whatever the ties: an entry goes with its place and not with its text. (Equal texts of two
calls are one call, so the memo has no tie.) The values, message ids and clocks of the result are those of `r'` renamed one to one, by the renaming of `canonical` and
the numbering of `f`, both one to one. The numbers in `r'` are those of `f`, given before the sort; the next step numbers the
clocks of its successor again, by the order of the lists, which is one in both.

With a map or a set, the run's state `x` has the same step as the mate (Lemma R (ii); an answer is looked up by its call, so the order of the
memo changes no step). It leads to a state with the same entries and the same calls, which the replay
puts in the order of `m'` before it takes `f`.

After a skip of periods, `r'` is `canonical` of the successor of the first firing with the zone of the landing (`landing`), and the periods lead
to a state that is this successor renamed, up to the order of its lists. Each period drops answers and adds new ones, in the order of its calls, so the memo is in
that order and not in the one of `r'`. That matters: no value is in the memo alone here (`tidy` drops at each step the calls with a value that nothing else
holds, so such a call is in one state only, and a cycle comes back to its record), but the next step may close a conversation and leave two values in the memo alone,
and `canonical` then names them in the order of the memo. So this state gets its places as every other does. For the mate, the replay first puts the
entries in the order that they had in the successor of the firing (`carry`). Then it takes `f` and the permutations, as above. The order in which the periods left
the memo does not count for `f`: every value has its name from elsewhere in the state, before the memo is read, and two different calls then have two different texts, so
the sort gives one order. The result has the lists of `r'` in their order.

During the periods themselves the state has not these places, and needs none: a period runs the action of the first firing again, visits the entries by their
keys, looks an answer up by its call, and its state is compared with the stored form. `carry` also reads the names of the state before the firing, `r` renamed, from the form of that state,
already sorted and numbered again. There this changes nothing: a firing is a cycle only when every clock keeps its canonical place
(`cycleOf`), so the numbers in `r` already are 1, 2, … in the order of its sorted entries, the new numbering is that of `r`, and
sorting `r` leaves it as it is. (The build compares the two forms, and stops if they differ.) ∎

**Where the invariant is kept.** *The state that the replay goes on from has its memo, and the mate its entries and its memo, in the places of
the stored form.* `follower` holds both states, and one function gives them, `stand`; no other code can assign them. What calls it:

| The replay stands at | Called with | Why the places are those of the record |
|---|---|---|
| the start | the initial state, with no clock | no entry, no answer: nothing to place |
| the successor of a step, without a pair | the successor found, its zone and its constraints | the step of the proof: `f` is what the search stored |
| the same, by pairs | that successor, and the same with its entries in the order of the mate's successor | the same for the mate; the run's own entries stay as they came in, and no number of a successor is read from them |
| the end of a skip of periods | the state after the last period, and the same with its entries in the order of the firing's successor | the paragraph on skips |

The other ways to a counterexample have no assignment of their own:

- the violating step starts from the state where the replay stands, and nothing is replayed after it;
- past a cut (D6), the replay lists more runs of a state, and takes one by the same function;
- the accelerated search's own counterexample is the replay with time, with its skips; the search without acceleration that runs in its place
  has a replay of its own, from its own start;
- with layer B, `formed` is the state that stands for the orbit, and the conversations are left as they are (3.6);
- the workers only expand states: their violation is replayed by the same function in the process that owns the store;
- without time and with timelines the replay is the same loop, without clocks.

The first replay does not sort the memo, and claims the invariant of the entries of the mate only. With `VIZ_SELFCHECK_ENCODING=1`, `stand` compares the
state that it gives with the decoded record, list by list and place by place, up to a one-to-one renaming of the values and the clocks
(`inPlaces`), and the check stops if they differ. With a map or a set and no pair it looks at neither the entries nor the memo. So a new way to a state that forgot the order ends in an error in the tests, also when the counterexample comes out right.

What the proof uses of the parts of a state that can hold a clock: a timer of an entry is a field that `handlesOf` meets with the instants of
that entry, in the order of the entries; a date is an index in its field, with no clock, and the clocks of the date clock itself come after the lists; the
timeouts of conversations and the instants of properties come after the lists too. An entry of a set has no clock, a value
of a timeline is in no entry, and maps do not nest.

So the second replay finds a successor at every step, for a program of the language, but where Lemma R's list of the runs past
a cut passes the budget, and then the result is `inconclusive` with that reason. The lemma is about the replay's choice of
a successor. That the code does what the lemma reads is tested and not proved, so the error stays in it as a check; so
does the comparison with `viz run`. A host's own component may give another answer to the same call, and then the
error is right. A program with neither a pure external, nor a map, a set or layer B has one replay, whose state is `r`
renamed at every step for the same reason.

**The values forgotten.** During a replay a state may also list the values that the search forgot (`fg`), which no stored form
has. An ordered value among them has no rank: `canonical`, the encoder and the order of the entries take the ranks
from one function (`ranksOf`), which leaves `fg` out.

### 3.5 The other changes

- `Semantics.step` reads its options by name: `fork`, `everyOrder` (as a truth value), `clock` and `lines` (each tested for
  truth). A key that is undefined or false is read as one left out.
- `entryText(e)` is the text of `JSON.stringify(e, r)`, with `r` the replacer that names opaque and ordered values, for `e` a
  value of a program of the language (no `toJSON`): by induction on `e`, as 4.3 (a) of the encoding note. A finite number is
  `String(x)`, which writes `-0` as `0`; another number is `null`; a string is mapped as `r` maps it, then quoted by
  `JSON.stringify` (a name `#k` or `#?` has nothing to escape); an element that JSON cannot write is `null`, and such a
  property is left out; the keys are those of `Object.keys`, in that order. `canonical` keeps `JSON.stringify`, so the
  self-check compares the two on every state it sees.
- The four signals are caught by their class wherever they are caught: in `Semantics.step` and `handle`; in `explore.ts`, whose
  search throws and catches `NeedChoice` itself; and in `e4.ts`, which passes `NeedTest` and `NeedChoice` on. Nothing reads
  their stack trace.

### 3.6 With layer B of the search of brokers

With `--brokers native` (item3-proof.md, 3.2) the state stored for a successor is the one that stands for its orbit, whose
conversations on the ports of layer B are in the order that the layer chooses. With time, `formOf` makes the normal form and
then takes that state. The record is made from it and the replay compares it, so 3.1 to 3.4 are read with `K` of that state in
the place of `K(s)`. A port of layer B has no timeout and no instant in its conversations, so the order moves no handle, and
the zone and the constraints of the acceleration stay as they were made; the acceleration itself never meets the layer (NB fails).

- **The values present** are those of the record, so they are taken after the layer has chosen. The replay accepts any successor
  with the stored form, as with a map or a set, and not the one of the number only. When it starts again with the memo in the
  order of the stored form, the names that order the memo are those of the state that stands for the orbit (`formed`).
- **The bound** (`OrbitBound`) is found while the order is chosen, before the store is asked to begin a record. The search
  that is made again has a store and lists of its own, and the discrete parts given to the tests are cleared before it.
- The two self-checks, of the encoding and of the layer, run at once too. The second makes forms and no record, so the first
  sees only the records of the search.

## 4. Measurements

The built checker, release/0.2 before this change and with it, in processes that alternate, seven of each, five for the
two programs with the most states and those with two timers, and three for the last (AMD Ryzen 7 3800X, Node 20.14, Windows 10).
The machine was busy with other work: the runs of one version differ by 10 to 40%, and a median moves by up to half between
sessions, so only the two columns of a row compare. The second, third and fourth programs are larger variants of
`examples/cart`, `frontend-dates` and `entry-time`. The last four have two timers whose periods drift apart, so that one discrete
part has up to thousands of zones.

| Program | States | Before, ms (least to most) | After, ms | Ratio | Resident memory at the end, MB |
|---|---|---|---|---|---|
| `test/conformance/cases/frontend-keyed` | 15,221 | 4351 (4116 to 4461) | 2010 (1968 to 2067) | 2.2 | 162, 105 |
| a cart with more items | 6,102 | 2316 (2103 to 2476) | 897 (876 to 988) | 2.6 | 116, 74 |
| dates over more days | 70,050 | 10569 (9555 to 10723) | 4306 (4126 to 4825) | 2.5 | 333, 127 |
| instants in more entries | 89,265 | 20207 (19379 to 22022) | 5810 (5717 to 6450) | 3.5 | 545, 190 |
| `examples/cart` | 2,216 | 1019 (976 to 1054) | 512 (473 to 585) | 2.0 | 94, 70 |
| `test/conformance/cases/frontend-dates` | 5,262 | 997 (892 to 1197) | 598 (556 to 661) | 1.7 | 100, 70 |
| `test/conformance/cases/entry-time` | 1,931 | 657 (553 to 730) | 406 (379 to 423) | 1.6 | 90, 68 |
| `examples/daily-cutoff` | 1,143 | 202 (189 to 214) | 168 (153 to 172) | 1.2 | 68, 65 |
| `test/conformance/cases/faults` (no time) | 7,879 | 346 (312 to 360) | 337 (333 to 362) | 1.0 | 58, 58 |
| two timers, periods of 1,500 and 10 ms | 5,383 | 568 (547 to 600) | 304 (295 to 326) | 1.9 | 93, 70 |
| the same, 5,000 ms | 17,798 | 2174 (2069 to 2376) | 1144 (1138 to 1296) | 1.9 | 129, 92 |
| the same, 5,000 ms and eight messages | 45,178 | 7767 (7721 to 7887) | 4049 (3986 to 4148) | 1.9 | 208, 106 |
| the same, 15,000 ms | 53,249 | 15420 (12249 to 17208) | 12632 (9782 to 13264) | 1.2 | 204, 103 |

The first version of this change had no table of zones (section 2) and scanned the list for every successor. That is as fast
where a discrete part has few zones, and slower where it has many: 96.6 s in the place of 33.5 on the last program, one run of
each in a busier session, and 21.5 with the table. What is left there is the scan for each new state, which the search had before too.

Each change by itself, over the one before it:

| Change | frontend-keyed | cart | dates | entries |
|---|---|---|---|---|
| the compact store | 1.8 | 1.9 | 1.8 | 2.5 |
| no stack trace in what asks for a choice (nine runs of each) | 1.12 | - | 1.00 | 1.12 |
| the options of a step as one literal (measured with the context of a handler, below) | 1.1 | 1.1 | 1.4 | 1.3 |
| `entryText` | none | none | none | 1.13 |

Three more were tried and are not in the code:

- **Ranks of the ordered values made only when first needed, in `canonical`**: 8,756 against 7,827 ms on `frontend-keyed` in
  one session and nothing in another, nothing on the others; the search does not call `canonical` any more.
- **`orderedIn` with loops in the place of a closure and `Object.values`**: nothing on three programs, 6% on the one with
  dates, within the noise.
- **The context of a handler assigned key by key**, in the place of the literal with spreads: no faster on three
  programs with time and 15% on the one with entries (seven runs of each, whose ranges overlap), but the memory
  of a search without time goes from 73 to 113 MB at 113,959 states (`test/conformance/cases/faults` with larger budgets), as more
  of the young objects outlive a collection.

## 5. How it is checked

- **The self-check** (`VIZ_SELFCHECK_ENCODING=1`) now runs with time too. Beside the store it keeps what section 1 kept: the
  text of each record, of each state, and the states of each text (released with the rest after a jump or a tail). It stops at the first difference: the record found, its
  decoded value, its count, its expanded code, whether a successor is added, the values present and the state read at each
  expansion, each comparison of the replay, those of a landing included, and a replay that
  added a record. It also stops at a key that the stored form does not have, in a state or in one of the records that the stored
  form writes key by key: a conversation, a message, a record of a `dedup` port, an entry of the memo. The rest of a state is
  written whole. So a key that a checker adds for itself is not dropped in silence.
- `test/encode-corpus.ts` runs the corpus with it, the programs with time included, at the default budget and at 500 states,
  and again with every hash the same. `test/encode.ts` now checks the encoder on the discrete parts that the programs with
  time meet, as found and changed at random, and twelve hosts' components with a timer.
- `test/encode-timed.ts` (new, in `npm test`): random programs of six generators (timers, instants in entries, periodic
  timers, request clauses and reads, forgotten keys, named zones), each with the default options, a budget of 37 states,
  every order, accelerated, and with the counterexample of the accelerated search itself (some after a jump and some after a
  tail, or the test fails): the result and the set of discrete parts are the same with the self-check and without it, and,
  for each of these options at 300 states at most, with every hash the same. The same for thirteen programs written by hand (a
  set of ordered values whose texts and ranks are in another order, the memo that alone holds two values, entries that tie, alone and with an instant
  or a timer each, a discrete part with hundreds of zones), and for programs run
  as a host's own component, with a violation, and one after a jump and after a tail. The counterexamples of 3.3 and 3.4, with
  the number of states and the value that they had before, where they had one, now with the self-check. Twelve random programs whose counterexample skips periods that renew the
  answers kept, before a step that leaves two values in the memo alone. That none of the four signals has a stack trace.
  How many zones the search compares on the program with hundreds of them (a count, not a time): at most 100,000 for 1,132
  states and 3,549 successors.
  Then 40 mutations, each of which fails on the program it names: a part of time left out of the record, the used keys
  or the entries in another order, an ordered value sorted by its own text, zones compared the other way round, or with the
  first state only, or across records, the replay without the zone, a host's state taken for any other, a key added to each
  kind of record that the stored form writes key by key, the replay of 3.4 left out, the memo of a
  pair left in the order of the run, the entries sorted by the run's own clocks, or a second time, the table of zones not asked, or one that forgets states or compares less, and others.
- `test/brokers-orbit.ts`: with layer B, the programs with time and a quarter of the others give, with both self-checks at once,
  the output they give without them, and a program with time that passes the bound gives the reference's output and discrete
  parts. A mutation that stores the state itself with time, one whose replay compares it, and one that keeps the discrete
  parts of the search that stopped each fail.
- `test/accelerate.ts`: after a search that gives way, its lists and its store hold no more than new ones. What the store holds
  is found by a walk of its fields (`StateStore.held`), not read from a count that `release` resets: a `release` that lets go of
  nothing, and one that keeps the chunks of the last state read, both fail.
- **Before against after**, outside the repository: the built checker before and after this change, on the corpus and on
  random programs of every generator: the result (verdict, states, transitions, counterexample, errors) byte for byte, the
  set of discrete parts, and the counts of the acceleration. The 71 programs of the corpus with no cap, in seven modes
  (default, budgets of 37 and 500 states, accelerated, the accelerated search's own counterexample, every order, two workers);
  4,286 random programs in ten modes at 3,000 states at most; and the 39 programs written by hand in `test/accelerate.ts` in
  eleven. 43,786 comparisons, none different. In 160 of them the accelerated search gives its own counterexample
  after a jump, and in 157 after a tail (some after both). They were made again after the change of 3.3 and 3.4, with the
  same answer; and so were 1,527 on 199 programs made for it, variants of the ones in `test/encode-timed.ts`: in 39 of these
  a check that ended in the internal error now gives a violation, and the others are the same.
  When layer B joined this change, the checker with both was compared with the two that had one of them each, on 1,060 programs
  with a broker (501 of them with time or a timeline), the programs of `scripts/bench.ts`, and the lists above. Without
  `--brokers`, against the checker with this change alone: 25,926 comparisons (three eighths of the random programs), none
  different. With `--brokers native`, against the one with layer B alone: 8,099 (no random program), none different but 8 that
  ended in the internal error and now give a violation.
  After the table of zones and the pairs of 3.4 were added, against the checker without them: 9,707 comparisons without
  `--brokers` and 706 with it, none different; and 576 programs made with entries that tie, a map or a set, with time, with a
  timeline and without: 72 that ended in the internal error give a violation, and the other 504 the same output. The accelerated
  search's own counterexamples of a third of them: 24 errors that are now a violation, and 168 the same.
  After the order of 3.4 was taken from the stored state (`formed`), against the same checker: those 9,707 and 706 again, none
  different. 936 programs whose tied entries hold an instant, two, a timer, both, a date or another value, set in one step in either order,
  with a periodic timer and without: 114 errors that are now a violation, and 822 the same output (468 of them stop at the budget of 20,000
  states). The accelerated search's own counterexamples of 156 of them: 64 errors that are now a violation, some after a tail, and 92 the same. 512 programs
  whose periodic timer may exchange the two entries, in three modes: 1,536, none different.
  After the one place where the replay's states are given (`stand`), against the same checker, in the two accelerated modes: 7,128
  comparisons on the corpus, the programs written by hand and the random ones, 58 counterexamples that skip periods which renew the answers kept, and 512 on
  the programs that exchange entries, none different; and 131 of tied entries, 29 of them errors that are now a violation, the others the same.

## 6. What remains

The profile has no part of a state's identity in front any more. On `frontend-keyed` no function takes over 6% of the time by
itself; the first are the expansion, the step, the reads and the encoder. On the program of dates the walk of `orderedIn` takes
14%, and it is needed there: every state has ordered values. The zones (`extrapolate`, `normalize`, `within`) take 2 to 4% each
where there are many. A further change of this kind would gain some 5% or less, so this stops here.
