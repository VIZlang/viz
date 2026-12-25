# Item 11, second part: an exact compact encoding of states (draft, for review)

This document designs the second part of item 11 of `docs/design/0.2-design.md`, "speed of the explicit engines":
a compact encoding of the states of the 0.1 search (`exploreKeyed`, `packages/vizlang/src/check/keyed.ts`), so
that the checker keeps fewer bytes per state and spends less time per state. The target of item 11 is 100,000
states per second sustained at about 1,000,000 states. This part does not reach it alone (section 6 says what
remains).

Nothing here changes a verdict, a state count, a counterexample or the order of the search (PO18). Section 4 is
the argument, section 5 the checks.

**Status.** The code this note describes is added by pull request #38, not by the revision of this note alone:
`src/check/encode.ts`, the encoder `stateEncoder` and the change to `canonical` of section 3.6 in `keyed.ts`, the
self-check `VIZ_SELFCHECK_ENCODING`, and the tests `test/encode.ts` and `test/encode-corpus.ts`. Sections 3.6, 4.3,
4.5 and 5 refer to that code; the numbers of sections 2 and 5 were measured on it and on the prototype. Option G, now
on top of it, is designed in `docs/design/item11-sharing.md`: the store keeps each field and each conversation once,
and the one-byte strings of 3.1 are ids 0 to 127 (bytes 96 to 223), bytes 224 to 255 being references.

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

The implementation, measured at the same size: arena 50.6 bytes per state; seven per-state arrays of 32-bit numbers
(chunk, offset, length, hash, `n`, `parent`, `how`) 32.4 including their growth; the table 9.3: 92.7 bytes per state
in the store, 18 strings and 5 shapes interned. The search ran in 64.7 s (built checker, one process), with a peak
resident memory of 175 MiB. `scripts/bench-scale.ts` (through `tsx`, in a worker thread) on the same machine, before
and after, in one session:

| Size | States | Before | After |
|---|---|---|---|
| faults 1, queues 3/2 | 7,879 | 1.1 s, peak 42 MiB | 0.7 s, peak 40 MiB |
| faults 2, queues 3/2 | 72,055 | 10.3 s, peak 121 MiB | 6.7 s, peak 78 MiB |
| faults 2, queues 4/3 | 113,959 | 17.1 s, peak 151 MiB | 11.1 s, peak 78 MiB |
| faults 3, queues 4/3 | 905,237 | 163.8 s, peak 1,012 MiB | 105.6 s, peak 137 MiB |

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
| 96 to 223 | the string of id 0 to 127 (with option G; 224 to 255 are references, docs/design/item11-sharing.md) |

A string is interned: the store gives each distinct string an id once, in the order it first meets them, and
never changes or reuses it. A shape is the list of an object's keys in order, interned the same way. For each
value the encoder always takes the same form (the one-byte forms when they apply), so a value has exactly one
code. Numbers: `-0` and non-finite numbers do not occur in a JSON value (JSON text has none, section 4.1); the
encoder, which reads the state itself, writes them as `JSON.stringify` does (`-0` as 0, the others as null). An
integer `0 ≤ x < 32` is one byte, another integer of the 32-bit range is tag 3, any other number tag 4.

### 3.2 The encoder

`encode(s)` walks the state once and writes the code of the canonical form into a reused buffer. It renames as
`canonical` does, with the same `rv` and `rid` called on the same values in the same order (the order in which
`canonical` builds its copy, which is the order of the fields in the key), and writes each field's value as
`JSON.stringify` would write it: a property whose value is `undefined` is left out, an `undefined` in an array is
null. The fields are those of `canonical`, in its order: `v`, `mv`, `ev`, `ci`, `co`, `last`, `fb`, `mon`, `goal`,
then `cv`, `ik`, `now`/`tm`/`tc`, `dk`, `tl`, `dd`, `px` when present; `px` sorted by the JSON text of its renamed
entries, as now. The entries of a map or a set are sorted by the same sort key as now (their JSON text with the
names given so far, `#?` for a value not named yet), then encoded in that order.

