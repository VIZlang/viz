# Item 11, second part: an exact compact encoding of states (draft, for review)

This document designs the second part of item 11 of `docs/design/0.2-design.md`, "speed of the explicit engines":
a compact encoding of the states of the 0.1 search (`exploreKeyed`, `packages/vizlang/src/check/keyed.ts`), so
that the checker keeps fewer bytes per state and spends less time per state. The target of item 11 is 100,000
states per second sustained at about 1,000,000 states. This part does not reach it alone (section 6 says what
remains).

Nothing here changes a verdict, a state count, a counterexample or the order of the search (PO18). Section 4 is
the argument, section 5 the checks.

## 1. What exists today

The search is breadth-first. Each state found is stored as its canonical key, `canonical(s).key`: the JSON text of
the state with its opaque values renamed `#1`, `#2`, … in the order a fixed traversal meets them, its message ids
renamed the same way, its ordered values replaced by their ranks, and the entries of its maps and sets sorted.

- `index`, a `Map` from key to state id, answers "seen before?"; `states`, an array of the same strings, gives the
  key of an id. Equal keys are one state; nothing else is compared.
- `parent` and `how` (JS arrays) give each state's predecessor and the number of its successor there; the
  counterexample is replayed from them. `bodies` and `zones` get one `null` each per state when there is no time.
- The loop takes the next id, decodes it with `JSON.parse(states[id])`, calls `canonical` on it again to get the
  values present (`#1` … `#n`), expands it, and calls `canonical` on each successor to get its key.

With time, the key is the discrete key and the zone's text, and the parsed body of each state is kept as well.
This design changes the path without time first (section 3.5).

**Time.** Profile of the built checker on the faults program (`test/conformance/cases/faults`, faults 2, queues
4/3: 113,959 states, 695,570 transitions), self time: `canonical` 38%, `expand` 11.5%, `copyJson` 9%, the loop 6%,
`add` 5.7%, `step` 4.7%, `orderedIn` 4.6%, garbage collection about 3%. About 6.1 successors per state: `canonical`
runs 7.1 times per state, once of them on a state that is already canonical.

**Memory.** At faults 3, queues 4/3 (905,237 states), counted on the stored structures after a forced garbage
collection, Node 20 on x64:

| What | Bytes per state |
|---|---|
| key strings (284 characters on average, 16 bytes of header, rounded to 8) | 304 |
| `index` (an ordered hash table: 3 words an entry, buckets, growth) and the 5 arrays, 8 bytes an element | 94 |
| heap used, in all, after the search | 398 |

The benchmark's peak resident memory (900 to 1,150 bytes per state) is two to three times this: the old
generation grows ahead of what it keeps, and the search makes garbage fast (a copy of the state per step, a renamed
copy and a key per successor, a parsed copy per expanded state). So the stored form is three quarters key text,
and the rest of the peak is churn.

## 2. The options, measured

A prototype of each option (outside the sources: it patches the built `keyed.js`) ran on the same machine (AMD
Ryzen 7 3800X, Node 20.14), one process, the program above. Prototypes A, B and C gave the same result as the current
checker, byte for byte, on every program of `examples/`, `test/conformance/cases/` and `test/exactness/` that the
0.1 search checks (22 programs, each with the default budget and with a budget of 500 states: 44 runs, 0
differences), with a self-check on (section 5) that compares every decision with the current keys.

| | Option | 114k states | 905k states | Stored bytes per state | Risk |
|---|---|---|---|---|---|
| | today | 13.0 s, 8,800/s | 132 s, 6,800/s | 398 | |
| A | values present from a stored count, not a second `canonical` | 12.0 s (1.08x) | | 398 + 8 | low: one lemma (4.5) |
| B | A, and the same key text written in one pass, without building the renamed copy | 9.85 s (1.32x) | | 398 + 8 | low: the text is equal, tested |
| C | A, and a byte encoding of the canonical form in an arena, an exact hash table, decoding on expansion | 6.5 s (2.0x), 17,500/s | 62.8 s (2.1x), 14,400/s | about 80 | medium: new code, sections 4.2 to 4.4 |
| D | `orderedIn` skipped when the program has no ordered type | no measurable change | | | low |
| E | a fixed layout per program (no tags for known shapes), on top of C | not prototyped; the arena would go from 51 to an estimated 25 to 30 bytes | | | higher: one layout proof per type |
| F | an incremental key, updated by the step | not prototyped | | | high: the renaming is global, see below |
| G | shared sub-structures (interned queues and messages), on top of C | not prototyped | | | medium: a second table |

