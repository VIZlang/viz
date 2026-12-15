# PO16: the parallel search without time (for review)

This note designs the parallel search of the 0.1 search without time (`exploreKeyed` in
`packages/vizlang/src/check/keyed.ts`, with the store of `docs/design/item11-encoding.md` and
`docs/design/item11-sharing.md`). It is in `src/check/par.ts` and `src/check/par-worker.ts`, and it is off by
default: `check(service, component, { workers: N })` (or `exploreKeyed(…, { workers: N, sources })`) turns it on, and
so does `viz check --workers N` on the command line (N from 1 to 64; there 1 is the serial search, and N of 2 or more
gives `check` the option `workers: N`). `check` stays synchronous: it blocks its caller as the serial search does
(section 7.1).

Nothing here changes a verdict, a state count, a counterexample or the store (PO18): the parallel search gives the
serial result byte for byte, and builds the same store, every table in the same order. Section 4 is the argument,
section 5 the checks, section 6 the measurements. The notation is that of the sharing note: `S(x)` the stored form of
a value at a place, `T` the code, `id_t(b)` the id that sub-table `t` gives to the bytes `b`.

## 1. When it is on

It is on when `workers` is 1 or more and the workers can build the program (`sources`, the texts of the service and
the component; `check` fills them). It is off, and the search is the serial loop, in these cases:

- **with time:** the zones' inclusion (D3) depends on the order in which states are stored, and needs its own
  argument;
- **a host's own component:** the workers build the program from its texts, which a host's component is not;
- **the tests' hooks of the encoding:** the self-check (`VIZ_SELFCHECK_ENCODING=1`) and `encodingHooks.observe`.

The program that is not in the 0.1 search (no `newForms`) is checked by the 0.x explorer, which has no parallel form.

## 2. The design: an ordered pipeline

**Main** (the calling thread) keeps the one store. **Workers** (`worker_threads`) expand chunks of consecutive state
ids that are already stored. For each state of its chunk, a worker:

1. decodes the stored record (main sends the record's bytes),
2. runs the same expansion as the serial loop (`expand`, with the same values present and fresh),
3. writes the stored form of each successor with the same encoder (`stateEncoder`), into its own buffer,
4. records what the serial step reads from the expansion: the goals the state reaches, the F6 limit, the failure
   (its kind and property), the cut of D6.

Main merges the chunks **strictly in id order**. For each state it does what `stepSerial` does with an expansion:
it marks the goals, returns the F6 limit, then interns each successor in order (`transitions`, the budget's `over`
rule), keeps the first cut, and on a failure calls `violation(id, f, before)`, which replays on main exactly as the
serial loop does. A result ends the search; chunks still in flight are dropped, and their answers never waited for (section 7.2).

- A frontier of fewer than 64 states with nothing in flight is expanded on main (`stepSerial`).
- Chunks are 16 to 512 states; at most two chunks per worker are in flight.
- Main waits with `Atomics.wait` on a counter that the worker bumps after each answer, then
  `receiveMessageOnPort`. So `exploreKeyed` stays a synchronous function (section 7.1).

**What crosses threads.**

- Once per search, main to each worker it gives a chunk, just before its first chunk (a worker given no chunk gets
  nothing): the texts of the program, the options the expansion reads (`maxStates`,
  `everyOrder`, `noSplit`), and two keys the worker compares with its own: the canonical key of the initial state, and
  the program's key (`programKey`: the SHA-256 of the typechecked service and component, every field, positions
  included; about 0.1 to 0.4 ms on the corpus). A worker whose texts give another typechecked program or another
  initial state refuses them, and the search goes on serially. The keys check the texts against the program main
  checks, not the converse: they are a guard, and the contract is that `sources` are the texts the service and the
  component were built from. `check` always fills them from its own two arguments (it never takes a caller's
  `sources`), and the command line goes through `check`; a library caller of `exploreKeyed` that passes `workers` and
  `sources` itself must keep that contract. Texts that differ only where the typechecked program keeps nothing
  (comments, trailing spaces) build the same program, which is all the workers need; texts that build the same
  program at other positions are refused, which costs only the parallelism.
