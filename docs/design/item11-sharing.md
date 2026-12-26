# Item 11, second part, option G: shared sub-records (draft, for review)

This document designs option G of `docs/design/item11-encoding.md` (section 2, "shared sub-structures, on top of
C"): the store of the 0.1 search without time keeps each field of a state, and each conversation, once, in an exact
table of its own, and a state's record holds their ids. The owner's decision 2 of that note: "E and G (memory
only) come right after C, each measured and with its own proof". G comes first and E after it (section 7).

Nothing here changes a verdict, a state count, a counterexample or the order of the search (PO18). Section 4 is
the argument, section 5 the checks. The notation is that of the encoding note: `K(s)` the canonical key,
`J(s) = JSON.parse(K(s))`, `T` the code of a JSON value, `D` its decoder, `E(s) = T(J(s))` (its 4.3).

## 1. What exists today (C)

Measured on `scripts/bench-scale.ts`'s program (`test/conformance/cases/faults`, faults 3, queues 4/3, 905,237
states; AMD Ryzen 7 3800X, Node 20.14, Windows 10), by a probe that reads the store after the search:

| Part | Bytes per state |
|---|---|
| arena (one record per state: `T(J(s))`) | 50.6 |
| seven per-state arrays of 32-bit numbers (chunk, offset, length, hash, `n`, `parent`, `how`), with their growth | 32.4 |
| the table of ids (at most half full) | 9.3 |
| the store in all (`store.bytes()`) | 92.7 |

Every token of that program is one byte (18 strings, 5 shapes, integers below 32): half the arena is structure
(array lengths, object shapes), half scalars. Two measurements decide the design:

- **States share their parts.** Over the 905,237 states, the field `v` takes 3 distinct values, `mv` 6, `ev` 8,
  `ci` 1,700, `co` 4,909, `last` 10, `fb` 46, `mon` 8, `goal` 1. Every state is a combination of a few small
  parts.
- **The part to share is the field, and in keyed programs also the conversation.** Section 2 measures the
  choices.

## 2. The choices, measured

A prototype (sub-records found by re-reading the record, one sub-table per field) and the implementation, with the
places to share selected by a temporary switch, measured by probes (not kept in the repository) run through `tsx`
against `packages/vizlang/src`.

**Where to share, on the corpus.** The 17 programs of `examples/`, `test/conformance/cases/` and `test/exactness/`
that the search without time checks, each at the default budget. The measure is bytes per state of the records,
plus the bytes of the sub-records, plus 24 bytes of index per sub-record (its four 32-bit numbers and its slots in
the table). These are small searches (15 to 8,321 states), where the index weighs more than at scale.

| Places | Sum over the 17 programs |
|---|---|
| none (C) | 810 |
| each field of the state | 685 |
| fields, and each conversation | **579** |
| fields, each conversation, and the two queues inside each conversation | 584 |
| fields, and each queue of `ci` and `co` | 627 |
| fields, each conversation, and the list of conversations of each port | 684 |

Sharing the fields alone is worse than C for keyed programs: their conversations are in one field, `cv`, which is
nearly as varied as the state. For example, test/conformance/cases/collections goes from 84.1 B with C to 93.5 B
with the fields shared, and to 46.5 B with each conversation shared too. Sharing the queues of `ci` and `co` costs
one more reference per queue in every record of `ci`/`co`, for sub-records that are small already.

**Keyed programs at scale.** Two corpus programs scaled up, with the properties that stop them early removed
(`keyed-max` with `max 3` on both ports and `dup 2`, 135,411 states; `collections` with `max 4` and its
collections widened to match, 313,984 states):

| Program | C | fields | fields, conversations | fields, conversations, their queues | fields, conversations, per-port lists |
|---|---|---|---|---|---|
| keyed-max scaled (135,411 states) | 105.6 | 111.6 | **49.2** | 49.2 | 45.6 |
| collections scaled (313,984 states) | 110.1 | 100.3 | **43.9** | 43.9 | 68.3 |