In the code, `stateEncoder` sits right after `canonical` in `keyed.ts`, with a comment that binds them, and the two
share the sort of the entries (`sortEntries`) and of the memo (`byText`). The shapes of the state, of a message, of a
conversation and of a record of a `dedup` port are looked up once per set of keys present (a bit mask); the shape
of `v` and of any other object goes through a trie of keys, one map look-up per key, with no allocation once the
shape is known. The ranks of the ordered values (`orderedIn`, a walk of the whole state) are computed when the
encoder first needs one, so a program without ordered values never walks for them. The encoder also returns `n`,
the number of opaque values it renamed. The token writer and `decode` are in `encode.ts`.

### 3.3 The store

- An arena of bytes, in chunks of 1 MiB so that growing never copies; a record never crosses a chunk (a record
  longer than a chunk gets a chunk of its own).
- Per state, in typed arrays of 32-bit numbers that grow by doubling: the chunk and the offset of its record, its
  length, a 32-bit hash of its bytes (FNV-1a and a final mix), its count `n`, `parent`, `how`.
- A table of state ids, open addressing with linear probing, at most half full, doubled and rebuilt from the
  stored hashes when it would be fuller. A look-up probes from the hash's slot until an empty slot; at each id
  whose stored hash and length equal the new record's, it compares the bytes, all of them. Only equal bytes find
  a state. The hash only skips comparisons; a collision costs a comparison, never a merge.
- No deletion, so a stored record is never moved or changed.

There is no limit at 2^24 states (today's `Map` has one), nor at 4 GiB of arena (a record's place is its chunk and
its offset in it); the ids are 32-bit (the table holds `id + 1` in an `Int32Array`).

### 3.4 The search

The loop is the same with four replacements:

1. "seen before?" and "add" are one look-up in the table, in place of `index.has` and `index.set`; a new state gets
   the next id, as now, and its `parent` and `how` go into the store's arrays.
2. The state to expand is `decode(id)`, in place of `JSON.parse(states[id])`: it reads the record and builds fresh
   plain arrays and objects, with keys in the shape's order (an own `__proto__` key made as `JSON.parse` makes it).
3. The values present are `#1` … `#n`, with `n` stored at the state's look-up, in place of a second `canonical`
   (lemma 4.5).
4. The replay of a counterexample compares the encoding of each replayed state with the stored record, in place of
   comparing key texts.

`canonical` stays for a host's component (3.7), for the parallel search's check that a worker has the same first state, for
the self-check, and for the replay, which needs the original values in order (`values`), not the key. (When this was
written it also gave the time path its keys and `opts.discrete` its texts. Since then the time path has records of its own,
docs/design/item11-timed.md, and `opts.discrete` gets the text of the decoded record.)

### 3.5 What stays as it is, for now

With time (`timed`), states keep their text keys and bodies. The same encoder applies to the discrete part and the
zone's own encoding is already compact, so the timed path is the next step, with its own measurement; it is not in
this change. (Since then: `docs/design/item11-timed.md`, which stores the discrete part of a state with time as this note
stores a state.) Timelines (F6b) go through the path without time and are covered: their zones are data in `tl`.

### 3.6 A key `__proto__`

In JavaScript, an assignment to the key `__proto__` sets the object's prototype instead of a property. Today
`canonical` copies the variables with `v[k] = …`, so an own variable `__proto__` is left out of the key: two states
that differ only in it (values `1` and `2`) get one key and are taken for one state, and a variable of that name
also reads wrong in the interpreter.