- Per chunk, main to the worker: the records' bytes and counts `n`, what main's tables gained since that worker's
  last chunk (the new strings, the new shapes (their keys), and per sub-table its new records' bytes), and the bounds
  of the answer (section 7.5).
- Per chunk, the worker to main: the successors' records, their counts `n`, per record whether it is clean
  (section 3) and if so its hash, the per-state outcomes, and the worker's tentative entries: its new strings, shapes
  and sub-records, in id order.

## 3. The tables: tentative ids

A stored form names entries of four kinds of tables, each giving ids in the order of first `get-or-create`:

| Table | Called by the encoder | Named in a record by |
|---|---|---|
| strings | `str(s)` at a string token | a string token (byte 96 to 223, or 5 and a varint) |
| shapes | `shape(keys)` / `shapeId()` at an object's head | an object's head (64 to 95, or 7 and a varint) |
| sub-table `t` of a field (0 to 17) | `field(t, a)` after the field's value | the varint of that field in a state's record |
| sub-table 18 (conversations) | `share(18, a)` after a conversation | a reference (242 and a varint) |
| the states | `intern` after the record | (the state's id) |

**The replica.** Each worker keeps a copy of the first three kinds, as main's tables were when its chunk was sent:
main sends what they gained since that worker's last chunk, and the worker adopts it in id order, so each entry has
the id it has in main (the tables are exact, and main's entries are distinct, so each adopted entry gets the next
id: the worker checks it). The worker then marks a checkpoint. Call `B` the sizes at the checkpoint: `B_str`,
`B_shape`, and `B_t` per sub-table.

**Tentative ids.** While it expands its chunk, the worker's encoder calls the same `get-or-create` on its replica.
An entry not in the replica gets the next id of the replica, at or above `B`: a tentative id. Before its next chunk,
the worker takes every tentative entry back (`rollback`): strings and shapes from their maps and the trie, sub-records
from their tables of ids. A sub-record is taken out of the open-addressing table in the reverse order of its
insertion: with linear probing and no deletion, an entry's probe path holds only entries inserted before it (a
rebuild reinserts in id order, which keeps that), so the slot of the last entry is on no other path, and emptying it
loses no look-up. The encoder's cache of shape ids, and the store's cache of sub-tables by shape, are dropped when a
shape is taken back (`epoch`).

**Which ids of a record can be tentative.**

- In a state's record: its head (the shape of the state's object) and each field's id.
- In a field's or a conversation's record: a string token, an object's head, a reference to a conversation.
- An id below `B` is never tentative, and it names the same entry as in main. And a record below `B` (a field or a
  conversation adopted from main) names only ids below `B`: main stored it after every entry it names.

So a successor's record is **clean** (it names no tentative id, at any depth) exactly when its head is below
`B_shape` and each field id is below `B_t`. A clean record is already main's bytes; the worker sends its hash with
it (`recordHash`, the same function), and main interns it as it is.

**The rewrite (`transcode`).** Main rewrites a record that is not clean, at merge time, into its own buffer:

- a token whose id is below `B` is copied as it is;
- a tentative string is written with `str(s)`, main's own `get-or-create`, with the worker's string;
- a tentative shape is written with `obj(shape(keys))`;
- a tentative field id: main writes the worker's sub-record, rewritten the same way (inner references first), then
  calls `field(t, a)`, which interns it and puts its id in its place;
- a tentative reference: main writes the worker's conversation, rewritten, then calls `share(18, a)`;
- a sub-record already rewritten while merging this chunk gets its id again from a memo.

Then main interns the state's record (`intern`), as the serial loop does.

## 4. PO18: the argument