These are bytes per state: the arena, or the records plus the sub-records with 24 B of index each. The choice is
**each field of the state, and each conversation**. Sharing the queues of a conversation as well changes nothing.
Sharing the per-port list helps one program by 3.6 B and costs the other 24 B.

**The reference in a record.** A reference carries the number of its sub-table (section 3.1). At the top of a
state, the place of a field tells its sub-table, so the record holds just the id. With a tag before each field's id
the faults records were 18.0 B per state; without it, 10.0 B.

**The implementation, measured.** At 905,237 states (faults 3, queues 4/3), with a probe that reads the store after
the search:

| Part | C | G |
|---|---|---|
| state records | 50.6 | 10.9 |
| sub-tables (9 in use, 6,691 records) | 0 | 0.5 |
| per-id arrays of the table of states (chunk, offset, length, hash) and `n`, `parent`, `how`, with growth | 32.4 | 32.4 |
| table of states | 9.3 | 9.3 |
| **store (`store.bytes()`)** | **92.7 (83.9 MB)** | **53.8 (48.7 MB)**, -42% |

Two keyed programs scaled up:

| Program | C store | G store |
|---|---|---|
| keyed-max (135,411 states) | 178.1 | 124.4, -30% |
| collections (313,984 states) | 170.3 | 127.1, -25% |

These are bytes per state of `store.bytes()`. At those sizes the per-state arrays are at twice the states (they
double), which is why the store is larger per state than at 905k.

`scripts/bench-scale.ts` (`npx tsx scripts/bench-scale.ts --max-seconds 60`), on the same machine, alternating the
checker before this change (an export of release/0.2 at 964430e) and after, two rounds, one session:

| Size | States | Before, round 1 / 2 | After, round 1 / 2 |
|---|---|---|---|
| faults 1, queues 3/2 | 7,879 | 0.7 s, 41 MiB / 0.7 s, 40 MiB | 0.8 s, 40 MiB / 0.8 s, 40 MiB |
| faults 2, queues 3/2 | 72,055 | 6.6 s, 81 MiB / 6.6 s, 82 MiB | 6.7 s, 81 MiB / 6.8 s, 80 MiB |
| faults 2, queues 4/3 | 113,959 | 10.8 s, 78 MiB / 10.9 s, 77 MiB | 11.2 s, 78 MiB / 11.4 s, 77 MiB |
| faults 3, queues 4/3 | 905,237 | 103.2 s, 144 MiB / 102.4 s, 141 MiB | 107.8 s, 105 MiB / 108.5 s, 108 MiB |

At 905k: peak memory -26% (142.5 to 106.5 MiB on average), time +5.2% (102.8 to 108.2 s). Below about 100k states
the peak is the process and its garbage, and G changes nothing there.

**Time.** The extra time is in writing (ten look-ups per successor instead of one, each a hash and a comparison of
a few bytes) and in decoding (one indirection per field).

- **Not recovered.** Writing the references as the encoder goes (3.3) removed the prototype's second pass over each
  record. The prototype (fields only, re-reading the record) measured +5.5% on the same benchmark, and this is within
  the noise of that. Trying the expanded state's field first (3.3) made no measurable difference, nor did a faster
  path in the reader. Caching each shape's list of sub-tables made decoding 13% faster in isolation.
- **In isolation** (200,000 successors of the 114k search, then every stored state decoded 5 times): write and
  intern take 1.21 s against 1.12 s before, and decode 0.21 s against 0.16 s.

## 3. The design

### 3.1 The stored form

The code `T` of the encoding note is unchanged except that the one-byte strings are ids 0 to 127 (bytes 96 to 223)
instead of 0 to 159. The bytes 224 to 255 now start no token of `T`, and stand for a reference:

| First byte | Token |
|---|---|
| 224 to 255, then a varint | a reference: the value stored as record `id` (the varint) of sub-table 0 to 31 |

The stored form `S` of a value at a place:

- **A state.** The record of a state is the head of its object (the token of its shape), then, for each key of the
  shape in order, the varint id of that field's value in the sub-table of the key. The sub-table of key `TOP[i]`
  is sub-table `i`: `v` is 0, `mv` is 1, …, `px` is 17. A record that is not an object (a host's state: section
  3.5) is its code `T`.