The change (owner's decision 4) has two parts. The language refuses a variable named `__proto__` (a type error with
its own code, in its own pull request), so no program of the language makes one. A host's own component (a
`ComponentImpl`) can still put an own key `__proto__` in the state it builds; with #38, `canonical` defines it as an
own data property of its copy, as `JSON.parse` does, so it is in the key, and the encoder writes it as any other
key. Section 4 is about this `canonical`: `K(s)` is its key. For a host-built state with such a key, the key changes
from today's (the two states above become two, which they are); no verdict of a program the language accepts
changes.

### 3.7 A host's own component

The one-walk encoder of 4.3 and lemma 4.5 hold for states whose values are JSON values. The states of a program of
the language are: what enters a variable or a message passes `checkValue`, and the checker chooses the rest itself.
A host's own component (any `ComponentImpl` the interpreter did not construct itself as `new DslComponent(…)`: a
subclass, an object given `DslComponent.prototype`, an instance whose `init` or `run` was replaced; the interpreter
records its own in a `WeakSet`, which no Proxy can intercept) may put in its variables a value that JSON writes another way: a `Date`, a boxed value, a class, a
`toJSON` (which may read its key, have a side effect, or name an opaque value that `rv` never sees), a Proxy (whose
text may list integer keys in an order `JSON.parse` does not keep). For such a component the store keeps canonical's
key text `K(s)` itself, as one string record: two states are one exactly when their texts are equal, as with the
text keys, and each `toJSON` is called once, by that text, with its key. The state to expand is that text read back,
and the values present come from `canonical` of it, as before, instead of the stored count. Its states are the same
states, in the same order, as with the text keys; `test/encode.ts` runs twelve such components under the self-check,
which reuses the text the record was made from. So is it with
time (`docs/design/item11-timed.md`), and nothing of a host's component is inspected.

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

