# The store under the log (LG1)

Status: built for 0.2.0, as [0.4-log.md](0.4-log.md) 9.1 says it, and not yet used by the runtime. The code is in
`packages/vizlang/src/runtime/store/`: `types.ts` (the interface), `logs.ts` (what a log is to a store, its sum and its
check), `memory.ts` and `rule.ts` (the reference model), `engine/` (the files) and `folder.ts` (a folder of several
components). The tests are `test/log-store.ts`, `test/log-engine.ts`, and the gate `components` of
`test/store-folder.ts`.

This document is for whoever changes the store or reads its files. What a log is, and why its rules are right, is in
0.4-log.md and [log-proof.md](log-proof.md). The store without logs is in [durable-proof.md](durable-proof.md) 6 and
[durable-op6.md](durable-op6.md) 4, and all of that stays as it is.

## 1. In brief

- *One commit changes one instance, or none, and any number of logs* (of a commit without an instance: one log). It is
  one frame with one `fsync`. It applies whole or not at all.
- *The store knows no rule of a log.* It is given a list of changes ("this record leaves", "this row becomes that"),
  applies it, and gives each append its offset. Why a record leaves, and who gets what, is decided above it.
- *A log has one sum over all that it has.* The one who commits says what the sum will be. A store that did a part of a
  commit is found out at the next check (Lemma S).
- *Bodies are not kept in memory.* Each is read by its position, and compared with its hash.
- *A full disk is an answer* (`full`) on a store that has a log, and the run goes on. What makes room is still done.
- *A folder can have several components,* each with its own instances, program and stop. Fence, clock and logs are of
  all.
- *A program without a log writes the bytes that it wrote before,* and its run ends on a full disk as it did.

## 2. The interface

The types are in `types.ts`, each with its comment. Beside what a store had:

| | What |
|---|---|
| `commit(x, expect, g, T)` | `T.logs` has a part for each log: its name, the count `seen` on which the changes were computed, the changes, and the sum after them. `T.clock` is there in *every* commit on a store that has a log |
| `change(g, T)` | a commit without an instance, of at most one log: retention, a floor, a registration, limits, an append from outside. With no part it puts the clock on record |
| `log(name)`, `logs()`, `body(log, at)` | the log as it is now, to be read and not kept; the names; one body, read from the disk |
| `times()` | the clock on record, the closings (section 8), and `least`, below which no clock is taken |
| `identity()` | the store, the incarnation (a new one for each run), the generation, and the identity of each log: for a host that keeps them outside the folder |
| `doubted()` | the logs of which an answered frame may be lost. *The store does not refuse a commit on one; whoever commits has to,* as with the instances of `quarantined()` |
| `view(component)` | the same store for another component of the folder |

*Answers.* `conflict`: the instance has another version, or a log another count, than the commit names. `fenced`: a
later run has the store, and whether the commit applied is not known. `full` (new): nothing was written, or what was
written is void (section 6); only on a store that has a log, and then from any commit, also one without a part. It is
the *disk* that is full. That a log is full is said by the rule, before there is a commit.

*The order within a turn.* `read(x)`, `log` and `body` in one turn, with no commit between, are one snapshot (SA4). All
of it is synchronous.

*What a part can do* is the list `Change` of `types.ts`, and log-proof.md 1.3 says what each means. The form has the
place for more than 0.2.0 has: a position has a life, a layout and a piece; an entry may have a number of its own
(`no`), and an append a sender with its registration and incarnation. 0.2.0 makes logs of one layout with one piece,
writes no number, and refuses an append with a sender.

## 3. The sum, and what a check says

A log is a set of *things*, each with a name: the log itself, its piece, its records, groups, rows and kept bodies, its
last two frames, and for each instance that ever changed it, its last frame there. Its sum is

> the sum, modulo 2^256, of SHA-256(canonical text of [name, value]) over all its things.

So a commit changes it by what it takes away and what it adds, and it does not depend on the order in which the things
came. The body of a record is in it by its hash, which is a member of the record.

*The check* (`checkLog`) compares three things: the sum of what is there with the one on record (L1); the last frame of
the log, count and commit id, with the one that the run expects (L0); and the last frame of an instance on the log, as
the log has it, with what the state of the instance names (L2). That this is enough is **Lemma S** of log-proof.md
1.7. With it OL-6 of 0.4-log.md is closed: a log that passes has what a chain of whole commits left, an answered commit
is in it, and a step is in its instance and in its logs, or in neither.