- **A field's value.** It is stored in its sub-table as its code `T`, except that each conversation inside `cv` is
  written as its stored form.
- **A conversation.** If its code is longer than 2 bytes, it is stored once in sub-table 18 and written as a
  reference (byte 242, then the id). Otherwise it is written as its code: a reference is at least 2 bytes. Every
  conversation has an object head and at least five values, so in practice every one is shared.

Whether a place is shared depends only on the place (a field, a conversation) and on the value's bytes. The
stored form of a value is therefore a function of the value and of the sub-tables, and the sub-tables only grow
(section 4).

### 3.2 The exact tables

`ExactTable` is one class, used for the states and for each sub-table. It is the store of the encoding note
(its 3.3), made generic:

- an arena of chunks that never move, starting at 4 KiB and doubling up to 1 MiB (a string longer than a chunk
  gets a chunk of its own);
- per id, its place, length and hash (FNV-1a and a final mix), in columns (section 7.1);
- a table of ids with open addressing and linear probing, at most half full, rebuilt from the stored hashes when
  doubled.

`intern(bytes)` probes from the hash's slot to the first empty slot. At each id with the same hash it compares the
lengths and then every byte. It returns that id if they are equal, and otherwise stores the bytes under the next
id. Nothing is ever removed or changed, and no id is reused.

The store keeps `n`, `parent` and `how` per state beside its table of states, in columns too (section 7.1).

### 3.3 Writing a record

The encoder (`stateEncoder` in `keyed.ts`) writes as before, in one walk, with two more calls:

- **`mark()`** is called before a sharing place.
- **`field(t, a)`** (for a field of the state) or **`share(t, a)`** (for a conversation) is called after it.

Each interns the bytes written since the mark (they hold the references of the conversations inside, already
written) and replaces them in place by the id, or by the reference. So the record is written once and never re-read
(the prototype re-read each record to find its fields).
The calls take no part in the renaming: `rv` and `rid` are called on the same values in the same order as before.

**A first candidate.** Before looking a field up in its sub-table, `field` compares the bytes in full with the
field of the same key of the state last decoded: in a search, the state being expanded; with the self-check on, or
after a replay's decodes, another state. Which state it is changes nothing but the time: an id is returned only after
a full comparison either way.

### 3.4 Reading

One reader of the tokens, `head`, reads a token's first byte and what it announces (a varint, 8 bytes, or the id
of a reference). It is used by `decode` and by `expand`:

- **`decode(id)`** reads the record's head. For each key it reads the id, reads the value from that sub-table (a
  reference inside is followed the same way), and builds fresh plain objects and arrays, with an own `__proto__`
  defined as data, as before.
- **`expand(id)`** writes the code `T` of a stored form: each reference is replaced by the expansion of its
  sub-record. It is used by the self-check and the tests (section 5). Write it `X`.

### 3.5 What stays as it is

- **`n`, `parent`, `how`, the search loop** and the replay's comparison of encodings (`equals` on the stored form)
  are unchanged.
- **A host's own component** keeps its records as canonical's key text, one string token (section 3.7 of the
  encoding note). Such a record is not an object, so it is stored as that token and read as it.
- **The search with time** keeps its text keys (since then: `docs/design/item11-timed.md`).

## 4. PO18: the argument

Write `S(x)` for the stored form of a value at a place (3.1), and `id_t(b)` for the id that sub-table `t` gives to
the bytes `b`.

### 4.1 The sub-tables are exact

**Claim:** at any moment, `id_t(b) = id_t(b')` ⇔ `b = b'`, and an id names one string for the life of the table.

The argument is that of 4.4 of the encoding note, applied to each table:

- an id is returned only for a stored string whose length and every byte equal `b`;
- a new string gets a new id, and only when no equal string was found (linear probing with no deletion finds every
  stored string from its hash's slot before the first empty slot, and rebuilding keeps that);
- nothing stored is changed or removed.

So no two ids name equal strings, and equal strings get one id. The hash only skips comparisons. The first
candidate of 3.3 is a stored string compared in full, so it returns `id_t(b)` itself.

### 4.2 The stored form expands to the code

**Claim:** `X(S(x)) = T(x)` for every value `x` at a place, where `X` replaces each reference by the expansion of its
sub-record (and, for a state's record, each field id by the expansion of that field's record).

By induction on the nesting of the places:

- `S(x)` is `T(x)` in which the code `T(y)` of each shared inner value `y` has been replaced, in place, by a
  reference to the record `S(y)`. `T` writes a value's tokens one after the other, heads before their elements, so
  `T(y)` is a contiguous run of `T(x)`: it starts at the `mark` and ends at the `share`.
- By induction `X(S(y)) = T(y)`, so replacing the reference by `X(S(y))` gives `T(x)` back. Because 4.1 makes an id
  name one string, `X` is a function of the stored form.
- A state's record is `h(σ)` followed by the ids of `S(x_1) … S(x_k)` in the sub-tables of σ's keys, where `T(x)` is
  `h(σ) · T(x_1) ⋯ T(x_k)` (the definition of `T`). `X` reads `h(σ)`, and then each id in its key's sub-table: the
  same.

`X` can find the references because no token of `T` starts with 224 to 255 (3.1), so a reference is read as one,
never as part of a token. The reader `head` tells the kinds apart by the first byte.

### 4.3 Equal stored forms are equal states

From the encoding note: `E(s) = T(J(s))` (its 4.3), and `T(J(s1)) = T(J(s2))` ⇔ `K(s1) = K(s2)` (its 4.1, 4.2).
Then for two states written at any two moments of one search:

- **(⇐)** If `K(s1) = K(s2)`, the encoder writes the same `T` (4.3 of the encoding note). Its `mark`s and `share`s
  are at the same places, since they depend only on the place and on the bytes. Each sub-record gets the same id
  (4.1, and a string's id never changes once given). So `S(s1) = S(s2)`.
- **(⇒)** If `S(s1) = S(s2)`, then `T(J(s1)) = X(S(s1)) = X(S(s2)) = T(J(s2))` (4.2, `X` a function), so
  `K(s1) = K(s2)`.

So `S(s1) = S(s2)` ⇔ `K(s1) = K(s2)`. The table of states is an `ExactTable` over the stored forms, and so answers
"seen before?" exactly as the table of the encoding note does over `E(s)`, which answers as the `Map` of keys did
(its 4.4).

The same holds between a state written during the search and one written during the replay (`sameAs`): the
replay's encodings may add sub-records, which only adds ids.

**Ids in insertion order.** A sub-record's id depends on when it was first met, so the same state could have another
stored form in another run. Equality is only ever decided within one store, where a string's id never changes once
given. Two equal states therefore have equal stored forms whenever they are written, and the stored form of a
stored state never changes.

### 4.4 Decode equals D

`decode(id)` reads `S(s)`:

- the head `h(σ)`, then for each key the record of its id, read by `D`'s rules, where a reference is read as the
  value of its sub-record;
- so it builds the value `D(X(S(s)))`: following a reference reads the tokens of `X` at that point.

By 4.2 that is `D(T(J(s))) ≡ J(s)` (4.2 of the encoding note). It is built as fresh, unshared objects (nothing
decoded is cached), with the same key order and the same own `__proto__` as `D`. Section 4.6 of the encoding note
(the same states in the same order) therefore holds unchanged.

### 4.5 Lemma 4.5 is untouched

The count `n` is still the number `encode` returns, stored per state (4.3 of the encoding note: the calls of `rv`
are the same, and `mark`, `field` and `share` call none). The state the loop decodes is still `c ≡ J(s)` (4.4).
Lemma 4.5 of the encoding note is about `c` and `n` only, not about the bytes stored.

### 4.6 A host's records

A host's record is the string token of canonical's key text (3.7 of the encoding note). Its first byte is not an
object head, so the record is that code itself: no field is shared, and nothing changes from the encoding note. Its
self-check compares the expansion with the code of the key text.

### 4.7 What is proved and what is tested

**Short and general:** 4.1 (exact tables), 4.3 (the equivalence) and 4.4 (decode).

**By inspection of the code:**

- 4.2: the `mark` is before and the `share` after one complete value, and the record's fields are written in the
  shape's order;
- that `field` and `share` call no renaming.

These are the obligations a reviewer should read closely.

The self-check checks 4.2 at every new state of the corpus (section 5), and the property test checks it on the
corpus states and their changes.

## 5. How it is checked

- **The self-check** (`VIZ_SELFCHECK_ENCODING=1`, in `npm test` through `test/encode-corpus.ts`). Beside the
  decisions it already compares with the text keys (membership, id, decoded text, count of values, the values
  present, the replay), it adds:
  - **the expanded code:** for every new state, `X(S(s))` must equal `T` of the key's JSON value (of the key text,
    for a host's state), byte for byte.

  It runs on the 22 corpus programs at the default budget and at 500 states, with the hash normal and constant.
- **`test/encode.ts`** now also sends the states of the 17 corpus programs it collects (up to 4,000 each) and 1,000
  random changes of them per program through the store. The changes include `-0`, `NaN`, long strings, an own
  `__proto__`, integer-like keys and `undefined` slots. It runs once with the hash as it is and once with every
  hash equal (every look-up in every table then compares bytes with every record of that table), and checks:
  - **the table of states:** the same id exactly when the same key, and a new id, the next one, exactly when a new
    key;
  - **the stored state:** `decode(id)` is `J(s)` (the text `K(s)`, deep-equal, the same key order at every depth),
    `expand(id)` and `X` of the record written are `T(J(s))`, writing the state again `equals` its record, the
    record written decodes to `J(s)`;
  - **the pairs:** `S(s1) = S(s2)` exactly when `K(s1) = K(s2)`.

  653,028 checks.
- **An injected bug is caught:** Two bugs were put in by hand, one at a time, and each made both tests fail:

  - **`ExactTable.equals` ignoring the last byte** (two sub-records that differ only there would be one).
    `test/encode.ts` failed 205,371 checks, the first on guarded-release: a key already stored as id 1 was given a
    new id. `test/encode-corpus.ts` failed from the first program: the replay does not reproduce the violation, and
    the self-check stops at "decoded text". Its run did not finish within 300 s: a merged sub-record makes the
    search read a wrong value, and it went on with it.
  - **The first candidate of 3.3 taken on equal length, without comparing the bytes.** `test/encode.ts` failed
    239,981 checks, the first on guarded-release state 1 (`decode(id)` is not `J(s)`). `test/encode-corpus.ts`
    failed 82 of its 133 checks, the self-check stopping at "decoded text" or "membership".
- **The regression gate:** A comparison of the result of every program of the corpus (the 22 that the
  0.1 search checks, at the default budget and at `maxStates: 500`: 44 runs), between the checker before this change
  and after. Compared are the JSON text of the result, and for the 17 programs without time a SHA-256 of, for every
  id in order, the decoded state's text, its parent, its successor number and its count `n`. 0 differences. And
  `npm run check` passes.
- **The benchmarks:** section 2 and the measurements of section 2.

## 6. Risks

- **A place shared at one site and not another.** The encoder must call `mark` before and `field`/`share` after
  exactly one complete value. A slip (a `mark` after a head, a `share` that cuts a value) breaks 4.2. The
  self-check's expanded code catches it at the first state of any corpus program that reaches the place. `cv` is
  covered by eight programs of the corpus (order-lease, queue-worker, always, broker, collections, keyed-exchange,
  keyed-max, keyed-per); `ik` and `dd` by keyed-per and order-lease, `px` by externals, `tl` by htlc-deadline and
  timeline.
- **A field added to `State`** must be added to `TOP`, the encoder and `canonical`, as before. A field not given a
  sub-table makes `decode` stop with an internal error (`fieldOf`), not a wrong value.
- **Memory of small searches.** Each sub-table in use starts with about 1.5 KiB of arrays (four of 64 entries and a
  table of 128) and a 4 KiB chunk. A program with 19 sub-tables in use holds about 105 KiB more than C at any size,
  which is nothing next to the process.
- **Programs whose fields are all distinct.** Every field then costs its bytes plus about 24 B of index, more than
  C. No program of the corpus is like that once conversations are shared, but a program whose `v` changes with
  every state comes close for that field. E (section 7) does not have this cost.

## 7. After G

### 7.1 Slimmer per-id columns

After G, the per-id arrays and the table were most of the store. The arrays are now narrower, with the same values:

| Column | Before | Now |
|---|---|---|
| place of a string in the arena | chunk and offset, two `Uint32` | one `Uint32`: chunk × 2^20 + offset |
| length of a string | `Uint32` | `Uint8`; 255 means the length is in a map |
| hash | `Uint32` | `Uint32` |
| `n` of a state | `Uint32` | `Uint8`; 255 means the count is in a map |
| `how` of a state | `Uint32` | `Uint16`; 65,535 means the action is in a map |
| `parent` of a state | `Int32` | `Int32` |

The columns are kept in pages of 65,536 entries. The first page doubles from 64 entries up to that size; after it,
pages are added, so a column is never copied once past its first page and holds at most one page of slack. Before,
each array doubled, and held up to as many unused entries as used ones.

**What it proves.** These three facts give back, for every id, the values stored before, so `equals`, `intern`,
`chunk`, `start`, `length`, `count`, `parent` and `how` return what they returned. Nothing of section 4 changes:
equality is decided by the same bytes.

1. **The place.** `(c, o) ↦ c × 2^20 + o` is injective while `o < 2^20` and `c < 4,096`, so `chunk(id)` and
   `start(id)` return the chunk and offset stored.
   - **The offset:** a string opens a new chunk when it does not fit in the current one, or when the current one
     holds 2^20 bytes or more. That covers a full chunk, and a chunk that holds one string longer than a chunk. So
     every offset is below 2^20, also for an empty string. A test interns an empty string after each of those
     cases, and it fails without the second condition.
   - **The chunk:** more than 4,096 chunks is an internal error, about 4 GiB of state records. Before, there was no
     such limit.
2. **A column with an escape** returns the last value set at an id. A value below the escape is stored directly;
   otherwise the entry holds the escape and the map holds the value.
3. **A paged column.** Ids are set in order, 0, 1, 2 and so on. Page `i >>> 16`, slot `i & 65535` is a bijection
   onto the slots, and the first page's growth copies its entries before it is used again.

**Measured at 905,237 states** on the built checker, three alternated runs each (`scripts/bench-scale.ts`, after the
structural sharing of the step):

| | Before | After |
|---|---|---|
| store, bytes per state | 53.8 | 37.5 (-30%) |
| of which: the per-id columns of the table of states | 18.5 | 9.1 |
| of which: `n`, `parent`, `how` | 13.9 | 7.1 |
| peak memory | 71 to 80 MiB | 59 to 60 MiB (about -20%) |
| time | 36.2 s | 37.4 s (+3%) |

The time cost comes from the paged access. The result, the state count and the visit order are byte-identical on
every corpus program, under the default options, `maxStates 500` and `everyOrder`. A build with pages of 8 entries,
chunks of 4 KiB and low escapes runs every page, chunk and escape path, and also gives identical results.

### 7.2 What remains

- **E, a fixed layout per program: not planned.** On top of G and 7.1 it saves about 1 byte per state with an
  escape that can be built. The ceiling is about 10 bytes, and it needs the final size of each sub-table, which
  the types do not give. At 905k, the conversation queues reach 1,700 and 4,909 distinct values, sizes of the
  reachable set rather than of a type's domain. So E would need a layout proof for each kind of slot, and a new
  equality proof if records are re-encoded as tables grow, for a few percent of the store.
- **The table of ids** (9.3 bytes per state at 905k) and its stored hashes. Dropping the hash column, re-hashing on
  rebuild and comparing bytes on every probe gave 33.4 bytes per state for about 1% more time, in a single run.
  Not adopted.
- **The time path** keeps its text keys (3.5 of the encoding note; since then, `docs/design/item11-timed.md`).