(The encoder and `canonical` as #38 has them.)

Claim: `E(s) = T(J(s))` for every state `s`, and the `n` that `encode` returns is `canonical(s).values.length`. The
proof is by inspection of `canonical` and `stateEncoder` (`keyed.ts`) and of `json` (`encode.ts`), in three steps.

**(a) `json` writes the JSON round trip.** Let `x` be any value a state holds: null, a boolean, a number, a string,
an array or a plain object of those, with `undefined` (or a function) possibly as a property or an element; and let
`x` not be `undefined` itself. Then `json(x)` writes `T(JSON.parse(JSON.stringify(x)))`, and `json(x, f)`, with `f`
a function on strings, writes `T(JSON.parse(JSON.stringify(x), r))` where the reviver `r` maps each string `y` to
`f(y)` and leaves every other value as it is; the calls of `f` are on the same strings in the same order. By
induction on `x`:

- null and booleans: the same token on both sides.
- a number: if finite, its JSON text is the shortest text that reads back as it, so the round trip gives the same
  number, except `-0`, written `0`; `num` writes the token of the number, with `x === 0` (true of `-0`) as 0. If not
  finite, JSON writes null, and `num` writes null.
- a string: JSON escapes and unescapes it one to one (a lone surrogate included), so the round trip gives the same
  string, and `str` writes its id. With `f`: the reviver gives `f(y)`, and `json` writes `f(y)` (a string in every
  use below).
- an array of length `n`: JSON writes `n` elements, `null` for an `undefined` or a function; `json` writes the head
  of `n` elements, then each element by `json`, whose case for `undefined` and functions writes null.
- an object: JSON writes the keys of `Object.keys(x)` in that order, leaving out those whose value is `undefined` or
  a function (`omitted`); by 4.1 `JSON.parse` makes an object with those keys in that order. `json` walks the trie
  with the same keys, in the same order, skipping the same ones, and writes the shape of that list, then each value
  by `json`, in that order.
- the reviver: `JSON.parse` calls it on every value, children before their holder, elements and properties in the
  order of the text; only strings change and only strings call `f`, so `f` is called on the strings in the order of
  the text. `json` calls `f` on the strings in the same order (it writes the text's order, depth first).

**(b) The same renaming.** `canonical` builds `out` in the order of its keys: `v`, then the object literal (`mv`,
`ev`, `ci`, `co`, `last`, `fb`, `mon`, `goal`, each property evaluated in order), then the `if`s in the order of the
source (`cv`, `ik`, `now`/`tm`/`tc`, `dk`, `tl`, `dd`, `px`), each adding its key at the end. So `canonical` calls `rv`
and `rid` in the order of the text of `out`. The encoder writes the same keys in the same order and calls `rv` and
`rid` on the same values in the same order (table below). By induction on the calls, `vmap` and `imap` are the same
after each call on both sides, so each call returns the same name. A call of `rv` on a value that is not a string
starting with `#` has no effect, and neither do the ordered ranks: `omap` is a function of `s` alone (`orderedIn`
only reads `s`, and neither side changes `s`), so the encoder's map, made at its first use, equals `canonical`'s.

**(c) Field by field.** A key is written when JSON writes it: the encoder decides it from the value before
renaming, which is the same test, since `rv` maps `undefined` and functions to themselves and a string to a string.
"JSON value" below means: written by `json`, so by (a) as the token of the value JSON writes.

| Key of `out` | `canonical` | When present | `stateEncoder` |
|---|---|---|---|
| (the state) | `out` | always | `obj(top(bits))`: the shape of the keys present, by their bits, in the order of the column |
| `v` | for each `[k, x]` of `Object.entries(s.v)`: `v[k] = rv(x)`, or for a map or a set `sortEntries(x, vmap, omap)` then `JSON.parse(JSON.stringify(e), rv)` for each entry | always | the shape of the keys `k` of `Object.keys(s.v)` (the same keys, the same order) that JSON writes; then for each, `json(rv(x))`, or `sortEntries(x, vmap, ord)` and `json(e, rv)` for each entry, which is the same by (a) and (b) (an `undefined` entry: `canonical` throws in `JSON.parse`, the encoder throws) |
| `v.__proto__` | `rv(x)` (or the renaming of the entries), then an own data property `__proto__`, as `JSON.parse` makes it (section 3.6) | only in a state a host's own component builds: the language refuses the name | the same calls, written as any other key |
| `mv`, `ev`, `fb`, `goal` | `s.mv`, … as they are | when not `omitted` | JSON value |
| `ci`, `co` | `s.ci.map((q) => q.map(rm))` | always | `queues`: the head, then for each queue the head and `rm` of each message |
| `last` | `s.last.map(rm)` | always | `list`: the head, then `rm` of each |
| (a message) `rm(m)` | null for no message; else `{ m: m.m, a: m.a.map(rv), d: 1 if m.d, id: rid(m.id) if defined }` | | null; else the shape of the keys present (`m` unless `omitted`, `a`, `d`, `id`), `m.m` as a JSON value, the head of `a` and `json(rv(y))` for each element (an element `undefined`: no call has an effect, null), `num(1)`, `num(rid(m.id))` |
| `mon` | `typeof m === "number" ? m : m.map(rv)` | always | the head; `num(m)`, or the head and `json(rv(y))` for each |
| `cv` | `s.cv.map((cs) => cs.map(…))`: `{ k: rv(c.k), o, mv, ev, ci: c.ci.map(rm), co: c.co.map(rm), last: rm(c.last), te if defined, rd: rm(c.rd) if c.rd, nk if defined }` | `s.cv` truthy | the heads, then for each conversation the shape of the keys present, `json(rv(c.k))`, `o`, `mv`, `ev` as JSON values, `list(c.ci)`, `list(c.co)`, `rm(c.last)`, `te` as a JSON value, `rm(c.rd)`, `nk` as a JSON value |
| `ik` | `rv(s.ik)` | `s.ik` defined and not `omitted` | `json(rv(s.ik))` |
| `now`, `tm`, `tc` | as they are | `s.now` defined; each when not `omitted` | JSON values |
| `dk`, `tl` | as they are | truthy | JSON values |
| `dd` | `{ p, k: rv(r.k), id: rid(r.id), r: r.r.map(rm) }` | `s.dd` truthy | the head; the shape of the keys present (`id` and `r` always: `rid` returns a number), `p` as a JSON value, `json(rv(r.k))`, `num(rid(r.id))`, `list(r.r)` |
| `px` | `s.px.map((m) => ({ n, a: m.a.map(rv), r })).sort(byText)` | `s.px` truthy | the same expression, then the head and `json(x)` of each entry |

So the bytes are, key by key, the tokens of the value that `JSON.stringify(out)` writes, with the shape of `out` and
of each object in it; by (a) and 4.1, that is `T(JSON.parse(K(s))) = T(J(s))`. And `n` is `vmap.size`, which is
`canonical(s).values.length` (`values` is `[...vmap.keys()]`), by (b).

The one place where a slip is likely is a field added to `State` or to `canonical` and not to the encoder. The two
sit together with a comment that binds them, and three checks catch a miss (section 5).

### 4.4 Equal encodings are equal states

From 4.1 to 4.3: `E(s1) = E(s2) ⇔ T(J(s1)) = T(J(s2)) ⇔ J(s1) ≡ J(s2) ⇔ K(s1) = K(s2)`. The map from stored keys to
stored records, `k ↦ T(JSON.parse(k))`, is a bijection onto the records, with inverse `b ↦ JSON.stringify(D(b))`.
The table answers "seen before?" with the id of a record whose bytes equal `E(s)`, if any (linear probing with no
deletion: a record is found from its hash's slot before the first empty slot, and rebuilding the table keeps that),
and the records are pairwise different (a record is only added when no equal one was found). So the table answers
exactly as `index` does on the keys.

### 4.5 The values present need no second pass

Claim: for a state `s` the search stores (a successor of a step), with `c = J(s)` (the state the loop decodes) and
`n` the count `encode(s)` returns (4.3: the number of opaque values `canonical` names in `s`),
`canonical(c).values` holds `#1, …, #n`, each once; and in this order when the memo `px` alone holds at most one value of `s`.
(The first version of this lemma claimed the order without that condition, from a fact (P2) that is false. What the order
decides is below.) One fact about such states, kept by the step function:

- (P1) every opaque value (a string starting with `#`) and every ordered value (starting with `~`) of `s` is at a
  place where `canonical` calls `rv`: a variable, an entry of a map or a set, an argument of a message, a key, a
  monitor, the memo. The other places hold protocol states, message names, numbers and the clocks' handles.

Not a fact: (P2), that every opaque value of the memo is also elsewhere in `s`. `forget` (`step.ts`) drops an entry once an
argument is nowhere else, but `tidy` calls it before it closes conversations: an entry whose value the key or the last message
of a conversation still held stays for one state more, in which only the memo holds the value. (`forget` cannot come after
without a change of results: the entry would go one step earlier, two states would be one, and state counts would change;
a random program with time, `forgotten 77`, goes from 1,196 states to 1,175.)

Proof. Let `a_1, …, a_m` be the values `canonical(s)` passes to `rv`, in order, and `b_i = rv(a_i)` the values it
writes in their places. The renaming gives the names in the order of first occurrence: the `j`-th distinct string
starting with `#` among the `a_i` is named `#j`.

1. **`canonical(c)` passes `b_1, …, b_m` to `rv`, in that order.** `c` has the keys of `out` in the same order, so
   the traversal of `c` visits the same places in the same order, and at the place of `a_i` it finds `b_i` (4.3).
   Where `a_i` was `undefined` (a key left out), `c` has no key and the traversal passes `undefined`: no effect on
   either side. Three places need care:
   - **the entries of a map or a set.** Suppose (induction) that before the collection both traversals have named
     the same values, `#1 … #k` in `s`'s run and the names `#1 … #k` themselves in `c`'s (step 2). An entry of `c` is
     the JSON value of an entry of `s` with its strings renamed, so their sort keys are equal: an opaque value
     named so far in `s` has its name in both; a value not named yet in `s` is named later, `#j` with `j > k`, which
     `c`'s run has not named yet either, so `#?` in both; an ordered value has its rank in `s` and in `c` the rank
     itself, which `c`'s `omap` maps to itself (step 3); the rest is the same text (a JSON value and its round trip
     write the same text, with the replacer applied the same way). `c` holds the entries in the sorted order, ties
     in `s`'s order; `sortEntries` on `c` sorts by the same keys with ties in `c`'s order, which keeps it. So `c`'s
     run renames the entries in the same order, each in the order of its text: `b`'s in the order of `a`'s.
   - **the memo.** `canonical(s)` calls `rv` on the arguments before sorting, `canonical(c)` on the sorted entries:
     another order. A value that is elsewhere in `s` is named before `px` in both runs, so its calls only return the name
     given. Say `m` values are in the memo alone: they are the last named in both runs, `#n-m+1 … #n`. With `m` at most 1
     the order does not matter. With `m` of 2 or more the two runs may meet them in another order: step 2 then holds for
     the set of these names, and not for each of them.
   - **`v.__proto__`** (a host-built state only, section 3.6): an own key in `s`, kept as data in `c`, so the same
     place in the order of the keys of `v`, renamed like any variable.
2. **`c`'s run names each `#j` `#j`.** In the sequence `b`, the first occurrence of `#j` is at the first occurrence
   of the value of `s` named `#j`, so the distinct strings starting with `#` among the `b_i` are `#1, …, #n` in this
   order of first occurrence (every `b_i` that starts with `#` is a name, since `rv` names every such `a_i`; and
   every name `#j` is some `b_i`). The renaming of `c` gives the `j`-th the name `#j`.
3. **The ordered values of `c` map to themselves.** By (P1) the strings starting with `~` in `c` are exactly the
   ranks `~0, ~(ow+1), ~2(ow+1), …`, one per distinct ordered value of `s`: each ordered value of `s` is at an `rv`
   place and is written as its rank there, and no other place holds one. They are distinct and `compare` orders them
   as numbers, so `orderedIn(c)` lists them in that order, and `omap` of `c` maps the `r`-th, `~r(ow+1)`, to
   `~r(ow+1)`. So `rv` in `c`'s run returns every ordered value as it is, and nothing in `c`'s run depends on the
   ranks of `s`.

Hence `canonical(c).values`, the strings named in order, is `#1, …, #n` when the memo alone holds at most one value, and else
the same names with the last `m` in some order. In particular `n` depends on `K(s)` only:
two states with one key give the same `n`, so the `n` stored with the first is right for both.

**What the order decides.** The search without time takes `#1, …, #n` for the choices of a message, so in a state with two
values in the memo alone it lists the successors in another order than `canonical(c).values` would give. The successors are the
same ones, so the states and the verdict are, and the order is fixed; the replay takes the values of its own state in the order
of `canonical`, whose k-th is the one named `#k` in `c`, so the k-th successor is the same in both. The names of the next
state are another matter: section 3.4 of docs/design/item11-timed.md.

(P1) is a fact about the step function, not checked by the type of `State`; the self-check (section 5)
compares `canonical(c).values` with `#1 … #n`, as sets, at every expanded state of the corpus, and the property test in this
order at every state it draws, including states with an own key `__proto__` (section 3.6).

### 4.6 The search visits the same states in the same order

The loop is the same program with the four replacements of 3.4. (1) gives the same answer as `index` (4.4), so
each successor gets a new id exactly when it does today, and ids are given in the same order. (2) gives a value
`≡ JSON.parse(states[id])` (4.1 to 4.3: `D(E(s)) ≡ J(s)`), as fresh, unshared objects as `JSON.parse` makes, with
the same prototype and keys in the same order; `expand` reads its state only through its value, so it yields the
same successors in the same order. (3) gives the same `present` (4.5), so the same choices (where the memo alone holds two
values or more, the same choices in another order, and then the ids of the states, and with them the first violation found, may
be others than before this change; the states reached and the verdict are the same). (4) gives the same
answers as comparing keys (4.4). By induction on the ids: the same states, with the same ids, parents and successor
numbers, the same state counts, the same first violation, and the same replay. The result is the same, byte for
byte.

### 4.7 What is proved and what is tested

4.1, 4.2 and 4.4 are general and short. 4.3 and 4.5 depend on the code of `canonical`, of the encoder and of the
step function; their proofs above are by inspection, and are the obligations a reviewer should read closely. 4.5
rests on one fact about the step function, (P1), which the self-check tests at every expanded state of
the corpus. The hash function, the table's growth policy and the chunk size affect only time and memory.

## 5. How it is checked

(The tests and the self-check below are added by #38.)

- **The regression gate**, at 0 differences: every program of the corpus, its verdict, state count and
  counterexample, byte for byte, with the default budget and with a small budget (so that the `inconclusive` path
  and the cut is reached at the same state). The prototype passed this on the 44 runs above, and so did the
  implementation, against the checker before it.
- **A property test**, `test/encode.ts` (as `test/clone.ts` for the first part): 20,000 random JSON values with the
  cases JSON treats apart (`-0`, `NaN`, infinities, `undefined` properties and slots, functions, integer-like keys,
  `__proto__`, long and non-ASCII strings, lone surrogates, integers at 31, 32, 2^31 and 2^53, fractions), checking
  that `json` writes the JSON round trip (4.3 (a)) and `D(T(y))` is `y` with the same key order; 20,000 pairs from a
  small domain, `T(y1) = T(y2) ⇔` equal texts; and the states the search meets in the 17 corpus programs without time
  (up to 4,000 each, budget 1,000), as they are and with 1,000 random changes each (`-0`, `NaN`, long strings,
  collections reversed, records with `__proto__` and integer-like keys, `undefined` slots in messages, and so on),
  checking `E(s) = T(JSON.parse(K(s)))`, `JSON.stringify(D(E(s))) = K(s)`, `D(E(s))` deep-equal to
  `JSON.parse(K(s))` with the same key order, `n` against `canonical`, lemma 4.5 on `D(E(s))`, and for pairs,
  `E(s1) = E(s2) ⇔ K(s1) = K(s2)`.
- **The table under collisions**: the same search with the hash forced to a constant (`encodingHooks.constantHash`;
  every look-up compares bytes with every stored record), with the self-check on: same ids as the `Map`, and the
  same result.
- **A self-check mode** (`VIZ_SELFCHECK_ENCODING=1`, for tests): the search keeps the `Map` of keys beside the
  store and stops with an internal error at the first decision that differs: membership, id, decoded text, `n`,
  the values present at expansion (4.5), and each comparison of the replay. `test/encode-corpus.ts`, in `npm test`,
  runs the 22 programs of the corpus (17 without time, which use the store) without and with it, and with it and the
  constant hash, at the default budget and at 500 states (132 runs): the same result each time.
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

Since then: the structural sharing of the step (CHANGELOG), the parallel search (`docs/design/item11-parallel.md`) and
the changes of `docs/design/item11-target.md`, which brings one core to about 33,600 states per second at 905,237
states and the parallel search with 8 workers past the target (107,800 at 905,237 states, 100,700 over 11.9 million).

## 7. Decisions of the owner

1. Option C is the second part of item 11: the path without time first, the timed path next.
2. E and G (memory only) come right after C, each measured and with its own proof.
3. The self-check mode stays in the test suite permanently: the corpus runs with it in `npm test`, so a later
   change to the state or to `canonical` that the encoder misses fails a test.
4. A variable named `__proto__` is refused by the language, and `canonical` keeps an own key `__proto__` of a
   host-built state as data (section 3.6).
