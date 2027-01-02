# Item 11, toward the target: the cost per state of the search without time (for review)

This note continues `docs/design/item11-encoding.md` (section 6, "What remains for the target"),
`docs/design/item11-sharing.md` and `docs/design/item11-parallel.md`. The target of item 11 (the owner's): 100,000
states per second sustained on `scripts/bench-scale.ts` at about 1,000,000 states. Each change below lowers the cost
of one state of the 0.1 search without time (`exploreKeyed` in `packages/vizlang/src/check/keyed.ts`, the step of
`src/run/step.ts`, the store of `src/check/encode.ts`); the serial search and each worker of the parallel search run
the same code, so both gain.

Nothing here changes a verdict, a state count, a counterexample, the order of the search or the stored form (PO18).
No option of the checker is added or changed (only `scripts/bench-scale.ts` gains `--workers N`, section 4): with the
default options every result is the same, byte for byte. Each change has its
argument in section 2; section 5 lists the checks.

## 1. Where the time went

The built checker on the program of `bench-scale` (`test/conformance/cases/faults`), one process, `node --cpu-prof`,
self time (AMD Ryzen 7 3800X, Node 20.14, Windows 10, a desktop in use). Before these changes, at 113,959 states
(4.1 s):

| Self time | What |
|---|---|
| 9.3% | `share` (the copy a step writes into) |
| 8.6% | `each` in `Semantics.unordered`: the JSON text of every message of every queue, to skip a message equal to an earlier one |
| 7.4% | the encoder of a state, its own lines: two `Map`s made and emptied per state, seven closures made per state |
| 6.6% + 5.2% | `field` and the table of states (`intern`): most of `field` was reading the columns of a table |
| 4.5% | `stepSerial`: `Array.from` and a template per opaque value present |
| 3.9% | `orderedIn`'s walk of the whole state, at every expansion, in a program without ordered values |
| 3.7% | `str` (the id of a string) |

The rest was spread: the interpreter of the handlers (`step`, `stepPlain`, `take`, `deliver`, `handle`, `run`,
`exec`: about 12% together), `decode` (about 4%), garbage collection (3%).

## 2. The changes and their PO18 arguments

Each change replaces a computation by another that gives the same values to the same code in the same order. The
stored records, the ids, the successors and their order are then those of before, and 4.6 of the encoding note
(the search visits the same states in the same order) holds as it is.

### 2.1 The ordered values of an expansion, when first needed (`choices`, keyed.ts)

Before: `valuesOf(s, …)` computed `orderedIn(s)` (a walk of the whole state) and its gaps at every expansion, then
`choices` returned a function `values(t)` that returned that array for a field of an ordered type. Now `choices`
takes `() => orderedIn(s)` and computes the same expression, `[...o, ...gaps(o, ow).flat()]`, the first time
`values` is asked for an ordered type, then returns that array at every call, as before.

PO18: the array is the same. `orderedIn` only reads its argument, and `s`, the state expanded, does not change during
the expansion: `Semantics.step` never writes into its input (the invariant of the structural sharing, checked by
`test/share.ts` with the shared parts frozen), and the rest of the expansion only reads it. No call can throw where
the old one did not: `orderedIn` throws only on a string that starts with `~` and is not a decimal; the states of a
program of the language hold none (their ordered values are decimals, and a stored state's are ranks), and a state of
a host's own component that held one stopped the search when it was first stored, in `canonical`, which calls
`orderedIn` on every state it is given. A program with no field of an ordered type never asks for the ordered
values, and no longer walks the state for them.

### 2.2 Messages equal to an earlier one, without their texts (`newTexts`, step.ts)

This section is about the time of the list, not about which messages may be left out. That was wrong for a `reorder` budget, and is now in
[reorder-takes.md](reorder-takes.md): `newTexts` is used under `order none` alone, and `apart`, which compares neighbors by their texts, with a budget.

Before: for the out-of-order takes of a queue, `each` kept a set of the JSON texts of the messages seen, starting
with the first, and took index `j ≥ 1` when the text of message `j` was not in it. Now `newTexts` takes index `j`
when no message `i < j` has the same text, which is the same condition (the set holds, at `j`, exactly the texts of
messages `0 … j-1`); it calls `f` on the same indexes in the same order. Whether two messages have the same text is
decided without writing it when both are plain:

- a value is plain if it is null, a boolean, a string or a finite number, or an array whose elements are all those
  (a hole reads as undefined: not plain). A message is plain if every value of its own keys is plain.
- For a plain message `x`, `JSON.stringify(x)` writes every key of `Object.keys(x)`, in that order (JSON writes the
  own enumerable string keys in that order and leaves out only undefined, functions and symbols, which a plain value
  is not), each with its value. No `toJSON` is called: none is looked up on a primitive, and a message and its
  arguments are objects the semantics, the decoder or `JSON.parse` made (data properties, the prototypes of `Object`
  and `Array`), the same assumption as 4.3 (a) of the encoding note.
- A JSON text has one parse. So two such texts are equal exactly when the keys are the same names in the same order
  and the values' texts are equal pairwise. For plain values that is `===`: string quoting is one to one; a finite
  number's text is one to one on numbers, except that `-0` and `0` are both `0`, which `===` takes as equal; and a
  string, a number, a boolean and null never share a text. Two arrays of plain values: the same length and the
  elements pairwise `===`.

A pair where either message is not plain is decided by the texts, as before. A queue of fewer than two messages
takes no index, as before (the old code also wrote the first message's text, which decided nothing). A message whose
text cannot be written (a BigInt, a cycle: only a host's component could make one) is not plain, and it is written
at its first comparison, in index order, so the same exception is thrown first; such a state is never stored either.

The pairs grow as the square of the queue: a queue of 2,000 distinct messages (`order none`, `queue 2000`) would
take about 2,000,000 comparisons per enumeration, and `viz run` enumerates at each delivery. So only a queue of at most
`NEW_TEXTS_PAIRWISE` (32) messages is compared pair by pair; a longer one is decided by the set of texts, the code of
before, line for line. Both give the same indexes in the same order, so the bound changes only the time. It was
measured on the built checker, with queues of distinct messages, the worst case for the pairs:

| Messages | 2 | 8 | 16 | 32 | 48 | 64 | 128 |
|---|---|---|---|---|---|---|---|
| Pair by pair | 0.2 µs | 1.7 µs | 6.4 µs | 23 µs | 55 µs | 94 µs | 355 µs |
| Set of texts | 2.0 µs | 7.8 µs | 15 µs | 31 µs | 47 µs | 62 µs | 122 µs |

With repeated messages the pairs stop at the first equal one, and stay faster at 128 (54 µs against 133 µs).

`test/share.ts` checks `newTexts` against the set of texts on 20,000 random queues with repeated names and values,
keys in other orders, undefined and missing keys, `-0`, `NaN`, infinities, nested values, a `Date` and a `toJSON`;
with `plainPrim` changed to accept `undefined` and every number, it fails (258 of 20,000 queues). It also checks 2,500
queues of 31, 32, 33, 34 and 64 messages, both sides of the bound; with the set path changed to list a repeated
text again, it fails (1,497 of them).

### 2.3 The encoder's state per call (`stateEncoder`, keyed.ts)

Before, each call of the encoder made two `Map`s (the renaming of the opaque values and of the message ids) and seven
closures. Now the closures are made once, with the state encoded in a variable `cur` set at the start of each call,
and each renaming is a `Renaming`, made once and emptied at the start of each call:

- **`Renaming`**: a map from a value to an entry `{ g, y }`, and a counter `g` of calls. An entry counts only if its
  `g` is the current one. `reset()` adds one to `g` and sets `size` to 0, so no entry counts; `name(x)` returns the
  `y` of a counting entry, or else makes the entry count with `y = ++size`; `get(x)` returns the `y` of a counting
  entry, or 0. By induction on the calls after a reset, `name` and `get` return what a `Map` `m` made empty at that
  reset returns, with `name(x) = m.get(x)`, or `m.size + 1` set for `x` when absent, and `get(x) = m.get(x) ?? 0`;
  `size` is `m.size`. This is how `canonical` names (`vmap`, `imap`). The map is emptied at a reset when it holds more
  than 4,096 entries, which only drops entries that do not count. The view that `sortEntries` reads returns the name
  of a counting entry or undefined, as `vmap.get` did.
- **The names** `#k` come from a table of the strings made so far (`opaqueName`): the string `#${k}`, made once.
  Strings are compared by their content everywhere (keys of maps, `===`, JSON, the intern table), so a string made
  once is the string made again. The table holds the names below 4,096 only; a larger `k` is written each time, the
  same string. A large `k` is possible: a host's component may put a name such as `#1000000000` in a state (any
  `#` and digits is an opaque value), and the replay of a counterexample takes its fresh values after the largest
  name present. Without the bound, the table would be filled up to it and the heap exhausted (`test/encode.ts` has
  that case: with the bound removed, the process dies out of memory). The values present and the fresh values of an expansion are built the same way
  (`opaqueNames1`, `fresh`): the same strings, in the same order, in a new array, as `Array.from` made them.
- **One call at a time**: nothing a call does calls the encoder again (it reads the state, `orderedIn`, the sort of
  the entries, and writes into the store), so the state shared by the calls is that of the running call only. An
  exception in a call leaves it as it was, and the next call resets it before anything reads it.

So every call writes the same bytes and returns the same count (`vn.size`, which is `vmap.size` before) as before.
`test/encode.ts` compares the encoder with `canonical` on 20,000 random values and on the states of the corpus as
found and perturbed, and `test/encode-corpus.ts` runs the corpus with the self-check, which compares every decision
with the text keys.

### 2.4 The store: the columns of a table, and the place of a hinted field (encode.ts)

- **The columns.** `ExactTable` keeps per id the place, the length and the hash of a record in `Col` and `SmallCol`
  (item11-sharing.md, 7.1), one class over four kinds of typed array: each read of a column was a megamorphic
  access, at every look-up and every comparison. The table's columns are now `U32Col` (the place, the hash) and
  `U8Col` (the length, with the escape 255 to a map), which are `Col` over `Uint32Array` and `SmallCol` over
  `Uint8Array` line for line: the same pages, the same growth, the same numbers stored and returned. The columns of
  the states (`n`, `parent`, `how`), read once per state, keep `Col` and `SmallCol`.
- **The hinted field.** `field(t, a)` first compares the field written with the field of the state last decoded
  (its `hint`), by `sub.equals(hint, …)`, which reads the record's length and place from the columns. The decoder
  already reads them (`chunk`, `start`, `length`) when it decodes the field; it now keeps them with the hint, and
  `sameHint` compares the same bytes with the same length. They stay the record's: a stored record is never moved or
  changed (no deletion, a chunk is never replaced), and the replica's `rollback`, which takes records back, sets
  every hint to -1, so no kept place is read after it. The id chosen is the same, and the record written the same.

### 2.5 The copy a step writes into, and the action of a successor (step.ts, keyed.ts)

- `share` reads and writes each known key by its name (`s.mv`, `o.mv = …`) instead of `s[k]` and `o[k]`: the same
  property, read and written by the same `[[Get]]` and `[[Set]]` (no known key is `__proto__`), in the same order
  (`Object.keys(s)`), each left out when undefined, as before; any other key as before. `queues` is the loop that was
  written inline.
- The action of a successor with no choice listed is `{ ...a }`, which is what `{ ...a, ...{}, ...{} }` gave.

## 3. Measured and not kept

Each was implemented, checked on the corpus, and measured with the same runs as the changes kept; none paid for itself.

- **The hash in the table's slots** (`[id + 1, hash]` side by side, so that a probe reads one place instead of two):
  at 905,237 states, three alternated runs each, 26.3 to 26.7 s with it and 26.4 to 26.7 s without, for 4 bytes more
  per slot. Not kept.
- **A field taken from the state expanded without encoding it.** The successor's field `t` (the variables, `mv`,
  `ev`, the queues, `last`, `fb`, the monitors, `goal`) with the same value as the expanded state's (the same objects,
  or the same primitives), reached with the same renamings (every name given so far the value itself, and as many
  names as the expanded state had there), and without an ordered value, has the expanded state's bytes, and leaves
  the renamings where the expanded state's left them; so it can be written as that state's id. It held for 28% to
  84% of the fields, depending on the field, but the encoding of the expanded state (once per expansion, to know its
  renamings at each field) and the tests cost about as much: 2.72 to 2.75 s against 2.71 to 2.74 s at 113,959
  states, 24.8 and 25.5 s against 25.9 and 26.2 s at 905,237. Not kept: about 3%, for an argument on the renaming at
  each place of the state (the part of option F, item11-encoding.md section 2, that was ranked high risk).
- **The decoded fields kept** (a cache of the value of each sub-record, so that an expansion reuses the objects a
  former one decoded, never writing into them): 2.65 to 2.74 s against 2.71 to 2.87 s at 113,959 states, and 25.2 s
  and 26.2 s against 25.9 s and 26.4 s at 905,237. Within the noise of the machine. Not kept.

## 4. Measurements

`scripts/bench-scale.ts` on the built checker, before (release/0.2 as it is) and after, the same machine, one
session: serial, and with the new `--workers N` of the script (the parallel search of `docs/design/item11-parallel.md`,
the option `workers` of `check`; the time includes the start of the pool, about 0.5 s). Peak: the process's resident
memory during the search, over its value just before (with workers, their threads and heaps are in it). With
`--workers`, a size where the parallel search did not run, or lost its pool and finished serially (`check` does so,
with the same result), is marked: "serial fallback" and the reason in its line, `parallel: false` in the JSON. The runs
of the table came before the mark (their rates, far above the serial ones, are not serial ones); a run again with it,
to 905,237 states, had every size parallel.

| Size | States | Serial before | Serial after | 8 workers before | 8 workers after |
|---|---|---|---|---|---|
| faults 1, queues 3/2 | 7,879 | 20.7k/s, 17 MiB | 27.5k/s, 16 MiB | 12.4k/s, 212 MiB | 12.8k/s, 212 MiB |
| faults 2, queues 3/2 | 72,055 | 25.6k/s, 21 MiB | 42.3k/s, 21 MiB | 41.6k/s, 283 MiB | 47.1k/s, 277 MiB |
| faults 2, queues 4/3 | 113,959 | 25.7k/s, 21 MiB | 40.7k/s, 22 MiB | 49.3k/s, 334 MiB | 59.1k/s, 317 MiB |
| faults 3, queues 4/3 | 905,237 | 21.1k/s (42.8 s), 70 MiB | 33.6k/s (26.9 s), 58 MiB | 84.6k/s (10.7 s), 541 MiB | **107.8k/s** (8.4 s), 532 MiB |
| faults 3, queues 5/4 | 1,453,248 | 21.1k/s (68.9 s) | 33.0k/s (44.0 s) | 84.1k/s (17.3 s), 543 MiB | **109.7k/s** (13.2 s), 555 MiB |
| faults 4, queues 5/4 | 11,935,314 | | | 75.6k/s (158.0 s), 945 MiB | **100.7k/s** (118.5 s), 954 MiB |

The serial runs at 1,453,248 states are of one process outside the script (the script stops at the first size over
its limit), so they have no peak of the script's kind. Other runs of the same builds, alternated, outside the script:
at 905,237 states, serial, 25.4 to 26.9 s after against 41.5 to 43.0 s before; at 113,959 states, 2.7 to 2.9 s
against 4.4 to 5.1 s.

So the serial search is about 1.6 times faster (21,100 to 33,600 states per second at 905,237 states, with a peak
12 MiB lower there), and the parallel search with 8 workers passes the target: 107,800 states per second at 905,237
states, 109,700 at 1,453,248 and 100,700 sustained over 11,935,314 states. One core is still at a third of the target.

## 5. How it is checked

- **The regression gate on the corpus**, before (release/0.2 built) against after: every program of `examples/`,
  `test/conformance/cases/` and `test/exactness/` (42 programs: the 0.1 search's and the 0.x explorer's), with the
  default options, `maxStates: 500`, `maxStates: 37` and `everyOrder`, each serial and with `workers: 2`: 336
  comparisons of the result's JSON text and, for the search without time, of a SHA-256 of every stored state in id
  order (its decoded text, its parent, its successor number, its count `n`). 0 differences.
- **The scale**: the program of `bench-scale` at 7,879, 72,055, 113,959 and 905,237 states, before and after, serial
  and with 8 workers: the same result and the same digest of the store at each size.
- **The tests**: `npm run check` (through `npm run check:parallel`), which runs `test/encode.ts`,
  `test/encode-corpus.ts` (the self-check of the encoding on the corpus), `test/share.ts` (the shared parts frozen;
  now also `newTexts` against the set of texts) and `test/parallel.ts`.

## 6. What remains, and what needs the owner

With these changes the time per state is spread (self time at 905,237 states): the table of states and its cache
misses (about 11%), the copy of a step (7%), the encoder (about 35% over its parts, none above 7%), the interpreter of
the handlers (about 13%), the decoding (5%). Three times more on one core would need a change of kind:

- **The parallel search by default.** It passes the target today (section 4) and gives the serial result byte for
  byte (PO16). Making it the default (with a number of workers from the machine) changes no verdict, but changes the
  default use of the machine (threads, about 40 to 70 MiB a worker) and the behavior of `check` for a library caller.
  That is the owner's decision; nothing here does it.
- **The handlers run from the generated code** (`viz gen`, PO17) instead of the syntax tree: most of the
  interpreter's 13%, with PO17's proof as its condition (encoding note, section 6).
- **A field taken from the state expanded** (section 3): about 3% as measured; more if the expanded state's renamings
  at each field were recorded when it was stored (a few bytes a state), which needs its own argument.