**Assumption (D): the expansion is deterministic.** `expand` (and so `Semantics.step` and the component's handlers),
given the program, the options it reads and an equal state (the same JSON value, decoded the same way), produces the
same successors in the same order, with the same failure, cut and goals, in any thread and at any time. Nothing in it
reads a clock, a random source, a thread id, or state that one expansion leaves for the next. This is a **review
obligation** on every change to `step.ts`, `keyed.ts`'s `expand` and the interpreter: a change that breaks it breaks
the parallel search, and the test of section 5 (which runs the corpus under a stress chunking) is the check that
catches what review misses. The encoder's caches (the shape ids per kind of object, the first candidate of `field`)
change only time, never an id (the sharing note, 3.3; section 3 for the epoch).

**Invariant.** Write `M_i` for main's store and search variables (`count`, `transitions`, the goals reached,
`firstCut`) just before main finalizes state `i`, and `Σ_i` for the serial loop's just before `stepSerial(i)`.
Claim: `M_i = Σ_i` for every `i` the search reaches, the store compared entry by entry in every table. `M_0 = Σ_0`:
both stored the initial state with the same encoder. Assume `M_i = Σ_i`.

1. **The same state.** Main sent state `i`'s record and count `n` when the record was stored; records never change,
   and the record names only entries below `B` (the sizes at the chunk's dispatch, which are at least the sizes when
   the record was stored). The worker's replica holds those entries with the same ids, so `decode` gives the same
   value (4.4 of the sharing note), and the values present are `#1 … #n` as in the serial loop.
