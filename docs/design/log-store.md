# The store under the log (LG1)

Status: built for 0.2.0, as [0.4-log.md](0.4-log.md) 9.1 says it. The logs of `serveFolder`
([guide](../guide/logs.md)) are in it, and a folder of `serveDurable` is a store of one component and no log. The code is in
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
- *A full disk is an answer* (`full`) on a store that has a log, and the run goes on. What makes room is still done, after
  a restart too, as long as the disk has the little that it takes (section 6).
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
| `doubted()` | the logs of which an answered frame may be lost: those that the header of a damaged last frame names, each of which was there before that frame (section 4). *The store does not refuse a commit on one; whoever commits has to,* as with the instances of `quarantined()`. The host tells them at each start (`log_damaged`), and with them those whose check finds something |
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
   before the next.* The host asks the check of every log at an opening, before it changes one (`doubts` of
   `log/reader.ts`), and its run asks that of a log before it computes any change of it, for a step as for an append
   from outside (`Logs.open`). A log whose check finds something takes nothing more. If up to n commits follow each
   other with no check between (S9), n + 1 rows are needed: with two, an answered commit can be lost and no check says
   so. The check itself takes any number of rows.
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
VIZ1 | 0x07 | length of the body, 8 hex digits | instance, base64url | ,component,log,log…  or  ,component,*N | .
SHA-256 of all that, 43 characters
length of the first part, 8 hex digits | the first part, JSON | body of a record | body of a record | …
SHA-256 of header and body, 43 characters
```

- The instance is empty when the commit has none. The component is its number (section 7). A log is named by its
  number: its place in the order in which the logs were made. **Only a log that was there before the frame is named, and
  not one that the frame makes.** When the numbers would take more than 96 characters, `,component,*N` is there in
  place of them: "any of the N logs that were there".
- *A number is never given again.* No log is ever taken out of the store: one that is made again keeps its number, and
  has the next life. A snapshot has the logs in the order of their numbers, so they are the same after it. (The gates
  compare that order with the one in which the logs were made, after each frame, compaction and start.)
- Why the numbers are in the header: a last frame whose body is damaged is known by its header alone. It names what
  has to wait until somebody has looked at it, one instance and these logs, and everything else goes on. *A frame that
  names nothing* made a log, or put the clock on record. Nothing that is there would be another without it, whether it
  was answered or not. So the start that finds it says so once, and nothing waits. If it named the log that it made, by a
  number that was not given yet, a log that is made later would have that number, and would be stopped for it.
- *A damaged frame of a build from before the release of 0.2.0* may name the log that it makes, or have `*` alone. That
  header does not say which logs were there. A start refuses it with words, as the last frame and as a side file:
  a `*` without its number, or a number that no log had before the frame. A whole frame of such a build is read as any
  other, since its body says what it did. One case cannot be told: a side file whose number another log got later, and
  whose segment a compaction has taken. Then that log waits until somebody has looked at the file.
- The first part is the canonical text of `{T, c, clock, expect, g, logs, nonce, of, x}`, less what the commit does not
  have. `T` is the transaction of the instance as in a COMMIT. `logs` has the parts: `{log, seen, sum, changes}`, in
  which an append has `hash` and `len` in place of its body.
- The bodies follow in the order of the changes, each as canonical text. A reader finds each by the lengths before it.

**MOVED (8)** has bodies that are written again (section 5). Its first part is `{g, nonce, moves}`, and each move is
`[log, position, length]`. It changes nothing of a log but where the bodies are. One without a move changes nothing at
all: it is the frame after which files go, on a disk that is too full for another one (section 6).

**LOG (9)** is a page of a log in a snapshot: `{c, log, seen, sum, things}`. A thing with a body has the place of it,
`[segment, offset, length]`. Bodies are never in a snapshot.

*New members.* SEG, the first frame of a segment: `parts`, the components on record, each `{n, name}`, with `program`
when this run serves it. SNAP, the first one of a snapshot: the same `parts`, where `program` is that of the last commit
of the component; and `wide`, when the store has a log: the clock, the closings, the run whose clock it is (none, when
the one that wrote the snapshot has put no clock on record yet), and the segments in which bodies are. BASE: `of`, the
number of the component, when it is not the first. A stop record of several components: `notice.of`, one for each.

*New names.* `body-N.viz`, a second name of segment N (section 5). `ROOM-g`, the reserve of run g (section 6).

**A store without a log, and with one component, has none of this.** Its frames are those of before, byte for byte.

### What is deleted or shortened, and what keeps a fenced run from it

A run can be held up at any operation, for any time, and a later run may have the folder when it goes on. What it does
then rests on what it read before. So for each thing that a run takes away this says why the later run does not need it.

| What goes | By whom, and when | Why a later run does not need it |
|---|---|---|
| `log-k.viz`, a segment | a start: those that the snapshot covers which it read. A compaction: those that its own covers, once that has its name | The highest snapshot is never deleted, and a later one covers at least as much. So nobody reads the segment, whoever deletes it. Its number does not come back: a segment at or below a snapshot is none of the log (durable-op6.md 4.1) |
| `BASE-m`, a snapshot | the same two: those below that snapshot | The same |
| `body-n.viz`, at a start | a start: each one in which, by what it read, no log has a body | **The start asks whether it is the last run still,** after its seals are on record and after it has listed the files. If so, each later run reads the log up to these seals, as this start did, and the files of a later run are not in the list. If not, the start is `fenced`, and deletes nothing |
| `body-n.viz`, at a compaction | those up to its own segment in which, by its snapshot, no log has a body | That snapshot is on record by then. A later run reads it, or the frames that it was made of, and finds the same. A file above that segment may be a later run's, and is left |
| `body-n.viz`, at a frame | the run that wrote it: those in which no log had a body before that frame | The run has found itself the last one after the frame before. So a later run reads that one too |
| the end of a segment, or of a file of bodies | the run whose frame found no room: what is there of it. A start on a full disk, and each step that makes room there: what is behind the seals | It is behind a seal that is on record, or that is owed (section 6). The seals of a start are covered by the question above |
| `tmp-g-…`, `ROOM-g` | the run itself. A start: those of lower generations, before it writes anything where it finds the owner of the lock dead, and after its fence | They are of run g alone. Should that run be alive, its next link finds no file, and it ends. Or it has no reserve, which is an answer `full` more |
| `RUN-g`, the mark of a run | a run that has fenced the store: those below its own | Its own mark says the same of a higher generation |
| `LOCK-g`, with its mark and its temporary file | a start that has taken a higher one | The highest is never deleted, and it alone counts (Lemma G0) |
| the files with which a start tries the file system; a folder that it has made and cannot keep | that start | The names have a number of its own, drawn at random. A folder in which there is a file is not deleted |
| `STOP-g`, `tail-N-L.viz` | nobody | |

Nothing is renamed: a file gets a name by a link, which fails where there is one. A start also gives a file of bodies
its second name again, where something else deleted it. Should a later run have let that file go, the name stays until
its next compaction. Two starts may give that name at once, when one was held up. The one that comes too late finds the
name there, or finds the first name gone, since a later run has written the files anew. Then it asks once more whether it
is the last run. If not, it is `fenced`. If so, the name that is there is of the right file, since nobody gives it to
another one. A start that then deletes the first name makes the second one durable before that, whoever gave it.

A compaction too deletes first names, of files whose bodies are needed. So it does the same: before the first of them goes
it looks at each file with bodies by its second name, makes that one again where it is gone, and syncs the folder. Both
open the file for that, and do not go by the list of names: on Windows a name that was deleted is in the list until nobody
has the file open. Where the bodies cannot be read by the second name, and it cannot be made again, the first one stays,
with the segments after it (they go in their order), until a later compaction or start can do it. The host is told why.
One such look takes about 0.5 ms for each file.

The first name is never given again from the second one. A run that was fenced, and that has this segment open still,
knows that by the names that are gone (Lemma E2): with a name given back it would count as many as before.

*Who can meet this.* `serveDurable` and `serveFolder` take the lock before they read the log, and a start that sees a
live owner is refused (`runtime.store_in_use`). So two starts are in one folder at once where the lock does not say it:
in two containers, which do not see each other's processes (durable-folder.md, section 3), or after somebody deleted the
lock by hand while its owner was alive. The second was tried with two processes and `serveFolder`.

*A start that is fenced says that,* and not that the store is damaged: it asks before it misses a file. And the start that is
the last run does not say so either because one before it still writes: it reads the segments from the last one down
(durable-op6.md 4.4).

Gate `fence` of `test/log-engine.ts`: a start that is held up at each of its operations, while a later run answers
messages and, or not, writes the files anew. The run before both is alive, before its append, within it, or after it. And
two starts that overlap at each pair of their operations, where a second name is gone, with a loss of power.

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
   chain as a test of reading. (Before 0.2.0 is released no such file is anyone's, so until then the hash is set again:
   twice so far. First when `hprev` of a commit became the `hstate` of the one before it, I2-F5 (a) of item2-proof.md:
   every frame kept its place and its length, and only hashes in them changed. Then when the header of a frame ceased to
   name the log that the frame makes, for the reason above: with that number put back the hash is the one before, so
   nothing else changed.)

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
twice what is alive of the bodies, beside the open segment and the short ones. While the disk is full another rule says
which bodies are written again, and when (section 6).

*A body that is damaged* is an error of this one read. The run goes on, and the log is not stopped for it. Who asked is
told the file and the offset. A group whose next message it is does not go on with that key, and the host is told.

*A file system that does not give this.* The store needed hard links before there were logs: a file gets its name by an
exclusive link, which is what makes one run win. So exFAT, and mounts without links, were refused before too. New is
that a file is read by its second name once the first is gone. `openComponents` tries just that at each start, with a
file of its own: two names are counted, the first is deleted, one is left, and it is read by the second. If any of it
fails, the start is refused (`runtime.store_unusable`), before a file of the store is made or changed. So it is never
found at the first append, which is promised by then. When the folder is moved to such a file system later, the next
start says so.

*A copy of a folder,* by a program that does not know hard links, has each such segment twice, and works.

### What a loss of power can do that a kill cannot

After a kill, everything that the process did is there, in its order. After a loss of power

- (P1) of the names that were made or deleted since the last `fsync` of the folder, *any part* may be there, in no order;
- (P2) of the bytes that were appended since the last `fsync` of a file, any of the sectors may be there, others are
  zeros, and the file may be shorter. One that was cut since may have the length that it had, the one that it was cut to,
  or one between;
- (P3) what was synced is there.

No test here cuts the power. The emulated file system does P1 to P3 at every operation of the gates `crash` and `full`,
for many of the parts and not for all. So here is the argument, one operation after the other, for those that are new.
(For the old ones it is in durable-proof.md 6.4 to 6.6 and durable-op6.md 4.) Write n for a segment, and *needed* for one
in which a log has a body by the frames that a start takes.

**Claim.** After any crash, a start finds a name of every needed segment, and every body of an answered frame in it.

1. *The bytes of a body* are in the frame of its commit, before its last hash. A frame that was answered was synced (P3),
   and no byte of a segment is written twice. So they are there as long as the file has a name.
2. *The first name,* `log-n`, is on record before the first frame in n is answered (the folder is synced after the
   segment is made, as before). It is deleted in two places alone: by a compaction, and by a start that finds the
   snapshot of one. Both come after an `fsync` of the folder that puts the snapshot on record (a start makes one too,
   since a run that was killed may have made the name and no more).
3. *The second name,* `body-n`, is made before the first frame with a body in n, with an `fsync` of the folder between.
   So for each needed segment it is on record. That alone is the claim, until something deletes the name.
   It holds without this `fsync` too: a name that is lost while `log-n` is there is made again by the start, and synced,
   before that start deletes any `log-n`; and the `fsync` of point 2 puts both on record. The engine does not rest on
   the second reason where it has the first. Where a folder cannot be synced (Windows), it has the second alone: see
   below.
4. *The second name is deleted* only when no log has a body in n by the state after some frame F, and a later frame, a
   snapshot, or a seal that covers F is synced. F is then not the last thing in the log. So it is whole at every later
   start, or the start is refused as damaged, and n is not needed by any state that a start takes. This is the reason
   for the later frame: while F is the last thing there, it may be found damaged. That takes it back, and n is needed
   again. If P1 keeps the name although it was deleted, a start deletes it again.
5. *A start* makes every segment that it reads durable, and then its seals, before it deletes a second name. Without
   that a start after a *kill* could read F from the memory of the system, delete the name, and a loss of power could
   then take F away.
6. *Bodies written again:* the frame with the copies is synced in a segment with its own second name (point 3), and the
   old name goes with a later frame (point 4). Until then both are there, and the log says which is read. If that frame
   is lost or damaged, nothing else named the copies, and the old place is read.
7. *A frame that was cut by a full disk* is shorter than the frame. So whatever P2 leaves of it ends before the frame
   does, and it is never whole, with or without the seal. That the next segment is on record before a frame behind it is
   answered is for the other side: if P1 loses that segment before, nothing in it was answered. Where the next segment
   finds no room either, `full` is the answer all the same, since the part that is there is no frame, and no frame is
   written behind it: the next commit makes the segment first. *If the disk said "no room" and all bytes of the frame are
   there,* the seal makes them void; and where no segment can be made to have that seal the run ends with no answer, as
   when it is killed there. A start then takes the frame. That the part is *cut off* (section 6) changes none of this:
   a shorter part is a part, and no frame is written behind it either.
8. *The reserve* is never read. If P1 brings a deleted one back, or loses one that was made, a start deletes it, and
   makes its own. On a file system that gives the room of a deleted file back later (or never, when a snapshot of the
   file system has it) the next segment may not find room: that is the case above.
9. *The clock, the closings and the numbers of the components* are in frames, and in the first frames of files that are
   made whole. They have no other place.

*Windows.* Node cannot sync a folder there, so durable-proof.md 6.8 has an assumption: that the entry of a new segment
reaches the disk before the first answer from it. The second names need no more than that, and less: only that names are
kept *in the order* in which they were made and deleted. The journal of NTFS has one order. Then a `log-n` that is gone
was deleted after `body-n` was made, so `body-n` is there, and while `log-n` is there the start makes the other again. A
full disk makes one more segment, whose entry is under the old assumption.

*What is outside:* a disk that answers an `fsync` and did not do it, and one that loses what it had.

**A loss of power can stop a log although nothing is lost.** When the power goes inside the append of a frame that is
longer than a sector, the disk may have its header and lack a part of its body (P2). Nobody had an answer from that
frame. But it looks as one that was answered, and of which the disk lost a part later: a start cannot tell the two from
each other. It takes the worse one, puts the bytes into a side file (`tail-N-L.viz`), and stops what the header names:
one instance, and these logs. *They stay so at every start, until somebody acts.* After a kill this does not happen.

What to do: the notice of each start (`log_damaged`) names the log and the file. Did somebody get an answer whose message
or step is not there, and was the last thing before the machine went down? For an append from outside the one who sent it
knows; for a step, its client, or whoever received what it sent. If nobody did, the frame was never answered: close the
service and move the file out of the folder. The frame counts as not made then, whoever waited for it sends again, and
the next start goes on with the log. If somebody did, the disk has lost what it had: the file is moved away too, and that
one step or message has to be made again by who had the answer. What is open about it is OS-7.

## 6. When the disk is full

*Without a log* nothing changed: an append that finds no room ends the run, and a compaction that finds none is put
off. The commit that makes the first log is still one of a store without.

*With a log* the run keeps a **reserve**: a file `ROOM-g` of 1 MiB of random bytes (so that no file system stores it in
less). When an append finds no room:

1. the reserve is deleted;
2. the run makes its *next segment*. Its first frame has `seal`: the length of the one before, up to its last whole
   frame that was answered;
3. the folder is synced, and only then the answer is `full`.

Each commit that comes then tries to make the reserve again, and so does a compaction. When that fails the disk is still
full, and the store writes only what is small and keeps the logs going:

| While the disk is full and there is no reserve | |
|---|---|
| `change` without the body of a record: the clock alone, a record that leaves, a row, a group, limits, a new log | written |
| `change` with a body: an append, or a `keep` with its body | `full` |
| `commit`, a step of an instance | written only if a record leaves by it and it brings no body; else `full` |
| any of them, where the disk has no byte for a small frame either | `full`. Nothing of it counts, the run goes on, and the same frame can be tried again |

The clock is among them because nothing leaves by age before the time is on record.

**What makes the room.** A record that has left gives nothing back by itself: a file goes when no log has a body in it,
and the segments go with a compaction. So while the disk is full the store is asked, after each answer `full`, after each
frame that it takes, and at a start, which step gives back more than it takes. The cheapest comes first, and each has a
turn of its own:

| Step | When | What goes | What it takes |
|---|---|---|---|
| *The rest of a torn frame is cut off* | with the answer `full` to that frame. Where another program has the file open, in one of these turns. At a start on a full disk: of every file | the bytes behind the end of a file, which nobody reads | nothing |
| *The bodies of a file are written again* | the last snapshot covers the file, and its bodies with what they take, 128 bytes for each and 1 KB in all, are shorter than what goes with the file, which is 4 KB or more | the file, with the next frame | that room, which is asked for before anything is written |
| *A frame that moves nothing* | files with more than 1 KB in all have no body any more, and wait for a next frame | these files | about 200 bytes, where 1 KB is free |
| *A compaction* | it gives back more than 4 KB, and more than a quarter of the next snapshot, or 1 MiB if that is less | the segments since the last snapshot in which no log has a body, or of which the bodies can be written again as above; and what the snapshot gets shorter by | the snapshot, the first frame of the next segment, and these bodies. It is left out where it would take more than goes, or where there is no room for all three |

How long the next snapshot is, is a guess from the last one and from how many things the logs and instances have now and
had then. Only the question when to try rests on it. What a compaction takes is measured before anything is written.

*Each of these steps has the reserve.* It is given up before the step asks for room. That matters where the disk is full
only beside the reserve, for a message that is longer than what is free there. A frame that makes room has it too: when
there is no room for it beside the reserve it is answered `full` once, as any other, and finds the room of the reserve
when it is tried again.

**What is promised.** *If the disk is full and N bytes could be given back, they are, after that answer `full` or that
start, without a restart and without another message.* They come in the turns that follow at once: one for each MiB of
bodies that is written again, one for the frame that moves nothing, and one for a compaction. As soon as there is 1 MiB
for the reserve the disk counts as not full, and what is left of N goes when it is full again. N is what the table says,
so less than these sizes stays: a file of which half or more is needed, and up to 4 KB, or a quarter of a snapshot.
A file with a body that cannot be read stays too, whatever its size.

*The one condition is the room that the step takes itself.* The reserve gives 1 MiB of it, less the first frame of the
next segment. Where that is not enough, or another program has taken it, the step is tried again once the answers `full`
have written in vain as many bytes as it lacked. Each of them tries the reserve, which is 1 MiB. So once there is room, a
step that lacks S bytes comes after at most S / 1 MiB more answers, rounded up. Where no step gives anything back, or
none has the room that it takes, the answer `full` is true. Nothing is tried by the time alone then, so a disk that
stays full costs nothing at rest.

*A message that is longer than what is free beside the reserve* is answered `full` too, and asks in the same way for
what is of no use. Shorter ones are taken meanwhile. After the first such message the room is asked for before a part of
one is written. This is asked of messages alone, and of steps that bring one: not of a frame that makes room, however
long it is.

*Where the step takes more than the reserve has,* what is of no use stays on a full disk. That is so with a few thousand
short messages in the files: 4,000 of 300 bytes take 2.5 MB at once, for their records in the snapshot and for their
bodies. The host is told once how much is of no use, how much the step takes, and after how much more of what is sent
it is made, if the disk has room for both by then. OS-10 in section 11 has the ways to do better.

**Why a file may be cut, and what a crash leaves of it.** What is cut off lies behind the seal of its segment, or behind
the place where the seal will be.

- *After the seal is on record,* which is the usual case, every start reads the file up to there, whatever is behind it.
  So it reads the same when the file has its old length, the new one, or one between. That is all that a loss of power
  can leave (P2), so the cut needs no `fsync`.
- *While the seal is owed* (see below) the rest is a part of a frame, and a shorter part is a part: a start seals the
  segment at the same place. The seal stays owed after the cut, so the run appends nothing to a file that it
  has cut.
- *A start cuts only what its own seals cover, once they are on record and it has found itself to be the last run after
  that* (section 4). A run before it may have gone on writing in the meantime, and a third one may have read more of that
  file before the seal was there, and have sealed it further on. The second run would cut off what the third one reads.
  Three runs of the gate `fence` do that, and a cut before the check is found there.
- *A run before it that is alive may write to the file after the cut.* It appends, so what it writes lies behind the seal
  too, and it finds itself fenced after that, before it answers.
- *A damaged frame that may have been answered* has its bytes in a side file before its segment is sealed
  (`tail-N-L.viz`, section 5). That file is not touched. While the disk is not full, the rests that other runs left stay
  as they are.

*Nothing rests on a cut, so no error of the disk in it ends a run or a start.* On Windows a file that another program has
mapped into its memory cannot be cut, and the error has no name of its own (`UNKNOWN`). The bytes stay then, count as
room that could be given back, and are tried again with the next step that makes room.

No form of a file changed for any of this: a folder that was cut is one that an older build of 0.2.0 reads.

**After a compaction the next one comes only when something was added since.** This holds on every disk, full or not.
What counts for the next one is what others wrote after it. What it wrote itself does not count: the first frame of its
segment, which has the programs of all components of the run, and the bodies that are written again. So 0 bytes count
after each, whatever the snapshot, the programs, the number of instances and the 16 MiB or 4 KB are. A body that was
written again counts once it has left there. The first frame of a segment that is made since the disk was full counts as
written by the one whose append found no room, and that of a start as written by the start, with its seals. It follows
that the work is bounded by what was written:

- *Those that are made.* The next one comes when more counts than the last snapshot is long. Each byte that others write
  counts once, and that of a body once more at the most, when it leaves. So all snapshots but the last one are together
  shorter than twice what others wrote. While the disk is full each is at most about four times as long as
  what it gives back, or that is 1 MiB and more.
- *Those that are not made,* since there is no room or nothing to win. Each costs the making of the snapshot in memory,
  and what was written of it is deleted. None is tried again by the time alone. The next one comes after a commit, once a
  quarter of that snapshot was added, or of what makes a compaction due if that is more. So these snapshots, but the
  last one, are together no longer than four times what was added. On a full disk there is one try more when a cheaper
  step gives something, and one each time that the answers `full` have cost as much as it lacked. A disk that becomes
  full, or has room again, gives one try more.
- *A start* counts all that is there, with its own first frame. So it gives one compaction more at the most.

Gates: `edges` of `test/log-engine.ts` plays a host that compacts as soon as it may, with no least size, and holds the
first bound and the 0; `components` of `test/store-folder.ts` counts them in a folder on a full disk, made and not made,
and the steps that are tried at rest and in a number of answers. `back` of `test/log-engine.ts` has the steps of the
table: each case is crashed before every file operation, killed there, and goes on with each operation failing in its
turn. Then random frames on a disk that is full again and again: each time that no step gives anything back the gate
measures every file, and finds none of which the table says that it goes.

**What the store does needs a little room itself:** some hundred bytes for a frame that takes something away, and the
snapshot, which is as large as all that is alive without the bodies. The reserve is that room while a run goes on. A
start has no reserve, since it deletes what the run before it kept, and makes its own with the first log that it finds
when there is 1 MiB. Until then it has what the disk has. Where that is used up everything is answered `full`, nothing
is lost, and it goes on as soon as the disk has room.

**A start on a full disk** goes on. It writes its lock, the first frames of its segment and its marks: 2 to 4 KB in
bytes for two small components, and more in blocks of the file system. When it finds no room even for these it is refused
(`runtime.store_unusable`), and the error says how much it needs: 64 KB and twice the records of its programs, which is
more than any start takes. What the host writes then is the clock alone, when nothing is to be changed. If that is
`full` the start goes on all the same, the time is on record with the first frame that finds room, and nothing leaves by
age before. A start that has to change something (to make a log, to register a group, to set other limits) and finds no
room for it is refused with the log and the size.

**Another program has the reserve open,** as a virus scanner or a backup may on Windows. Then it cannot be deleted, or
its room is free only when that program closes it. That is no end of the run: the answer is `full`. When there is room
again the run makes a reserve with a second name, `tmp-g-…-ROOM.k`, and the first one is deleted by the next
compaction, or the next start.

**A frame that was torn by the full disk is never read later as whole.** What is there of it lies behind the seal.

- *Once `full` is the answer,* the seal is durable, but for the case below in which it is owed. A start reads the old segment up to it and no further, whatever
  the bytes behind it are. It takes the length from the first frame of the next segment, and that frame has a hash.
- *Before that there was no answer.* A crash between the append and the seal leaves the old segment as the last one. A
  start judges its tail as after any crash. A part of a frame is void, and is sealed by that start. A whole frame
  applies, as it does today when a run is killed between its append and its answer: the one who sent it was told
  nothing.
- *The next segment finds no room either,* since another program took the room of the reserve, or has it open: `full` is
  the answer, and the seal is owed. The part that is there is cut off, and where that gives the room the segment is made
  at once. Else nothing is written behind it, and the next commit makes the
  segment before anything else. A start in between has the second case, and the part is no whole frame. Only if all
  bytes of the frame are there does the run end with an error and no answer: then the second case holds.
- *Any other error of the disk* at an operation of the seal ends the run, with no answer. Then the second case holds.
- *The `fsync` says that the disk is full* (some file systems say it only there): the run ends, as before. After a
  failed `fsync` nobody knows what is on the disk, and trying again does not say it.

The gate `full` cuts the append at each part of a frame, lets each operation that follows fail in its turn, with both
"no room" and "input/output error", and crashes each of these runs before each of its operations. It has the cases of a
reserve that another program took or has open, of a whole frame with "no room", and of a start on a full disk.

*What the host is told:* once, that the disk is full, and once, that there is room again. And once, until the files are
written anew, how much room is missing for the step that would give some back, where the reserve is not enough for it.

**A file of the log that something else deletes while the service runs.** Who looks for room may delete a file of the
folder by hand. No start reads the log without one of its segments (section 5). The run that serves does not read them
again, so it goes on, and a full disk shows it the loss: the cut of a torn frame does not find the file. What the
segment said is still in the memory of the run. So the files are written anew at once: a snapshot takes the place of
the segments, and the next start has everything. This comes before the steps that make room, and nobody asks whether
it gives back more than it takes. It has the room of the reserve too, which is made again after it, whatever came of it.
The host is told which file it was, and that no start needs it any more. The torn frame is cut off all the same, by the
second name of the file: as long as that one is there, its room is taken.

- *Where there is no room for it* the host is told how much it takes, once for the same files: to make that room outside the
  folder, and not to stop the service before it says that it is done. It is tried again by the time, and not as messages
  come, since the host may send nothing before it is told: a second after the last try, or nine times as long as that one
  took if this is more. So these tries take a tenth of the time at the most.
- *A stop in that time* tries it once more, and tells the host if nobody makes up for the file any more. After that, or after
  a kill, no start takes the folder. But as long as `body-n` is there nothing is lost: it is the same file, and with a copy
  of it under the name `log-n` a start has everything.
- *Where the second name alone is gone* it is made again, as above.
- *Where both names are gone* the bodies are lost, since the run has their hashes alone. The host is told how many
  messages that are, and that no start takes the folder without that file: at the next compaction at the latest, also
  where no file of the log is missing beside it.

It costs the pause of one compaction: about 25 ms with 1,000 messages in the logs, 0.1 s with 10,000 and 1 s with
100,000, and 0.2, 2 and 21 MB of the disk for the snapshot. Where no file is gone it costs nothing. A notice alone would
save nothing, nor would the end of the run: the start after it is refused. What is open about it is OS-11.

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
| has a component whose program has other handlers | refused, `runtime.store_other_program`, and the text has the line for `replaces` | with `replaces: { name: id }` it goes on |
| has a component whose program has another contract | refused, `runtime.store_other_program`, and the text names the first difference, `replaces` or not (below) | under another name the program begins, and the logs stay |
| was opened by `openComponents` once, and is given to `serveDurable` | refused, `runtime.store_shared`; it names `serveFolder` | |
| has a component that is *not* given | nothing: it stays as it is, and the logs stay. What a group of it has not done stays waiting | |

A component's program is the one that made *its* last commit. A run that served it and made no commit does not count
(D-EVO-1). A log has no program on record, so that it can outlive every one of them; whether a contract fits it is
asked when a port is bound.

### What the record of a program says

**`replaces` stands for the handlers alone, after an upgrade of vizlang as on one version.** A stored state has the ports,
the timers, the properties, the goals, the fault budgets, the date clocks and the timelines of its program *by their
places*, and its variables, the states of its protocols and its messages by their names. So another contract reads another
state from the same bytes. Before this rule a start after an upgrade took the host's word for it, since the data of a
module may be written in another way by another version. What that did, as seen with programs served over HTTP:

| Another contract | What happened after the upgrade, with `replaces` |
|---|---|
| the same two ports in another order | a client's first message was answered 409, as one outside the protocol, and an answer that was not delivered yet stayed so for good |
| two timers in another order | the one that ran was taken for the other, and never fired |
| two properties in another order | each went on with the count of the other: with five `Add` behind it, the first `Last` broke `at_most 2 cli!Last`, and its step was answered 500 |
| `dead_letter 5`, now `dead_letter 2` | a breach, told of a broker that had kept the rule |
| `n: int[0..1000]`, now `n: int[0..3]` | a value of 6 stayed in `n`, and no proof holds of such a state |
| `dedup`, `per`, a port or a property that is new, or a variable with another name | each instance that was there answered 500 to its messages |

So the record has the *form* of the program beside its id (`store/form.ts`): everything of the contract by which a state
is read, or on which what is proved of it rests. By name and in order: the service and the component; the key of `per`;
the variables with their types and bounds; the timers; the date clocks and the timelines; the ports, each with its
direction, `log on`, `redeliver`, `dead_letter`, `dedup`, `max`, its senders and its whole contract; the properties, each
with its whole body, so that one of the same name that counts something else is another one; the goals; the fault
budgets; the external predicates; and the lag of the timers. A start compares it, and the error names the first
difference, in words of the program. Some of these changes do no harm that was seen (`dedup` taken away, say). They are
refused too: a rule with exceptions is one that nobody remembers.

*What is not in it, since it is of the handlers:* what they do, which messages have one, the value that a variable begins
with, the definition of a read, and the most messages that one step sends to a log. (The room of a log is asked at each
start with that number as the new handlers have it.) One change of a handler is a change of the form all the same: the
first `now(D)`, or the first timer at a date of D, gives the state a clock. *Nor is the release of a zone's rules:* each
instance has their hash, and is refused by itself where it is another one (item4-proof.md, 5.8).

*The texts stay as they are for ever,* since what a version wrote is compared with what a later one writes. So the file
writes them itself, in numbers, and calls nothing that prints a type or a property for a person. A text says what the
program has, and nothing of what it does not have: what a later version adds to the language is then in no record of a
program that does not use it, and a kind of thing that a record lacks is one that the program had none of. A kind that
only the record has is of a later version, and refused. The gate `form` of `test/store-folder.ts` has the texts of three
programs letter by letter (`test/store-form.txt`), which have every form of the language. It changes every value of the
data of their modules and turns every list round, and each time the form is another one. A change of a text takes the next
`format` of the record, and a reader of this one.

*Request clauses, reads and senders* (`key fresh` among them) are in the form already. The durable runtime takes no program
with them yet. When it does, each has its row in the table of the gate `program`.

*What it costs:* 0.5 to 1.9 KB for a component (the ten examples), in the first frame of each segment and in each
snapshot. The reserve for a full disk (section 6) holds 1 MiB, so that frame has room in it.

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
- *A damaged last frame* stops what its header names: the one instance, of the one component, and those logs of the frame
  that were there before it (`quarantined()`, `doubted()`). An instance of the same name in another component goes on. So do the other logs.
- *A breach of a log* (its check fails) stops the log for every component that uses it: no step that changes it is made.
  Steps of their instances that do not touch it go on. That is for the runtime to do. The store names the log. Every
  opening asks the check of every log, so such a log is told and stopped by each later run from its start.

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
  *The host is told when it is felt:* when reading the store at a start, or writing its files anew, took more than a
  second on this machine, a notice says how long, how many records the logs have, and that an age or a room that lets
  more of them leave makes it shorter. It comes again at twice as many records. Where the logs have no record nothing is told.
  *Nothing is said of a `room` by its number:* it is in bytes, and a record counts with 256 bytes and more. So 100 MB of
  room is nearly 400,000 records with a body of a few bytes, and 10,000 of 10 KB. A notice from the number would be
  wrong for most, and one that is measured is right on every machine.
- *The check of a log costs 4 µs,* with 100,000 records as with 1,000: the sum of what is there is kept as the records come
  and go, and made once at an opening, which is the row of the hashes above. So an opening asks it of every log, and a run
  before each change of one, for nothing that shows.
- *A commit* has beside its state and its `fsync` a SHA-256 and a short text for each thing that it changes, twice: once
  by the one who commits and once by the store. An append costs 0.17 ms in all here, with its frame.
- *A program without a log* pays nothing: its commits take the way that they took, and no body is hashed twice.

## 10. What was run

| Gate | What |
|---|---|
| `test/log-store.ts`: `model`, `sum`, `fence`, `clock`; 48 mutations | The reference model against a second writing of the definition, on random frames. Then a store that breaks its promises: each thing of a log changed, lost or repeated; each case of the table in log-proof.md 1.7; and random runs in which any part of any commit applies late, twice or never |
| `test/log-engine.ts`: `model`, `crash`, `full`, `fence`, `parts`, `edges`, `form`, `back`; 124 mutations | The engine beside the reference model, on the emulated file system and in a real folder. What each gate does is at the head of the file |
| its gate `killed` (`--real`) | a process that appends, compacts and writes bodies again, killed 40 times at random moments |
| `components` in `test/store-folder.ts`; 69 mutations | the table of section 7, a full disk, what makes room on it and how often that is tried, files of the log that are deleted there, by one name, by the other or by both, with room for what makes up for it, without, and at a stop, also one on which a run was killed and the next one starts, and a file system without second names, in real folders with the durable runtime |
| `form` and `program` there; 7 and 15 mutations | the record of a program: its texts, and 37 pairs of programs, each after an upgrade and on one version; those that are refused, also in a folder of several components |

*The crash points that were asked for.* A commit that pushes out a held message; the time between the second name and
the frame that needs it; the time between the last reader of a body and the deletion of its name; a compaction; the
bodies written again; and each operation of a full disk, with the cut of a file and what makes room. At each, the run is cut before the operation, and what the
disk may have kept of the unsynced writes is tried in many ways. The recovery has every answered frame whole, no
frame twice, every body that is needed, and no file that nobody reads; and it goes on from there.

*Not run:* a real loss of power. Section 5 has the argument.

## 11. Open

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
- **OS-5. A program that gains or loses `log on` begins anew.** A folder refuses it (`runtime.store_other_program`), also where its instances owe nothing. The state has another form there: an
  instance keeps the conversation of a port that appends only without the word, and with it a message in hand is on record in the log too. So to let the new program go on needs a conversion of
  the stored state, for each of the four changes (the word gained or lost, by a port that reads or one that appends), which is refused where a message waits on the queue, is in hand, or has
  a client that waits for its answer; and a proof that each converted state is one that the new program reaches itself. Until then it takes another name in the folder, and the logs stay
  (docs/guide/logs.md, "When the program changes"). *Recommended:* the conversion for a port that appends and gains the word first, since a service that exists comes to a log that way.
- **OS-7. A loss of power in an unanswered frame stops its log until somebody acts** (section 5). Ways to tell such a frame from one that was answered: (a) a sector of it that is all zeros, where the file has its full length, was never
  synced (P2, P3): the text of a frame has no zero byte, so no form changes. It rests on a disk that does not give zeros for a sector that it has lost, which has to be said and weighed; (b) the next frame, or a mark in a second file, says
  that the one before was answered: a mark that is not synced proves nothing by its absence, and one that is synced doubles the cost of a commit. *Recommended:* (a) in 0.2.x, with its proof beside point 1 of the claim and the images of the gate `crash` for it.
- **OS-8. What is over by age can use up the last room of a full disk.** Each record that becomes too old gets a frame of its own, or shares it with the few that are due at the same moment: about 385 bytes for the frame, and 42 for each
  record. Where bodies that are needed are the most of what the segments have, no compaction can follow, and these frames win nothing. Measured before a few short bodies no longer held a file (section 6): with 400 records that stay and 27 KB of room, the room was gone within a second, in about 60 frames for 97 records, and
  17 records past their age stayed until there was room. Nothing is lost by it, and a compaction that wins nothing no longer takes a part of it (section 6). Ways: (a) while the disk is full, the run takes away what is over by age in one frame for each beat,
  with up to 256 records, in place of one as soon as a record is due; the 97 would take 5 KB; (b) the clock is then put on record with such a frame alone; (c) the store keeps the last part of the room (64 KB of the reserve) for the frames that
  let a whole file go. (a) and (b) are in the run (`ages` and `beat` of log/reader.ts), (c) is in the store. *Recommended:* (a) in 0.2.x, since it is small and changes no form; then (c), which is the one that gives a bound, with a gate that fills the disk to the last byte.
- **OS-10. On a full disk what is of no use stays where the step that lets it go takes more than the reserve has** (section 6). Once there is room again it goes when 16 MB of messages have come, or as much as the last snapshot if that is more. If
  the disk is full before that, it stays. Nothing is lost by it, and the host is told how much is missing. Ways: (a) when the disk has room again after such a step found none, the files are written anew at once, and not after 16 MB. The room for the snapshot and for all
  the bodies has to be asked for first. Tried without that, with 1 MB made free beside 9 MB that were of no use, the snapshot took that 1 MB and nothing went; (b) the reserve is as large as such a step takes, which is known from the last snapshot and the files.
  This alone gives a bound, and it takes that room on every disk. *Recommended:* (a) in 0.2.x, since it changes no form and costs nothing on a disk that has room; (b) with the larger sizes of 0.4, where a snapshot is longer than 1 MiB as a rule.
- **OS-11. A file of the log that something else deletes is met by the cut of a torn frame alone** (section 6). A closed segment without one, a snapshot, and any of them while the disk has room: the run does not see that they are gone. It goes on, and its next
  compaction makes up for it with no word, since that puts a snapshot in the place of them all. A stop or a kill before that leaves a folder that no start takes, and where the segment had bodies these are there, under its second name, with all that the segment said. Nothing in VIZ deletes such a file. Ways: (a) the run lists the files with each answer `full`,
  when somebody is most likely to look for room, and at a clean stop, when the state is in memory still: one listing each; (b) it holds each of these files open, and asks for its names before each answer: one `fstat` for each file, and a commit that gets slower with their number; (c) as (a), and one listing
  a minute; (d) a start reads a segment by its second name where the first one is gone, in place of the copy that section 6 asks the host for. It gives no name back, so Lemma E2 stands; to be shown is that no start takes a file for a segment that a later run has covered.
  And where the second name alone is gone while the run serves, a body of that file is not read until the next compaction or start, which make the name again: who asks for it gets an error, though the first name is there. Way: (e) a read that does not find the second name makes it again, as a compaction does.
  *Recommended:* (a) and (e) in 0.2.x, since they cost nothing where nothing is wrong and change no form, and what makes up for the loss is there; then (d), which is the only one that helps after a kill.
- **OS-9. Who reads a stopped log from outside is not told: closed.** `read` of the handle is refused, with the reason that an append gets, so the place of the reader stays where it was. With `{ damaged: true }` an operator gets what
  is there, and the answer has `damaged`. Cases and mutations are in `test/log-host.ts` (gate `start`).
- **OS-6. Not every line on standard error names its component.** Of several components in one folder, a notice and a breach have the name of theirs before them where no hook of the host takes them. What has not: an
  error of a timer without `onError`, one of a request without `onRequestError`, a breach of the store that a restart finds, a hook that threw, and a stop record that could not be written. An operator sees
  the instance, and has to know of which component it is. Ways: (a) `serveFolder` gives the name beside the internals of the log, and each line of a service, of the adapter (`http.ts`, `http-frontend.ts`) and of the
  runtimes under it (`durable/index.ts`, `index.ts`), is written by one function that has it; (b) `serveFolder` gives each component hooks that write, which would change the way that an error takes, since the runtime asks whether there is one. *Recommended:* (a), with a case for each of these lines.