*What it assumes.* A fault does not depend on the hashes. Then a wrong content has the right sum with a probability of
2^-256 at each check.

*What it is not.* No protection against somebody who writes to the folder on purpose. Who can write there can compute
a sum too; and for a sum of hashes, other than for one hash, a second content with the same sum can be found with much
less than 2^128 work. Who can write to the folder has to be trusted, as before.

*Four conditions of the lemma, which a later change has to keep:*

1. *A commit without an instance changes one log.* Of two, one could be applied without the other, each log would be
   right by itself, and no state names both. `change` takes one part.
2. *Two rows of frames are enough because each commit is computed from a log that passed its check, and is checked
   before the next.* If up to n commits follow each other with no check between (S9), n + 1 rows are needed: with two,
   an answered commit can be lost and no check says so. The check itself takes any number of rows.
3. *The sum is over canonical text, and not over bytes on the disk.* So another form on the disk changes no sum.
4. *The clock is outside the sums.* When the store lost the last one, a wait gets up to 15 minutes more and never less.
   But then a run has to begin no earlier than `least`, which is the clock on record *and* the time of the last record
   of each log.

*What it costs.* One SHA-256 for each thing that a frame adds or takes away, and three small rows in each frame. An
opening makes the sum anew from all that is there, so it costs in proportion to the log: section 9.

## 4. The files

The number of the format stays 1. Each file of the log begins with `VIZ1`, as before. New are three types of frames, and
members in the two frames that begin a file.

**WIDE (7)** is a commit that changes a log, or that is of another component than the first. Every commit on a store
that has a log is one, since it has the clock.

```
VIZ1 | 0x07 | length of the body, 8 hex digits | instance, base64url | ,component,log,log… | .
SHA-256 of all that, 43 characters
length of the first part, 8 hex digits | the first part, JSON | body of a record | body of a record | …
SHA-256 of header and body, 43 characters
```

- The instance is empty when the commit has none. The component is its number (section 7). A log is named by its
  number: its place in the order in which the logs were made. When the numbers would take more than 96 characters,
  `,component,*` is there in place of them: "any log".
- Why the numbers are in the header: a last frame whose body is damaged is known by its header alone. It names what
  has to wait until somebody has looked at it, one instance and these logs, and everything else goes on.
- The first part is the canonical text of `{T, c, clock, expect, g, logs, nonce, of, x}`, less what the commit does not
  have. `T` is the transaction of the instance as in a COMMIT. `logs` has the parts: `{log, seen, sum, changes}`, in
  which an append has `hash` and `len` in place of its body.
- The bodies follow in the order of the changes, each as canonical text. A reader finds each by the lengths before it.

**MOVED (8)** has bodies that are written again (section 5). Its first part is `{g, nonce, moves}`, and each move is
`[log, position, length]`. It changes nothing of a log but where the bodies are.

**LOG (9)** is a page of a log in a snapshot: `{c, log, seen, sum, things}`. A thing with a body has the place of it,
`[segment, offset, length]`. Bodies are never in a snapshot.

*New members.* SEG, the first frame of a segment: `parts`, the components on record, each `{n, name}`, with `program`
when this run serves it. SNAP, the first one of a snapshot: the same `parts`, where `program` is that of the last commit
of the component; and `wide`, when the store has a log: the clock, the closings, the run whose clock it is (none, when
the one that wrote the snapshot has put no clock on record yet), and the segments in which bodies are. BASE: `of`, the
number of the component, when it is not the first. A stop record of several components: `notice.of`, one for each.

*New names.* `body-N.viz`, a second name of segment N (section 5). `ROOM-g`, the reserve of run g (section 6).

**A store without a log, and with one component, has none of this.** Its frames are those of before, byte for byte.

### How a later version knows the older form

0.2.0 is the first version that writes a store, so what it writes has to be read for ever. The rules:

1. *The first four bytes of each file of the log are `VIZ` and the number of its format.* It is read before anything
   else. A version that knows other numbers reads each file by its own. This one refuses them by name
   (`runtime.store_format`), and changes nothing.
2. *Whatever a reader of format 1 has to know is there from the start, or comes with another number.* A member that an
   older version would pass over, and be wrong, is not added to format 1. This version stops at a type of frame, and at
   a kind of change, that it does not know.