Peak resident memory of the 905k search (the process's own peak, one process, no worker thread): 713 MiB today
(826 bytes per state), 273 MiB with C (316 bytes per state, 2.6 times less). A second pair of runs gave 127 s
and 63.0 s.

Ranked by gain over risk: C (it contains A), then E and G for memory only, then D. B is dominated by C: it keeps the
strings. F is ranked last: the canonical name of a value depends on every value met before it in the traversal, so
a step that changes an early part (a queue) renames the rest; an incremental form would need its own proof that it
equals the global one, for a share of the time that C brings to about 12% (section 6).

### 2.1 Memory with C

At 905,237 states: the arena holds 50.6 bytes per state (the key text was 284 characters); offsets 4, hashes 4,
the count of values 2 (4 if a state can hold more than 65,535 opaque values), the table about 9 (at most half full, 4 bytes a slot), `parent` and `how` 8 as typed arrays:
about 78 bytes per state, plus the growth of the arrays (at most twice, for a moment). The prototype measured 71
bytes per state in typed arrays and 35 in the JS heap (it kept `parent` and `how` as JS arrays).

The rest of the peak is the process itself (about 50 MiB) and garbage awaiting collection: the step's copies and
the decoded states. Less of it needs the changes of section 6.

## 3. The design

### 3.1 The code of a JSON value

A token per JSON value; its first byte tells its kind and how much follows, so the code is prefix-free:

| First byte | Token |
|---|---|
| 0, 1, 2 | null, false, true |
| 3, then a varint | an integer in the 32-bit range outside 0..31 (zigzag) |
| 4, then 8 bytes | any other finite number (IEEE 754, little endian) |
| 5, then a varint | a string, by its id |
| 6, then a varint | an array of that length, then its elements |
| 7, then a varint | an object of that shape, then its values in the shape's order |
| 8 to 39 | the integer 0 to 31 |
| 40 to 63 | an array of length 0 to 23, then its elements |
| 64 to 95 | an object of shape 0 to 31, then its values |
| 96 to 255 | the string of id 0 to 159 |

A string is interned: the store gives each distinct string an id once, in the order it first meets them, and
never changes or reuses it. A shape is the list of an object's keys in order, interned the same way. For each
value the encoder always takes the same form (the one-byte forms when they apply), so a value has exactly one
code. Numbers: `-0` and non-finite numbers do not occur (JSON text has none, section 4.1); an integer
`0 ≤ x < 32` is one byte, another integer of the 32-bit range is tag 3, any other number tag 4.

### 3.2 The encoder

`encode(s)` walks the state once and writes the code of the canonical form into a reused buffer. It renames as
`canonical` does, with the same `rv` and `rid` called on the same values in the same order (the order in which
`canonical` builds its copy, which is the order of the fields in the key), and writes each field's value as
`JSON.stringify` would write it: a property whose value is `undefined` is left out, an `undefined` in an array is
null. The fields are those of `canonical`, in its order: `v`, `mv`, `ev`, `ci`, `co`, `last`, `fb`, `mon`, `goal`,
then `cv`, `ik`, `now`/`tm`/`tc`, `dk`, `tl`, `dd`, `px` when present; `px` sorted by the JSON text of its renamed
entries, as now. The entries of a map or a set are sorted by the same sort key as now (their JSON text with the
names given so far, `#?` for a value not named yet), then encoded in that order.

The shapes of the state, of a message, of a conversation and of `v` are fixed per program and looked up once,
not per state. The encoder also returns `n`, the number of opaque values it renamed.

### 3.3 The store

- An arena of bytes, in fixed-size chunks so that growing never copies; a record never crosses a chunk.
- Per state, in typed arrays that grow by doubling: the offset of its record, its length, a 32-bit hash of its
  bytes, its count `n`, `parent`, `how`.
- A table of state ids, open addressing with linear probing, at most half full, doubled and rebuilt from the
  stored hashes when it would be fuller. A look-up probes from the hash's slot until an empty slot; at each id
  whose stored hash and length equal the new record's, it compares the bytes, all of them. Only equal bytes find
  a state. The hash only skips comparisons; a collision costs a comparison, never a merge.
- No deletion, so a stored record is never moved or changed.

There is no limit at 2^24 states (today's `Map` has one); offsets past 4 GiB need a chunk index in the offset,
which the chunked arena gives.

### 3.4 The search

The loop is the same with four replacements:

1. "seen before?" and "add" are one look-up in the table, in place of `index.has` and `index.set`; a new state gets
   the next id, as now.
2. The state to expand is `decode(id)`, in place of `JSON.parse(states[id])`: it reads the record and builds fresh
   plain arrays and objects, with keys in the shape's order (an own `__proto__` key made as `JSON.parse` makes it).
3. The values present are `#1` … `#n`, with `n` stored at the state's look-up, in place of a second `canonical`
   (lemma 4.5).
4. The replay of a counterexample compares the encoding of each replayed state with the stored record, in place of
   comparing key texts.

`canonical` stays for what still needs the text: the time path (3.5), the `discrete` key that `opts.discrete`
receives, and the replay's `saw`, which needs the original values in order (`values`), not the key.

### 3.5 What stays as it is, for now

With time (`timed`), states keep their text keys and bodies. The same encoder applies to the discrete part and the
zone's own encoding is already compact, so the timed path is the next step, with its own measurement; it is not in
this change. Timelines (F6b) go through the path without time and are covered: their zones are data in `tl`.

## 4. PO18: the argument

Notation: `K(s)` is `canonical(s, colls, ow).key`, the stored key today; `J(s)` is `JSON.parse(K(s))`, its JSON
value; `T` is the code of 3.1; `E(s)` is the bytes `encode(s)` writes; `D` is `decode`. Two JSON values are equal
(`≡`) when they are the same kind, numbers are the same number, strings the same string, arrays the same length with
equal elements, and objects the same keys in the same order with equal values.

### 4.1 Keys and JSON values are in bijection

`K(s)` is `JSON.stringify` of a tree of plain objects, arrays, strings, finite numbers, booleans and null (the
state is JSON data: `copyJson` and `JSON.parse` make it). For such a text `t`, `JSON.stringify(JSON.parse(t)) = t`:
a number's text is its shortest round-trip form, so parsing and writing it again gives the same text; strings are
escaped and unescaped one-to-one; `JSON.parse` keeps the order of keys, except that integer-like keys come first in
ascending order, which is also the order in which `JSON.stringify` wrote them (an ordinary object enumerates its
own keys that way); `JSON.stringify` writes no key twice; an own `__proto__` key is a data property after
`JSON.parse`. So `K(s1) = K(s2) ⇔ J(s1) ≡ J(s2)`, and `J` never holds `-0`, `NaN` or infinities, since the text
has none.

### 4.2 The code is injective, and `D` inverts it

By induction on a JSON value `x`: `D` reads the first byte of `T(x)`, which tells the kind and how many bytes or
values follow (a varint ends at its first byte below 128), reads exactly those, and returns a value `≡ x`: a string
by its id (the intern table maps each id to one string, and is never changed); a number from its form (the zigzag
varint and the IEEE 754 bytes are one-to-one on their ranges); an array, then its elements by induction; an object
by its shape (one list of keys), then its values by induction. So `D(T(x)) ≡ x`. If `T(x) = T(y)`, then
`x ≡ D(T(x)) = D(T(y)) ≡ y`: `T` is injective. And `≡` values have the same code, since the encoder's choice of
form depends only on the value.

### 4.3 The encoder writes the code of the canonical form

Claim: `E(s) = T(J(s))` for every state `s`. Argument: `canonical` builds a renamed copy `out` and writes
`JSON.stringify(out)`; the encoder visits the same fields in the same order, calls `rv` and `rid` on the same
values in the same order (so it gives every opaque value and message id the same name), and writes for each field
the token of the value that `JSON.stringify` writes for it (a property whose value is `undefined` left out, an
`undefined` element null, a number as the number its text reads back as). With 4.1, the value `JSON.stringify`
writes for `out` is `J(s)`. This is a proof by inspection, field by field, against `canonical`; it is the one
place where a slip is likely (a field added to `State` and not to the encoder), so it has three checks (section 5)
and the encoder sits next to `canonical` with a comment that binds them.

### 4.4 Equal encodings are equal states

From 4.1 to 4.3: `E(s1) = E(s2) ⇔ T(J(s1)) = T(J(s2)) ⇔ J(s1) ≡ J(s2) ⇔ K(s1) = K(s2)`. The map from stored keys to
stored records, `k ↦ T(JSON.parse(k))`, is a bijection onto the records, with inverse `b ↦ JSON.stringify(D(b))`.
The table answers "seen before?" with the id of a record whose bytes equal `E(s)`, if any (linear probing with no
deletion: a record is found from its hash's slot before the first empty slot, and rebuilding the table keeps that),
and the records are pairwise different (a record is only added when no equal one was found). So the table answers
exactly as `index` does on the keys.

### 4.5 The values present need no second pass

Claim: for a state `c` in canonical form (`c = J(s)`, as the loop decodes it), `canonical(c).values` is
`#1, …, #n`, where `n` is the number of opaque values renamed in `s`. Argument: in `c` the values are already the
names `#1` … `#n`, at the positions `canonical` put them, so the traversal of `c` meets `#i` first exactly where
the traversal of `s` named it `#i`, and names it `#i` again. Two places need care. The entries of a map or a set:
their sort key in `c` equals the sort key of the same entry in `s` (a value named so far has the same name; a value
not named yet is `#?` in both, since the first-occurrence order is the same), and `c` holds them in sorted order,
the sort is stable and its ties keep the order `c` has, so the traversal meets them in the same order. Ordered
values: in `c` they are `~0`, `~(ow+1)`, `~2(ow+1)`, …, distinct and in increasing order, so `orderedIn(c)` gives
them in that order and the renaming maps each to itself. Hence `n` from the look-up gives the same `present` as the
second `canonical` today. The prototype checked this at every expanded state of the 44 runs; the proof above is to
be written in full with the change.

### 4.6 The search visits the same states in the same order

The loop is the same program with the four replacements of 3.4. (1) gives the same answer as `index` (4.4), so
each successor gets a new id exactly when it does today, and ids are given in the same order. (2) gives a value
`≡ JSON.parse(states[id])` (4.1 to 4.3: `D(E(s)) ≡ J(s)`), as fresh, unshared objects as `JSON.parse` makes, with
the same prototype and keys in the same order; `expand` reads its state only through its value, so it yields the
same successors in the same order. (3) gives the same `present` (4.5), so the same choices. (4) gives the same
answers as comparing keys (4.4). By induction on the ids: the same states, with the same ids, parents and successor
numbers, the same state counts, the same first violation, and the same replay. The result is the same, byte for
byte.

### 4.7 What is proved and what is tested

4.1, 4.2 and 4.4 are general and short. 4.3 and 4.5 depend on the code of `canonical` and of the state; their
proofs are by inspection, to be written with the change, and are the obligations a reviewer should read closely.
The hash function, the table's growth policy and the chunk size affect only time and memory.

## 5. How it is checked

- **The regression gate**, at 0 differences: every program of the corpus, its verdict, state count and
  counterexample, byte for byte, with the default budget and with a small budget (so that the `inconclusive` path
  and the cut is reached at the same state). The prototype passed this on the 44 runs above.
- **A property test** (as `test/clone.ts` for the first part): random states, from random runs of the corpus
  programs and from random JSON data with the cases JSON treats apart (`-0`, `NaN`, `undefined` properties and
  slots, integer-like keys, `__proto__`, long and non-ASCII strings, integers at 31, 32, 2^31 and 2^53, fractions),
  checking `E(s) = T(JSON.parse(K(s)))`, `JSON.stringify(D(E(s))) = K(s)` and `D(E(s))` deep-equal to
  `JSON.parse(K(s))` with the same key order; and for pairs, `E(s1) = E(s2) ⇔ K(s1) = K(s2)`.
- **The table under collisions**: the same search with the hash forced to a constant (every look-up compares bytes
  with every stored record): same ids as the `Map`. The prototype passed this on the 44 runs.
- **A self-check mode** (an environment variable, for tests only): the search keeps the `Map` of keys beside the
  table and stops at the first decision that differs (membership, id, decoded text, `n`). The corpus runs with it in
  the test suite.
- **The benchmarks**: `scripts/bench-scale.ts` before and after, in the pull request.

## 6. What remains for the target

With C, 17,500 states per second at 114k states and 14,400 at 905k: about a sixth of the target. The profile with
C, self time: `expand` 18%, `copyJson` 15%, the encoder about 12%, `step` and its helpers about 20%, the table 3%,
`decode` 2%, garbage collection 3%. The time is now in the step function and in `expand`, not in the store:

- a step copies the whole state (`copyJson`) and the expansion allocates per choice (stacks of arrays, spread
  actions); a step that copies only what it changes (structural sharing) is the next measured candidate;
- the interpreter runs handlers from their syntax tree; running the generated code (as `viz gen` writes it, PO17)
  would remove most of `step`'s cost, with PO17's proof as its condition;
- the parallel search of item 10 (PO16) divides the rest by the cores, with a canonical order to keep PO18.

An estimate, not a measurement: one core may reach 30,000 to 40,000 states per second with the first two; 100,000
states per second at a million states likely needs the parallel search as well. Each is its own change, measured
first.

## 7. Decisions of the owner

1. Option C is the second part of item 11: the path without time first, the timed path next.
2. E and G (memory only) come right after C, each measured and with its own proof.
3. The self-check mode stays in the test suite permanently: the corpus runs with it in `npm test`, so a later
   change to the state or to `canonical` that the encoder misses fails a test.