2. **The same expansion.** By (D), the worker's expansion gives the serial successors in the serial order, the same
   failure, cut, goals, and the same F6 limit (it reads `maxStates`, which the worker has). The serial loop's `stop`
   only trims F6b pieces once the budget is spent, after which nothing of the expansion is observed (the result is
   the budget's, which reads only `count`).
3. **The same bytes and the same calls.** Fix a successor `x`. The worker's encoder walks `x` exactly as the serial
   encoder would (the walk and the renaming do not read the tables), so the two write the same tokens, except that an
   id may differ, and that the `share` threshold (a conversation of 2 bytes or less is kept in place) compares a
   length that depends on the ids (see 6 below). The serial encoder's calls on the tables come in the order of the
   tokens: a string or a shape at its token (heads before elements); a sub-record where it ends, after the calls
   inside it; a state's head before its fields.
   - **A clean record.** Every entry it names, at any depth, is below `B`, so in `Σ_i` too, with the same ids (the
     replica is a prefix of main's tables, and main's tables are `Σ_i`'s by the invariant). The serial encoder's
     calls for `x` all find an entry and create none (an existing sub-record's strings, shapes and conversations
     exist: they were created before it). So the serial bytes are the worker's bytes, and the serial calls change no
     table.
   - **A record that is not clean.** `transcode` walks the worker's tokens in the same order, which is the encoder's
     order. At a token below `B`, the serial call would find the same entry and create nothing; `transcode` copies
     it and calls nothing. At a tentative token, `transcode` makes the serial call itself: `str`, `shape`, or (after
     writing the sub-record's tokens, rewritten by the same rule, by induction on the nesting) `field` or `share`,
     on the same arguments: the same string, the same keys, the same bytes. A memo hit stands for a call that would
     find what the first call stored, and change nothing. So `transcode` makes, on each table, the sequence of calls
     that create something in the serial encoder, in the same order, with the same arguments, on tables equal to the
     serial ones; it creates the same entries with the same ids, and writes the serial bytes.
   - Calls on different tables do not interact (each table's ids depend only on the calls on that table), so it is
     enough that each table sees the same sequence of creating calls.
4. **The same ids and counts.** The record interned has the serial bytes and count `n`, so `intern` gives the serial
   id, and stores the same parent and successor number. The budget's `over` rule, `transitions`, the goals and the
   cuts are applied by the same code on the same values, so `M_{i+1} = Σ_{i+1}`.
5. **The same result.** A failure, the F6 limit and the budget end the search at the same `i`, with the same
   `count`. `violation` reads the failure's kind and property, the store, `firstCut` and `cutHere`, all equal, and
   replays on main exactly as serially. The trace's rebuild and its budget (D6) are main's code on equal inputs. The
   end (a cut, an unreachable goal, a proof) reads only what is equal.
6. **When main expands a state itself.** If a worker's encoder kept a conversation in place (2 bytes or less, a
   decision on a length that depends on the ids), or its expansion threw, the worker marks the state, and main runs
   `stepSerial(i)` on `M_i = Σ_i`: the serial step, by definition. (No conversation of the language is that short:
   `ci`, `co` and `last` are always written, so its code has at least 4 bytes; the rule only keeps the argument
   independent of that.) A small frontier is expanded on main the same way. So is a chunk stopped at the bounds of
   its answer (section 7.5): the worker answers for the states before the one that passed a bound, main merges those
   (steps 1 to 5), then runs `stepSerial` for that state and each later state of the chunk, in id order; the chunks
   sent after it are merged as they come, each against its own sizes `B`, which do not depend on how the states
   before it were expanded.
7. **Dropped work.** A chunk after a result is never merged: its answer is not read (the pool is ended), and the
   store is untouched. A worker's tentative entries never reach main except through `transcode`.

By induction, the parallel search ends at the same state with the same result, and its store is the serial one in
every table. Besides the lemmas of the encoding and sharing notes, the argument rests on (D), and on structured clone
carrying strings exactly (lone surrogates and an own `__proto__` key included) and byte arrays as they are.

**What is proved and what is tested.** Short and general: the invariant and its steps 1, 2, 4 to 7. By inspection
of the code: step 3's claim that `transcode` meets the tokens in the encoder's order and calls the same function at
each tentative one (the two are short and side by side in `encode.ts`), and the `rollback` of the table of ids.
These are the obligations a reviewer should read closely, with (D).

## 5. How it is checked

`packages/vizlang/test/parallel.ts`, in `npm test` after `test/share.ts`:

- **The corpus.** The 22 programs of the 0.1 search (examples/, test/conformance/cases/, test/exactness/), at the
  default budget and at `maxStates: 500`, serially and then with 1, 2, 3, 4 and 8 workers, under the default chunking
  and under a stress chunking (chunks of 1 to 3 states, nothing expanded on main). Compared: the result's JSON (without
  `ms`) and a SHA-256 of the whole store: the strings and shapes in order, every record of the table of states and of
  each sub-table in id order, each state's count, parent and successor number. And no run falls back to the serial
  search.
- **What the corpus does not reach**, in small programs under the stress chunking with 1 to 3 workers: an unreachable
  goal; a D6 cut deep in the search, alone and followed by a violation; the F6 limit at a state past the initial one;
  the budget of a trace's rebuild past a cut (`limit.trace_rebuild`). Each first checks serially that it reaches that
  path.
- **A worker lost** (section 7.2) in the middle of the faults program: killed by main after its fifth chunk was sent,
  exiting in its fifth chunk, throwing from a timer after it, and out of memory (a heap limit of 256 MiB). Each gives
  the serial result and store, after one fall back. Workers given another program's texts refuse it, and the search is
  serial; so do workers given a program whose initial state is the same (one assignment of a handler changed, at the
  same positions: the test checks that the initial state's keys are equal and the program's keys differ). A pool that
  cannot be made (`parallelHooks.failPool`, which throws where the monitor thread is made) gives the serial result
  after one fall back, and a search that sends no chunk makes no pool.
- **A worker hung** (section 7.2): alive, in an endless loop or blocked in `Atomics.wait` for ever after the first
  state of its fifth chunk, with 2 and 4 workers and a stall bound of 3 seconds (the pool started before, so that the
  workers' start is not taken for a stall). Each gives the serial result and store, after one fall back for a stall.
  Two workers hung at once (both blocked, 2 workers) give one fall back within 5.5 s of a 3 s bound: their chunks are
  not waited for one after the other. A result (a violation of `keyed-max`) reached while the last chunk sent is in
  flight and its worker hung is returned in under 2 s, with no fall back.
- **The pool** (section 7.4): for 2, 2, 3 and 2 workers, three pools are made and two ended (the second search reuses
  the first pool, the third ends it, the fourth ends the third's), and each pool ended is seen to exit (its monitor,
  after its workers) before the next starts; `disposePools` ends the idle one and returns once it has exited. At the
  end of the test every pool ended has been seen to exit, none past the wait. Ten checks with 4 workers whose chunks
  all go to worker 0 (one chunk at a time) send the program 10 times, once per check; a check after them whose chunks
  go to the 4 workers sends it to each with its first chunk, and gives the serial result with no fall back.
- **The bounds of an answer** (section 7.5): no chunk of the corpus passes them (the largest answer is printed; about
  0.66 MB against 16 MiB). The reviewer's wide program (`queue 2`, `I ? Seed -> W`, `W ? Wide -> F`, `Seed` with one
  `int[0..100]` field, `Wide` with two `int[0..1000]` fields, an unused set to select this search, budget 1000) gives
  the serial result and store with 2 and 4 workers, under the bound in successors (the default) and under a bound of
  1 MiB in bytes alone, with chunks stopped (`parStats.bigChunks`) and no fall back. The faults program with answers
  of at most 2 KiB gives the serial result and store with 2 and 4 workers: chunks stop, the search goes on in
  parallel after them (successors still merged from the workers), no fall back.
- **The build in a child process**: under `node --input-type=module` the workers run (no fall back, the serial
  result); with worker threads denied by the permission model (`--permission`, or `--experimental-permission` on
  Node 20 and 22, reading allowed) the check gives the serial result after one fall back, instead of an error.
- **The command line** (`test/cli.ts`, on the sources and the build): `viz check --workers 1`, `--workers 4` and
  `--workers=2` print the serial output byte for byte, with the same exit code, on a program proved (`faults`) and on
  one with a violation (`keyed-max`); a value that is not a whole number from 1 to 64 is a usage error
  (`usage.bad_value`, exit 2).
- **The negative control.** With the rewrite turned off (`parallelHooks.breakTranscode`: records that name tentative
  ids are interned as they are), the comparison sees a difference.

## 6. Measurements

The built checker on the `faults` program at two sizes, serial and with 2, 4 and 8 workers, alternated, two rounds
(Windows 10, Node 20.14, a desktop machine in use: other programs ran, see the outlier). Time is the search alone;
peak RSS is the process's. In every run the result and the whole store hash the same as the serial run's.

| states  | workers | ms (round 1, 2)   | states/s (round 1, 2) | peak RSS MiB |
|--------:|--------:|------------------:|----------------------:|-------------:|
| 113,959 | serial  | 4,118 / 4,021     | 27.7k / 28.3k         | 83           |
| 113,959 | 2       | 2,356 / 2,389     | 48.4k / 47.7k         | 242          |
| 113,959 | 4       | 1,827 / 1,601     | 62.4k / 71.2k         | 277          |
| 113,959 | 8       | 1,714 / 1,670     | 66.5k / 68.3k         | 420          |
| 905,237 | serial  | 38,174 / 38,764   | 23.7k / 23.4k         | 131          |
| 905,237 | 2       | 21,386 / 21,583   | 42.3k / 41.9k         | 290          |
| 905,237 | 4       | 12,120 / 12,338   | 74.7k / 73.4k         | 424          |
| 905,237 | 8       | 8,422 / 21,947*   | 107.5k / 41.2k*       | 689          |

\* the machine was loaded: in a third series run right after, 8 workers took 27.5 s, the serial run 85.8 s (against
38 s), then 8 workers 10.3 s and 4 workers 13.2 s. The unloaded figures for 8 workers are 8.4 to 10.3 s.

The command line, the same machine, the 905,237 states program (the `faults` case with `queue 4`, `queue 3` and
`loss 3 on be, dup 3 on be, reorder 3 on be`), the whole process timed, two alternated rounds: `viz check` 37.6 s and
37.2 s, `viz check --workers 4` 11.9 s and 11.9 s; the two outputs are identical, byte for byte (exit 1, a
`queue_full` violation).

About 0.5 to 0.7 s of each parallel time is the pool's start (the workers load the checker and build the program).
At 905,237 states with 8 workers: 1,852 chunks, 891,431 states expanded by the workers, 65 by main below the
threshold, none redone, 44,842 of 6,716,242 successor records rewritten by main (0.7%). Memory grows by about 40 to
70 MiB a worker (each holds a copy of the tables and its own heap).

## 7. Open points

### 7.1 Atomics.wait blocks the caller's event loop

`check` and `exploreKeyed` are synchronous; the parallel search keeps them so by waiting with `Atomics.wait`. While
it waits, the calling thread runs nothing else: in a server or an editor's extension, the event loop stops for the
whole check, exactly as during the serial search, which also never yields. Options, without changing the public API:

1. **Leave it** (today): the parallel search blocks for less time than the serial one.
2. **An async entry point beside the synchronous one** (`checkAsync`, `exploreKeyedAsync`): the same pipeline, the
   wait an `await` on the workers' messages (or `Atomics.waitAsync`), and the merge in the callback. The loop of
   par.ts is already a state machine over "send, receive the head chunk, merge"; an async form replaces the
   receive by a promise. The store and the proof are unchanged (the merge order is the same).
3. **Run the whole check in a worker** from the caller's side (a host can do that today with the synchronous API).

Recommendation: 2, as an additive API when an embedding needs it (the CLI does not); 3 is the workaround until then.

**Decided (2026-12-14):** (a) now: the option `workers` of the synchronous `check` (off by default; it blocks the
caller like the serial search) and `viz check --workers N`. (b) later, when an embedding needs it: an async entry point
beside it (option 2 above), added without changing `check` or its option, so nothing breaks.

### 7.2 A lost worker

A small monitor thread owns the workers. The monitor and each worker are eval'd code that loads what it needs with
`import()` (the monitor `node:worker_threads`, a worker its module: `par-worker.js` in the build, the bootstrap
`par-worker.mjs` that registers tsx from the sources), so they run the same from the sources and from the build, and
whatever format the process gives eval'd code: `import()` means the same in CommonJS and in an ES module. A worker
started from a file instead would inherit `--input-type=module` from a process run as `node --input-type=module -e`,
and Node refuses that option with a file entry (`ERR_INPUT_TYPE_NOT_ALLOWED`); the workers would then all stop at
once and the search would be serial. Passing the workers an `execArgv` without it is no way out: an explicit
`execArgv` is checked, and refuses V8 options a caller may run Node with (`--max-old-space-size`, `--stack-size`). Its event loop is free while main waits, so it receives a worker's `exit` or `error` event, whatever the
cause (an exception, `process.exit`, being terminated, running out of memory), marks the worker down in the shared
array and wakes main. A worker also marks itself down from its own `exit` event. Main checks the mark whenever it
finds no answer. A worker that could not build the program, or whose chunk threw outside an expansion, answers
`fatal`, treated the same way.

Main cannot see a worker's events itself: they are delivered on its event loop, which does not run while it waits.
Nor can it ask a `Worker` object synchronously whether its thread runs (`performance.eventLoopUtilization()` turns
negative once the thread has stopped, but only if main's event loop ran once after the thread started, which a
synchronous check does not allow).

The monitor makes each worker's channel, gives one end to the worker and sends the other to main over a channel of
its own, so that every port crosses threads once; main waits for those ends (`start`, when the first chunk is sent).

Then main drops every chunk in flight without waiting for any answer: it ends the pool (it raises the abort flag, asks
the monitor to terminate the workers and closes its ports; the threads' exit is waited for only before another pool
starts, section 7.4), and runs `stepSerial` from the first state not merged to
the end. Nothing of a dropped answer is needed: only the merge writes the store, and every state below the first not
merged is merged; and no dropped answer can reach a later search, which makes a new pool, with new workers and new
ports. (Reading the answers of the other workers first would make main wait one stall bound per hung worker.) Every state below it was merged
exactly as serially (section 4), so the rest is the serial loop from `Σ_next`: exact by construction.
A pool that cannot be made is the same fall back: where worker threads are denied (Node's permission model without
`--allow-worker`), `new Worker` throws at once. The pool is made when the first chunk is sent (a search with a small
frontier never makes one), in the part of the search that falls back; the ports already made are closed. `parStats.fallbacks` counts these.

**A hung worker.** A worker can also stay alive and make no progress: a bug of the platform, a thread starved or
blocked, a message that never comes. Main would wait for it for ever. So each worker bumps a counter of progress in the
shared array (`BEAT + i`) when it starts a chunk and after each state it expands; while main waits for a worker's
answer, it reads that counter at least once a second, and if it has not moved for the **stall bound**, two minutes
(`parallelHooks.stallMs`, 120,000 ms, which only the tests change), main takes the worker as lost: the same path as a
crash (the chunks in flight dropped, the pool ended, the rest serial from the first state not merged), so the result
stays exact. The bound is per state, not per chunk: an expansion of one state taking two minutes is far beyond any
seen (the 905,237 states above take about 40 µs each on average, serially), and if one does, the cost is only time,
since the serial loop from there is exact. A worker that loops for ever in an expansion is not helped: by (D) the
serial loop loops for ever in the same expansion, and so does main after the fall back.

### 7.3 Other limits

- **The search with time** is not covered (section 1).
- **Main's share.** Main interns every successor and rewrites the records that are not clean. Hashing clean records
  is moved to the workers; on the faults program most successors are clean (they are states already stored, whose
  fields are in the replica), so main's work per successor is a look-up in the table of states.
- **Memory.** Each worker keeps a replica of the sub-tables, strings and shapes (not of the table of states), and
  its program; see section 6.
- **The stack.** Node gives a worker thread 4 MiB of stack by default, whatever `--stack-size` main runs with (on
  the machine of section 6 a plain recursion goes about 41,500 calls deep in such a worker against 10,400 on the main
  thread). An expansion that overflows the main thread's stack throws there, and the serial check ends with an
  internal error (exit 4); with that default a worker could finish the same expansion and the parallel check give a
  verdict. So each pool is made with a smaller worker stack (`resourceLimits.stackSizeMb`, `workerStackMb` in
  `par.ts`): main measures how deep a plain recursion still goes where the pool is made, and the workers get about
  half that depth (with Node's 192 KiB kept back; at least 0.375 MiB). An expansion too deep for main then
  overflows a worker first, the worker leaves the state to main (section 4, step 6), and main fails as the serial
  search does. The other way is exact already. This narrows the gap without closing it: frames differ in size
  between the tiers of the JIT, and main may call the search from deeper than where the pool was made (a kept pool
  keeps its stack). A caller's own `resourceLimits.stackSizeMb` wins. No program of the corpus comes near (the
  parser, also recursive and run first on main, overflows on a far shallower nesting).

### 7.4 The pool's life

The workers outlive a search: a pool whose search ended with nothing in flight is kept idle, and the next search with
the same number of workers reuses it (the workers take the new program with its first chunk). At most one pool is
idle: a search with another number of workers ends it first. A pool is ended, not kept, when a worker is lost or a
chunk is still in flight at the end of its search (a result, or an error of the serial step): its answers are never
waited for (7.2). The pool does not keep the process alive (its threads are unreferenced); `disposeWorkers()`, exported
beside `check` (`src/check/oracle.ts`), ends the idle pool and frees its threads and memory.

**Ending a pool, and waiting for it.** Ending a pool only asks: main raises the abort flag, posts `close` to the
monitor and closes its ports. The monitor then terminates each worker; `Worker.terminate()` settles once that worker's
thread has stopped (its `exit` event), and when all have, the monitor calls `process.exit`, and its `exit` handler, its
last act, sets a flag in the shared array (`GONE`) and notifies it. Main keeps the pools it ended in a list, and waits
on each one's flag (`Atomics.wait`, synchronous, within the existing design) before it makes another pool (a search
with another number of workers, or after a pool was lost) and in `disposeWorkers()`: so the old threads never overlap
the new pool's. The wait is bounded: ten seconds in all (`CLOSE_WAIT_MS`); ending a pool takes milliseconds,
including workers hung in a loop or in `Atomics.wait` (the test's hung workers are ended so). A pool not seen to exit
by then is no longer waited for (`parStats.closeTimeouts`): its threads end on their own and hold nothing of main's
(their ports are closed). A search that falls back does not wait: it goes on serially at once, and the next pool made
waits instead. `disposeWorkers()` is synchronous (it returns nothing, and blocks its thread for that wait): when it
returns, the pools ended have exited, or ten seconds have passed. When the idle pool is reused, nothing is waited for.

**A worker gets the program with its first chunk.** Main gives a worker the program's texts (the message `load`) just
before the first chunk it sends it in a search, not to every worker when the pool is taken. A search keeps its pool
only when no chunk is in flight, so every worker loaded in it has answered all its chunks, and has built the program
first (its messages are taken in order): no load is left in a worker's queue for a later search to wait behind. (Before,
every worker got the program of every search, a worker never given a chunk built them all later, and a chunk could
wait behind them, which the stall bound would count.) What remains in a queue at the end of a search is `free` (drop
the program), which takes no time. A worker also bumps its counter of progress when a load starts and ends, so a load
before a chunk is progress for the stall bound; a load taking two minutes (building a program main has just built in
milliseconds) is not expected, and would cost only the fall back.

### 7.5 The bounds of a chunk's answer

A worker writes the successors of every state of its chunk before main merges any, and main applies the budget only
when it merges. A wide action (a message of two `int[0..1000]` fields gives about a million successors per state, and
a chunk can hold 16 to 512 such states) would make a worker keep hundreds of MiB to GiB of successors that the serial
search, which stops writing successors once the budget is passed (`stepSerial`'s `over`), never keeps. So each chunk
carries two bounds, and the worker checks them before it keeps each successor:

- **bytes**: the successors' stored forms plus 13 bytes per successor (its offset, count, hash and mark) at most
  `parallelHooks.chunkBytes`, 16 MiB. The largest answer of the corpus is about 0.66 MB, so the bound leaves a margin
  of about 25.
- **successors**: at most `maxStates + 1 - count()` (the states the budget still takes when the chunk is sent; the last
  one passes it) plus `parallelHooks.chunkSlack`, 4,096. A chunk with more successors than that is likely to end the
  search by the budget inside it, where the serial step stops writing.

When a successor would pass either bound, the worker drops what it wrote for that state, stops the chunk, and answers
for the states before it, with `big`. Main merges those, then runs `stepSerial` itself for that state and every later
state of the chunk, in id order, and the pipeline goes on: the chunks sent after it are merged as they come (section 4,
step 6). Exact by construction, whatever the bounds: a stopped chunk costs only time (the rest of that chunk is
serial). A bound passed without reason (a chunk of many successors already stored, near the end of the budget) costs
the same, never a result. So an answer holds at most 16 MiB, and at most `2 × workers` answers wait at once (the
chunks in flight).

Not bounded by this: what one expansion holds while it runs. `Semantics.enabled` lists every action of a state
before the first is taken (an array: the million sends of the wide message, about 350 MiB measured on the serial
search of the program above), in the serial search as in a worker; with N workers, N such expansions can run at once.
On the program above with 4 workers the process peaked at about 1.9 to 2.1 GiB, against 0.39 GiB serially, whatever
the bound on answers (1 MiB or 16 MiB). Making `enabled` lazy (a generator) would bound both searches; it changes
`step.ts`, shared with the runtime and the interpreter, so it is left as an open point.

The remaining budget is used as a trigger of the redo, not as a stop of the search in the worker: a worker cannot know
how many of its successors are new states (most are often states already stored), so it cannot end the search
itself; only main's merge decides the budget's result.