3. *A later version goes on in the same folder.* Its first segment has the new number, and those before it stay as they
   are until a compaction leaves them out. What compaction does not touch is the bodies: they are read by position from
   segments of format 1 until each has left, or was written again. So *a later version reads the bodies of format 1 by
   place and length, without reading the frame around them,* which needs of format 1 only that a body is canonical JSON
   in UTF-8.
4. *The sum is the same in every format* (condition 3 above), so a snapshot in a new form is checked with the old sum.
5. The gate `form` of `test/log-engine.ts` has the hash of all the files of one fixed chain of commits, with each type
   of frame in it. A change of a byte fails it. Whoever changes it on purpose takes another number, and keeps this
   chain as a test of reading.

What is planned for later and needs another number: several commits under one `fsync` (S9, the place of a frame in its
group), and a compact form of the state (S12 (b)).

*A record counts in the account with 256 bytes more than its key and body* (`RECORD`). It has its size on record, so a
later version may count in another way, and no account changes.

## 5. Where the bodies are

The segments of the store are the log: a body is written once, in the frame of its commit, and read from there (way
(a) of 0.4-log.md 7). A segment has states too, which die soon, and bodies, which stay. Compaction writes the states
into a snapshot and deletes the segment. So that the bodies stay, **a segment with bodies has a second name,
`body-N.viz`, a hard link,** and is always read by it.

*The order of an append.* Before the first frame with a body in a segment: the link, then an `fsync` of the folder. Then
the frame, and its `fsync`. So the name is on record before anything is promised that needs it. A crash between leaves a
name that nobody needs, and the next start deletes it.

*The order at the end.* When the last body of a segment has left, its second name goes with the *next* frame, and not
with the one that took the body away. That one can be the last of the log and damaged on the disk. It counts then as
not made until somebody has looked at it, and its bodies are there again. A crash between leaves the name, and the next
start deletes it.

*Bodies are written again* when a compaction has taken a segment's first name, and less than half of the segment is
bodies that are still there, or the segment is short (many starts leave many of these). `tend()` writes at most about 1
MiB in one frame; the folder calls it in turns of their own, so steps come between. So the disk has at most about
twice what is alive of the bodies, beside the open segment and the short ones.

*A body that is damaged* is an error of this one read. The run goes on, and the log is not stopped for it. Who asked is
told the file and the offset.

*A file system that does not give this.* The store needed hard links before there were logs: a file gets its name by an
exclusive link, which is what makes one run win. So exFAT, and mounts without links, were refused before too. New is
that a file is read by its second name once the first is gone. `openComponents` tries just that at each start, with a
file of its own: two names are counted, the first is deleted, one is left, and it is read by the second. If any of it
fails, the start is refused (`runtime.store_unusable`), before a file of the store is made or changed. So it is never
found at the first append, which is promised by then. When the folder is moved to such a file system later, the next
start says so.

*A copy of a folder,* by a program that does not know hard links, has each such segment twice, and works.

## 6. When the disk is full

*Without a log* nothing changed: an append that finds no room ends the run, and a compaction that finds none is put
off. The commit that makes the first log is still one of a store without.

*With a log* the run keeps a **reserve**: a file `ROOM-g` of 1 MiB of random bytes (so that no file system stores it in
less). When an append finds no room:

1. the reserve is deleted;
2. the run makes its *next segment*. Its first frame has `seal`: the length of the one before, up to its last whole
   frame that was answered;
3. the folder is synced, and only then the answer is `full`.

While there is no reserve, the store writes only what makes room: a part in which a record leaves and nothing comes.
Any other commit first tries to make the reserve again, and is answered `full` when that fails. A compaction makes it
again too.

**A frame that was torn by the full disk is never read later as whole.** What is there of it lies behind the seal.

- *Once `full` is the answer,* the seal is durable. A start reads the old segment up to it and no further, whatever
  the bytes behind it are. It takes the length from the first frame of the next segment, and that frame has a hash.
- *Before that there was no answer.* A crash between the append and the seal leaves the old segment as the last one. A
  start judges its tail as after any crash. A part of a frame is void, and is sealed by that start. A whole frame
  applies, as it does today when a run is killed between its append and its answer: the one who sent it was told
  nothing.
- *The reserve is used up, or another program took its room, and the next segment cannot be made:* the run ends with an
  error, and no commit is answered. The same when a second error of the disk comes at any operation of the seal. Then
  the second case holds.
- *The `fsync` says that the disk is full* (some file systems say it only there): the run ends, as before. After a
  failed `fsync` nobody knows what is on the disk, and trying again does not say it.

