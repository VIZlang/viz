# Item 11, the search with time: its states in the compact store (for review)

This document extends the store of `docs/design/item11-encoding.md` and `docs/design/item11-sharing.md` to the 0.1
search with time (`exploreKeyed` in `packages/vizlang/src/check/keyed.ts`), which kept the text of each state. It is the
step that section 3.5 of the encoding note left for later, with its own measurement.

Nothing here changes a verdict, a state count, a counterexample or the order of the search (PO18). Section 3 is the
argument, section 5 the checks. The notation is that of the encoding note: `K(s)` is `canonical`'s key, `J(s)` its JSON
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
  look-up of section 1, by the whole text, is gone (3.2), and no text of a zone is written.
- **The state to expand** is the record decoded, and the values present are `#1 … #n`, with `n` stored with the record.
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
successor numbers.

A record may be written for a successor that is not added only if the record was there before: a new record has no state,
and its first successor is added. (In the acceleration, a zone is made before it is known to be stored; its record is the
one of the state expanded.) The number of states is the length of `disc`, not that of the store, so the budget is reached
at the same successor.

### 3.3 The state expanded and its choices

`D(E(s)) ≡ J(s)`, with the keys in the same order, is what `JSON.parse` of the text gave. The values present are
`canonical(J(s)).values`, which is `#1 … #n` by lemma 4.5 of the encoding note. Its proof uses two facts of the step
function, (P1) and (P2), and names three places that need care; `uk` is a fourth:

- (P2') every opaque value of `uk` is also elsewhere in `s`, at a place that `canonical` renames before `uk`: `tidy`
  (`step.ts`) drops a used key that is no text of the rest of the state, after `forget` has dropped each entry of the memo
  whose value only the memo or `uk` holds. So the calls of `rv` on `uk`, in the stored order in one run and in the sorted
  one in the other, name nothing new, and the order does not matter, as for the memo.

(P1) holds with time: the places that `canonical` does not rename and that only time adds hold handles, units and numbers.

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
- The four signals are caught in `Semantics.step` and `handle` by their class, and by nothing else.

## 4. Measurements

The built checker, before and after, in processes that alternate, seven of each (AMD Ryzen 7 3800X, Node 20.14, Windows 10).
The machine was busy with other work: the runs of one version differ by 10 to 40%, and a median moves by up to half between
sessions, so only the two columns of a row compare. The second, third and fourth programs are larger variants of
`examples/cart`, `frontend-dates` and `entry-time`.

| Program | States | Before, ms (least to most) | After, ms | Ratio | Resident memory at the end, MB |
|---|---|---|---|---|---|
| `test/conformance/cases/frontend-keyed` | 15,221 | 6289 (5964 to 6499) | 2880 (2667 to 2972) | 2.2 | 160, 105 |
| a cart with more items | 6,102 | 2857 (2766 to 3007) | 1094 (1014 to 1204) | 2.6 | 115, 73 |
| dates over more days | 70,050 | 13438 (12029 to 16224) | 5970 (5434 to 6630) | 2.3 | 325, 126 |
| instants in more entries | 89,265 | 35156 (29419 to 39168) | 10577 (8308 to 12068) | 3.3 | 534, 187 |
| `examples/cart` | 2,216 | 1419 (1344 to 1458) | 696 (647 to 707) | 2.0 | 93, 69 |
| `test/conformance/cases/frontend-dates` | 5,262 | 1339 (1232 to 1437) | 764 (730 to 818) | 1.8 | 99, 70 |
| `test/conformance/cases/entry-time` | 1,931 | 814 (762 to 862) | 524 (502 to 548) | 1.6 | 86, 65 |
| `examples/daily-cutoff` | 1,143 | 269 (245 to 302) | 210 (194 to 229) | 1.3 | 67, 65 |
| `test/conformance/cases/faults` (no time) | 7,879 | 517 (490 to 540) | 509 (490 to 561) | 1.0 | 58, 58 |

Three programs again, seven runs of each, after the counterexamples of the accelerated search (item 7, section 8) were
joined with this change: `frontend-keyed` 7257 against 3289 ms (2.2), the cart 3343 against 1326 (2.5), the entries 25995
against 7288 (3.6).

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
  added a record. It also stops at a key of a state or of a conversation that the stored form
  does not have: a key that a checker adds for itself is never dropped in silence.
- `test/encode-corpus.ts` runs the corpus with it, the programs with time included, at the default budget and at 500 states,
  and again with every hash the same. `test/encode.ts` now checks the encoder on the discrete parts that the programs with
  time meet, as found and changed at random, and twelve hosts' components with a timer.
- `test/encode-timed.ts` (new, in `npm test`): random programs of six generators (timers, instants in entries, periodic
  timers, request clauses and reads, forgotten keys, named zones), each with the default options, a budget of 37 states,
  every order, accelerated, and with the counterexample of the accelerated search itself (some after a jump and some after a
  tail, or the test fails): the result and the set of discrete parts are the same with the self-check and without it.
  Then fifteen mutations, each of which fails on the program it names: a part of time left out of the record, the used keys
  or the entries in another order, zones compared the other way round, or with the first state only, or across records, the
  replay without the zone, a key added to the state or to a conversation, and others.
- **Before against after**, outside the repository: the built checker before and after this change, on the corpus and on
  random programs of every generator: the result (verdict, states, transitions, counterexample, errors) byte for byte, the
  set of discrete parts, and the counts of the acceleration. The 71 programs of the corpus with no cap, in seven modes
  (default, budgets of 37 and 500 states, accelerated, the accelerated search's own counterexample, every order, two workers);
  4,286 random programs in ten modes at 3,000 states at most; and the 39 programs written by hand in `test/accelerate.ts` in
  eleven. 43,786 comparisons, none different. In 160 of them the accelerated search gives its own counterexample
  after a jump, and in 157 after a tail (some after both).

## 6. What remains

The profile has no part of a state's identity in front any more. On `frontend-keyed` no function takes over 6% of the time by
itself; the first are the expansion, the step, the reads and the encoder. On the program of dates the walk of `orderedIn` takes
14%, and it is needed there: every state has ordered values. The zones (`extrapolate`, `normalize`, `within`) take 2 to 4% each
where there are many. A further change of this kind would gain some 5% or less, so this stops here.