The gate `full` cuts the append at each part of a frame, lets each operation that follows fail in its turn, with both
"no room" and "input/output error", and crashes each of these runs before each of its operations.

*What the host is told:* once, that the disk is full, and once, that there is room again.

## 7. Several components in one folder

`openComponents(folder, programs, { create, replaces })` opens a folder for the components that are given by name, and
`view(name)` gives each its store. `openFolder` is the same for one component alone, under `serveDurable`.

**Names and numbers.** A component has a name, which the host gives, and a number, which the store gives in the order in
which they came. The first one has the number 0, and its commits are the COMMIT frames of before. So *a folder that
`serveDurable` made becomes one of several components without one byte written anew*: when its component is among those
given, it gets its name on record, as number 0, with the first segment of the new run. Its instances in flight go on,
also after a kill.

**What a start says.** All of it before a file is changed, once for all components:

| The folder | | |
|---|---|---|
| does not have a component that is given | refused, `runtime.component_missing`, and the text names those that it has | with `create: true` the component is begun, and `made` says so |
| was made by `serveDurable`, and its component is not among those given | refused, `runtime.store_other_program` | |
| has a component whose program is another | refused, `runtime.store_other_program`, and the text has the line for `replaces` | with `replaces: { name: id }` it goes on |
| was opened by `openComponents` once, and is given to `serveDurable` | refused, `runtime.store_shared`; it names `serveFolder` | |
| has a component that is *not* given | nothing: it stays as it is, and the logs stay. What a group of it has not done stays waiting | |

A component's program is the one that made *its* last commit. A run that served it and made no commit does not count
(D-EVO-1). A log has no program on record, so that it can outlive every one of them; whether a contract fits it is
asked when a port is bound.

**What is shared, and what is not:**

| Of all | Of each component |
|---|---|
| the lock, the generation and the fence; the order of the commits; the clock; the logs; the disk | its instances, its program, its records, its stop |

- *One fence.* The first component that begins fences the store. The others join with the same generation. One that has
  stopped does not begin again in the same run. *A host that has work of its own on the logs* (it makes them, and
  registers the groups) needs the fence before any of them begins: `fence()` of what `openComponents` gives. It asks for
  the programs first, so a program that is another one is refused with no file changed. Then it fences for all components
  that were given: each still begins with its own fence, once, and the run has its stop record when each has stopped,
  also one that never began. So a component that stops before another one has begun ends nothing. A host that gives the
  start up calls `abandon`, which writes the record. `close` alone writes none then, as if the run had been killed.
- *One component ends by an error of its own:* the others go on, and the run is not over. What it has not done stays in
  the folder, for the next start.
- *One stop record,* written when the last component has stopped, with a word of each. Until then the run can still
  act, so a later run may not read that it has stopped.
- *The run ends for all* when a later run has the folder, when a peer says that there is a later run, and when the disk
  fails.
- *A damaged last frame* stops what its header names: the one instance, of the one component, and the logs of the frame
  (`quarantined()`, `doubted()`). An instance of the same name in another component goes on. So do the other logs.
- *A breach of a log* (its check fails) stops the log for every component that uses it: no step that changes it is made.
  Steps of their instances that do not touch it go on. That is for the runtime to do. The store names the log.

## 8. Times at which the store was closed

A record gets its time from the clock of the store, which is in each frame, and never goes back: a commit whose clock
is below `least` throws. What counts as an age is the time in which the store was open, by 0.4-log.md 4.4. For that the
store keeps the last *closings*: until when it takes itself to have been open, and when it was opened again. It keeps
those after which it was not yet open for 15 minutes together.

- The first frame of a run that has the clock tells of the closing before it. A run that opens and makes no commit says
  nothing of its own time, and a compaction before the first commit keeps the closing for it.
- `clock.next` says until when the next clock will be on record. After a kill the store takes itself to have been open
  until then, and not longer than until the opening.
- `clock.shut`, in a commit: the run went on, and the store was not open from `shut` until `now` (the machine slept, or
  its clock was put on by hours). It is a closing like one between two runs. `shut` lies between the clock on record
  and `now`.

## 9. What it costs

`node --expose-gc --import tsx test/log-engine.ts --measure N`, after `npm run build`: N records with bodies of 200
characters and 1,000 keys, 1,000 records in a frame; Windows 10, Node 20, a solid-state disk, on a desktop that was busy.
Processor time, in seconds, since the clock on the wall said up to 1.4 times as much:

| Records | 10,000 | 100,000 | 1,000,000 |
|---|---|---|---|
| an opening from the frames | 0.5 | 3.6 | 33 (341 MiB) |
| an opening from a snapshot | 0.2 | 2.5 | 25 (205 MiB) |
| of each, the texts and hashes for the sum | 0.2 | 1.8 to 2.1 | 19 |
| a compaction | 0.16 | 1.2 | 20 |
| memory, without the bodies | 5 MiB | 34 to 48 MiB | 330 to 470 MiB |
| one body, read by its position | 0.04 ms | 0.04 ms | 0.1 ms |

What follows from it:

- *An opening costs about 25 to 35 µs for each record, in proportion to the log.* Most of it is the sum. `openComponents`
  reads the log twice: once before its fence, to refuse a wrong program without a change (4.7 of durable-op6.md), and
  once after it. So a start with 100,000 records takes about 6 s, and one with 1,000,000 about a minute.
- *A compaction holds every step for as long as it takes:* about 0.1 s for 10,000 records, and 20 s for 1,000,000. It
  comes when the frames since the last snapshot are more than 16 MiB and more than that snapshot, so it is rare in
  proportion to what is written, but it is one pause. **A log of 0.2.0 is for up to about 100,000 records that are still
  there,** however many there ever were. This is a recommendation and not a limit of the store. The room of
  the log holds it there, and the host is to be told how many there are (OL-2).
- *A commit* has beside its state and its `fsync` a SHA-256 and a short text for each thing that it changes, twice: once
  by the one who commits and once by the store. An append costs 0.17 ms in all here, with its frame.
- *A program without a log* pays nothing: its commits take the way that they took, and no body is hashed twice.

## 10. What was run

| Gate | What |
|---|---|
| `test/log-store.ts`: `model`, `sum`, `fence`, `clock`; 48 mutations | The reference model against a second writing of the definition, on random frames. Then a store that breaks its promises: each thing of a log changed, lost or repeated; each case of the table in log-proof.md 1.7; and random runs in which any part of any commit applies late, twice or never |
| `test/log-engine.ts`: `model`, `crash`, `full`, `fence`, `parts`, `edges`, `form`; 52 mutations | The engine beside the reference model, on the emulated file system and in a real folder. What each gate does is at the head of the file |
| its gate `killed` (`--real`) | a process that appends, compacts and writes bodies again, killed 40 times at random moments |
| `components` in `test/store-folder.ts`; 18 mutations | the table of section 7, a full disk, a killed run, and a file system without second names, in real folders with the durable runtime |

*The crash points that were asked for.* A commit that pushes out a held message; the time between the second name and
the frame that needs it; the time between the last reader of a body and the deletion of its name; a compaction; the
bodies written again; and each operation of a full disk. At each, the run is cut before the operation, and what the
disk may have kept of the unsynced writes is tried in many ways. The recovery has every answered frame whole, no
frame twice, every body that is needed, and no file that nobody reads; and it goes on from there.

*Not run:* a real loss of power. The emulation is that of durable-proof.md 6, and a disk that lies about an `fsync` is
outside of it.

## 11. Open

- **OS-4. The runtime does not use this yet.** Until it does, the clock, `doubted()` and `full` are tested with the stores
  alone.
- **OS-1. An opening makes every hash again, and twice.** Ways to less: (a) the look before the fence makes no sum, since
  a refusal is all that rests on it; (b) hash in one call (`crypto.hash`, where Node has it), and build the text of a
  record without the general function; (c) the sum of each page in the snapshot, checked when the page is first used.
  (a) and (b) change no byte. (c) needs another number of the format. *Recommended:* (a) and (b) in 0.2.x, (c) with the
  larger sizes of 0.4.
- **OS-2. A compaction is one pause.** Ways to less: (a) keep the text of each page whose things did not change, and write
  it again as it is; (b) write the snapshot in turns beside the steps, of the state as it was when it began. Neither
  changes the form. *Recommended:* (b), with (a) inside it, before a log of 0.4 takes more than 0.2.0's 100,000 records.
- **OS-3. Records are in memory, without their bodies:** about 400 bytes each. An index on the disk comes with the larger
  sizes of 0.4.
- **OS-5. `opened` is there twice,** here and in `log/rules.ts`, until the rules are merged.
