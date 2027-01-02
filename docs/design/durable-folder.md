# A store in a folder: the public form of the durable runtime

Status: form A, with `create` for the first start, is the public form of 0.2 (accepted by the owner, 2026-12-29). The code is `packages/vizlang/src/runtime/store/folder.ts` and `serveFolder` in
`src/runtime/http.ts`; the tests are `packages/vizlang/test/store-folder.ts`. What a user reads is in docs/spec.md, "A service
that keeps its state in a folder".

## 1. The gap

`serveDurable` asked for a `store` and a `generation`, and the package exports nothing that makes either. By hand, as the tests
do, a host owes the store seven things, and each one that it gets wrong takes a theorem away:

| what a host owes | why (the document) | what goes wrong without it |
|---|---|---|
| the lock taken before the engine opens, and the generation from it | R1, Lemma G0 (durable-op6.md 2.1, 5.2) | two runs of one generation, which nothing fences |
| a nonce of 128 random bits for each run | NU (durable-proof.md 5.6) | two commits with one key |
| the stop record, then the engine closed, then the lock released | R6, Fact S | a later run beside one that still sends |
| a run that the engine's failure or a later run ended, ended for the host too | 6.4 | a process that lives, holds its port, and answers nothing |
| the instances that recovery names (`report.quarantined`) left alone | Q12, OP-7 | a step on a state that may lack an acknowledged commit |
| compaction | 6.6 | a log that grows for ever, read whole at each start |
| the same program as before | Theorem 1 is of one program; D-EVO-1 | the state of one program under the handlers of another |

The runtime read none of `report.quarantined`, and nothing called `compact`: both were left to a host that had no way to know.

## 2. The forms compared

- **A. `serveDurable(generated, { folder, peers })`.** The host names a folder. It never has the lock, the generation, the engine or
  their order. The service ends whole (`close`, or `ended` when it ends by itself).
- **B. `openStore(folder)`**, which gives `{ store, generation, close }` for `serveDurable` or `DurableRuntime`. It has a use beyond HTTP.
  But the host closes two things in one order, may give one store to two runtimes, may go on after one of the two has
  ended, and has to pass the program twice (to be checked, and to be served). The types of the store become public: the engine could not
  change in 0.4 without a break.
- **C. `DurableRuntime` and `Engine` exported.** All of section 1 is the host's.

**A is the decision.** It has three options (`folder`, `create`, `replaces`) and one field (`ended`), and exports no new path. The form with a `store` and a `generation` is no longer public: neither is in the types, and a host in plain JavaScript that gives one is refused with a text, not passed over. VIZ's own tests
still use it, through `src/runtime/http-store.ts`, which no path of the package's `exports` reaches (`ownStore`). B can be added later under a path of its own, for a
host with another transport, on the same `openFolder`; A does not change then. Nothing of A shows a type of the engine.

## 3. What each guarantee rests on

- **One run acts at a time.** The lock refuses a start while its owner lives (`runtime.store_in_use`). When the judgment "the owner is
  dead" is wrong, the new run's fence ends the old one (Lemma D of durable-op6.md): a delay, never two that act.
- **Whether the owner lives.** A pid alone is not enough. A service in a container has pid 1 at each start, so a killed one would
  find its own number alive and never start again; after a restart of the machine another process may have the number. So the lock
  records which process it was. On Linux: the boot's id and the start of the process in ticks since it, from `/proc` (a process
  that ended and is not reaped is dead). On Windows: a named pipe of the run's nonce, held from before the lock is made, which the
  system closes with the process. On another system the pid is all there is: a number given again refuses the start, the
  safe side, until that process ends.
- **Two containers on one folder** cannot see each other's processes: the later one takes the folder and the earlier one is fenced and
  ends. Neither state nor an answer is lost.
- **The folder is the one that was locked.** A path may come to name another folder: a link is pointed elsewhere (`current`), or `data` is moved and a new one put there.
  The path is resolved once, at the start, to one without links (`realpath`), so a link that is pointed elsewhere changes nothing for the run that serves. Then each operation that makes, links or deletes a
  name asks first whether that path still names the same folder (its device and file number), and each one that reads asks it after (`HeldFolder`). If not, the run ends
  (`failed`, `runtime.store_moved`) and changes nothing there. What is left between a question and its operation:
  - *Linux:* nothing. The folder is held open, and each name is looked up in it (`/proc/self/fd/N/name`), wherever it was moved. So such a run also writes its stop record and releases its lock, in the folder that it served.
  - *Windows:* nothing once the run has a segment open: the system refuses to move a folder with an open file in it. Before that (from the lock to the first file of the fence, which is open before it has its name) the time between a question and its operation is left. What is deleted then is lock files and temporary files: of another store, a
    temporary file whose link then fails, or a lock file that is no longer the highest, which is a delay (Lemma D).
  - *Elsewhere (macOS, or Linux without `/proc`):* the time between two system calls. A name that is made there does no harm to a log: a link fails, since its source is not there; a temporary file is left; a mark `RUN-g` or
    `LOCK-g.released` can make a start refused, or a run fenced. A deletion there could be of a segment of the other store. It takes an exchange of the two folders in that very moment; to close it takes `openat`, which Node does not have.
- **The newest file of the log is there** (`Engine.lost`). A log says by itself that a file in its middle is gone, and not its last. Three things in the folder say it, each made only once that file is durable:
  `BASE-M` gets its name after `log-(M+1)`; `tail-K-L.viz` after a segment above `K`; and `RUN-g`, the mark of the run `g`, and `STOP-g` after a segment of generation `g` or a later one. For `RUN-g`: the run makes it once its fence
  answered `ok`, before it serves, and only then deletes the marks before it. For `STOP-g`: a run writes its own after its fence, or when the fence found a later segment; the operator's is written by a run that has fenced, for a generation
  below its own (`stopRuns`). The generation of the last segment only grows (Lemma E1), and a segment is deleted only once a later `BASE` has its name. So no run, killed between any two operations, leaves a folder where a mark, a stop record, a
  side file or a base is ahead of the log, and one that is found so has lost a file (`runtime.store_damaged`). The other way: a segment with a commit in it is the newest of a run that fenced, so its mark is there, or that of a later one, or a base just below the segment.
  Without its newest segment a folder is therefore taken only if that segment had no commit: it was made by a fence, or by a compaction, that was killed before the next operation. The gate `kills` asks both of every folder that a sequence of runs leaves. A lock file says
  nothing: a start may be killed between its lock and its fence.
- **The newest file of the log is whole.** A run that stops writes in its `STOP-g` where its log ended: the segment, and its size up to the last commit that was answered, with a hash over them and the store's id. Each of those commits was made durable before its answer, and the run commits nothing after its stop, so a
  segment that ends before that size has lost commits (`runtime.store_damaged`). A last frame that is whole, and fails its hash, counts as there: it goes to a side file and its instance is quarantined, as without a stop record, and the others go on. It is asked at the fence that seals the segment, and not again: from then on
  the seal says how long the segment is, also once the side file was moved away. A stop record of a run that was fenced says nothing of it, nor does one of the operator; nor does one whose hash fails, so a damaged record refuses no store. What is cut after that size loses nothing and is not told: the `CLOSE`
  frame, or a commit that a full or failing disk cut, which was not answered: a run that ends for its disk writes this record too, if the disk still takes so small a file.
  - *With no such record* (a kill, a loss of power, a disk with no room for the record either) a log that ends within a frame is told by the next run that fences, and served. All of those leave it, and none of them loses an answered step, so the notice asks for nothing, and warns of an older copy, which lacks steps for certain. The start cannot
    tell them from a file that was cut later by something else: nothing in the folder says how far the log was answered. One cut exactly between two frames reads as a log to which nothing more was written. That takes a disk that loses what `fsync` said it had, which is assumed not to
    be (below), or a copy that was not whole; to see either takes a value kept outside the folder (D-STO-10, section 5, item 2).
- **What an operator is told to do loses nothing.** Each notice and each refusal is held against that. An older copy of the folder is never the first advice: it lacks each step that was answered after it was made. A damaged store is kept, whatever is served in its place. A lock file that cannot be read is no damage of the store, and the error names the one file to delete:
  the generation is in the log. A lock file that names no owner (no pid above 0, no nonce) is one of those. An error of the disk, and a compaction with no room, say to delete nothing here. The notice of a side file says that its commit counts as not made once the file is away. A folder that was moved is to be started where it is now, not at its old path.
- **A lock that was deleted by hand** while its process lives makes room for a second start of the same generation, against the word of the error. The fence decides: one of the two makes the segment of that generation, and the other is refused (`runtime.store_in_use`). The one that is refused leaves nothing that speaks for the other: a release mark is
  made only beside a lock that has the run's own nonce, and a stop record is not written for a generation that the last segment gives to another nonce (it would say that the run that serves has stopped, against Fact S of durable-op6.md). What is left is a delay: when the start whose lock was deleted is the one that serves, no lock speaks for it, and the next start
  takes a higher generation and fences it. Nothing is lost, and no two act. To close it, a run would look at its own lock before each commit, and end when it is gone: one more call for each step, to end sooner what the next start ends.
- **No store is begun but by the host's word** (`create: true`; without it `runtime.store_missing`). An empty folder in the place of a lost one (a volume that is not mounted, a wrong path) would begin a new store, and take again what the old one had answered. Refused is the default, since who does not know of the option is then safe; it costs each first start one word.
  - *When.* There is a store from its first `log-000001.viz` or `BASE-M` on. The first segment gets its name whole and durable, at the fence, before anything is served or answered. So a folder with neither holds no answered step, unless files were deleted from it: a mark, a stop record or a side file with no log says so (`runtime.store_damaged`, with `create` too).
  - *Without `create`* the start only reads: a folder that is refused has the same bytes, and one that was not there is not made. *With it*, the last folder of the path is made if it is not there, and not its parent: a parent that is missing speaks for a volume that is not mounted.
  - *It is asked three times:* before anything is written; again under the lock; and before the first segment. A start that found a store, and finds none under the lock, is refused with `create` too: the files went meanwhile, and a second store is not begun in the place of the first. The time between the last question and the link of the segment is left; it takes a deletion by hand in that moment, under the lock of a run that lives.
  - *Two first starts at once:* the lock lets one through, and the other gets `runtime.store_in_use`. In two containers, the fence decides (Lemma D), over one log.
  - *A first start that was killed* leaves temporary files, a lock file, or both, at each of its operations before the first segment. The gate `kills` starts on each such folder: refused without `create`, with nothing changed, and served with it. From the first segment on it is a store, and is opened without it. One that lives, and has no store yet, is `runtime.store_in_use`.
  - *What it cannot tell.* A lock file with no other file is what a killed first start leaves, and also what is left when someone deletes the log, the bases, the marks, the stop records and the side files, and nothing else. The refusal says both; with `create` a new store is begun there, and told. A release mark is not proof of a store either: a first start that was refused later leaves one.
  - *The more exact refusal comes first*, with and without `create`: files of others and a file in the folder's place (`store_unusable`), damage, also a lock file that cannot be read (`store_damaged`), a later format (`store_format`), another program, a folder that was replaced (`store_moved`), a live owner (`store_in_use`).
- **The folder itself is on the disk.** Its entry is one of the folder that it is in, so FS3 asks for a sync of that one too: without it a loss of power could take the store away whole, though each file in it was synced. A start that finds no store syncs it before it writes anything, whoever made the folder (a start that was killed,
  the host); where a store is, a start before has done it. The entries above that one are the host's, as is a link that the path goes by. On Windows it rests on NTFS's journal, as that of a segment (6.8). When the process may not open the folder above (`EACCES`, `EPERM`), or its file system syncs no folder (`EINVAL`, `ENOTSUP`): a folder that this start made is taken away again,
  and refused (`runtime.store_unusable`), since the guarantee cannot be had; over one that was there, the start goes on, and tells the host what to do if it was made just now, since it cannot be known, and a folder that a system gives to a service often has such a parent. Any other error refuses the start. A folder is taken away only while it is still the one that was
  opened. The gate `parent`, on systems that sync a directory.
  - *A volume of its own* (`st_dev` differs from the parent's): the entry in the parent is the place where the volume is mounted. The volume holds its root by itself, and which volume comes to that place is the host's to say, at each start of the machine. So no answer of the parent refuses the start or is told. It is asked all the same, since a subvolume of btrfs has a
    device of its own too, and is an entry of its parent; there an answer that is an error is not told.
  - *A folder bound to another place* (`mount --bind`, a folder of the machine given to a container) has its entry where it comes from, which this process does not see. With another device it is as a volume; with the same one it is not told from any other folder, and the parent of the place is synced, which does no harm and proves nothing. That the entry at its source is durable is
    the host's part in both cases, as are the entries above; no start says so, since none can know. One that has been there since before the machine last started is.
- **The generation is above every one that fenced the store**, by the lock files, or by the log when those were deleted by hand (`above`).
- **What was answered is on the disk.** `fdatasync` before each answer (6.4), given FS1 to FS3 of durable-op6.md 4.6. The folder is tried at
  each start for what can be tried: an exclusive hard link, and a link count of 0 once an open file has lost its name. A file
  system of a network is refused where the system names it (Linux: the number of `statfs`; Windows: a path that resolves to a share). What cannot
  be tried stays assumed: that the disk keeps what `fsync` says it has. On Windows the entry of a new segment rests on NTFS's journal (6.8).
- **A store that a later version wrote is no damaged one** (`runtime.store_format`). Each file of the log, and each snapshot, begins with the number of its format, which no later format changes the place of (durable-proof.md 6.3). A start that finds the folder taken by a later version asks for it before it writes anything, the lock included. A run of this version that a later one takes the folder from ends as at any fence, and changes no file of the other; it writes its own `STOP-g` there, and one that was held still can leave a `RUN-g`, a segment or a base of its own. Why these are harmless, and what every later format has to keep for it, is in durable-proof.md 6.3.
- **A store that cannot be read whole is not run** (`runtime.store_damaged`). The looks before the fence find the damage, so a
  start that is tried again and again writes nothing to such a folder but its lock.
- **An instance whose last commit may be lost takes no step** (Q12). It is the last only if nothing is behind it: with bytes of a later append there, the store is refused as damaged (6.5 step 3), since answered steps of other instances may be among them. No kill leaves that; the gate `behind` tries each append of a log, cut and with its sectors lost. The engine names it at the fence (`Store.quarantined`), and the
  runtime quarantines it as it does one whose check fails: `onStoreBreach` has it, its requests are answered 500, and the others go on.
- **The program** (D-EVO-1). An id of the program is made of two hashes: its *shape* (the contracts, the properties, the
  variables, the timers) and its *code* (the text of the handlers as it is written, but for the end of its lines). Each segment names, in its `SEG` frame, the program of the run that made it, and
  a snapshot names the one whose state it is. The state is of the program of **the last commit**: that of the last segment with a commit in its valid part, or with a side file (a commit that may have been answered), else that of the snapshot; a store with no
  commit has no state, and is of no program. Another id is refused (`runtime.store_other_program`). `replaces: ID` is the host's word
  that every state of the program named is one that this one may start from. It holds for that program alone, so it can stay in a
  configuration and says nothing of the change after it. It stands for the handlers alone, after an upgrade of vizlang as on one version: with another port, property, variable or timer, or the same ones in another order, the program is refused
  whatever `replaces` says, and the text names the first difference. The shape does not say it, since another version may write the same contracts in another way: each segment has them in a text that no version changes, the *form* (log-store.md, section 7).
  - *No file of its own.* The name is durable with the segment, so before any commit in it: there is no moment, and no kill, between a commit and the record of whose it is. A run that takes no step (a port in use, a kill, a service that nobody asked) leaves the
    folder to the program that was there. Its first commit makes the state its own; the host is told then, with the id for the way back.
  - *It is asked for twice.* The look before the fence refuses another program with nothing written but the lock. Between that look and the fence, a run that this one does not see (another container, or an owner that was wrongly judged dead) may have stepped: the old program,
    started again, could then go on from a state of the new one. So it is asked again after the fence, of the log that the fence read. No commit of an earlier run can be valid after that reading (Lemma E2), so the answer holds until this run's own first commit. A
    start that is refused there has fenced the other run, which ends: a delay, as with any two runs that do not see each other. It has taken no step, so the state stays the other's.
- **The end.** `close` ends the adapter (every answer, timer and hand-off), writes the stop record, closes the engine, and releases the lock. A
  start that fails does the same, so it leaves no generation that a tombstone waits for.
- **A run that ends by itself** (a later run took the folder; a peer refused its generation; the disk failed, or another of the ways below) frees its port and its folder,
  tells the operator, and resolves `ended`. (An adapter that a connection of the host's keeps open does not hold these up: the run has stopped and writes nothing more, so after a second the folder is freed and the operator told; `ended` alone waits.) It is not started again in the process: after a failed `fsync` only a new recovery knows
  what is on the disk.
- **What `ended` says is true of each way to end** (gate `ends`, which has their texts; and gate `endings`, a table of states: what ended the run, who has the folder, whether its files can be read, what came next, a `close()` or a peer's refusal, and which call finds another folder at the path, each combination made and compared with one rule). A stop by the host (`runtime.stop()`) is `closed`. What ended the run first is what `ended` says: a `close()` that comes after, in the same turn too, changes nothing of an end that the store knows, and where the store still asks who has the folder, or an error of the runtime's own cut the asking, it asks at once, for the last time, since a close waits for nothing. For any other end (the writer's check, which a later run fails and so does someone who deletes the files; the disk; an error of the runtime's own, also one in the very check that would have found the later run) the log is asked
  who has the store (`Engine.heir`): a generation above this run's, or a segment of a later format, is a later run, and the end is `fenced`, whatever this run met, since a host that starts it again would fence that one in its turn. `failed` is said only after a whole reading with no later run: a later run may compact between a list and a read, so the log is listed again when a
  file went meanwhile, and once more before "none" is taken, 64 times at most. When no reading is whole (the disk gives no list, say) it is asked again in later turns, six times in about a second and a half: a disk that is good again gives the true answer. The engine refuses each entry meanwhile, so nothing is served. Then the end is `fenced`, the side that harms nobody, and says that it is not known. The question counts as put off only once the timer is set: where a full stack cuts that call too, the next operation asks anew. An own error in the asking itself puts it off once more, to the last time, or answers in that turn; it never goes round. Only where a full stack cuts that too, once the runtime has stopped, does `ended` wait for the host's `close()`: the error then comes out of the call that stopped the run. A later run whose stop record is there has ended: then a start is right. That is said only if a second list has the same names as the first, and no lock above that generation without its release mark: a run locks before it fences, so at the time of the second list no run above it was under way. With such a lock it is `store_taken` when its owner is known to live (the start time of its process on Linux, its pipe on Windows), else not known, as always on macOS, whose lock has the pid alone (gate `unowned`, which plays that on any system); and so where no later run has fenced at all. What is left, and no reading of files can take away, is a run that starts after that list: the answer is of its time. Where the host then starts the service again, that start asks the lock as any does, and is refused while the owner lives. A peer's word that there is a later run (R3) is asked of the folder too, also when it comes while the folder is asked for another end; when none is there it stays `fenced`, not known. The three have a code each (`runtime.store_taken`, `store_taken_ended`, `store_taken_unknown`), so that no program reads a text. What was met is told with it, as is a stop record that could
  not be written. A folder that was moved is `failed` (`runtime.store_moved`), whichever call saw it, that of a lock too: it is asked for in the one place that gives an end. The files are asked where they are now, not at the path. An error that cuts the runtime's own stop does not keep `ended` from its end: the store hears of the stop all the same, and one that found the run fenced ends it in a turn of its own. A `close()` stops the run as `runtime.stop()` does, and what the store then reports is the end: `failed` with a notice where the stop record could not be written, for one.
  An error of what comes after that (the last writes as the files are closed) changes no kind, and is on standard error.
- **What only cleans does not end a run.** On Windows a program that has a file open (a backup, a scanner) may keep it from being deleted (`EBUSY`). Such a file is left, told, and tried again by the next compaction and the next start. Nothing reads it as a part of the log:
  a recovery reads the highest `BASE-M` and the segments above `M`; the segments up to `M` are deleted in increasing order, and the deletion stops at the first that is held, so that a writer that was fenced still finds its next segment, or its own gone (Lemma E2). A temporary name that is
  left is a second name of the open segment: the writer's check then asks for two names, not one. Lock files and marks count by the highest number.
  The price of that order is room: one old segment that is held keeps every later one that is covered, one more at each compaction. The host is told how many, each time that they have doubled, so a few times in all.

## 4. A stopped process, and the size of the folder

A process that is killed, by a signal with no handler too (Ctrl+C), is a crash, which the store is made for: nothing that was answered is
lost. What a clean end adds is the stop record: without it, what the killed run may still have been sending is held (R4, R6), a few tens of bytes for each
of its records, until the operator says that it ended (`service.runtime.stopRuns([g], { reason, log })`, the command OL of durable-op6.md 6.4). The package
installs no handler of a signal: that is the host's, one line.

The log is compacted once it is over 16 MiB and over the size of its snapshot, between two entries, in a turn of the event loop of its own. When it comes in time a folder has about three times
what was alive at the last one, and 32 MiB, and the files that another program keeps from being deleted. **That is no bound.** What the log grows by between the commit that makes it due and that turn is added: under a load of requests, those that were ready first (open item 8);
and with synchronous calls of `runtime.receive`, all that the host makes before it gives a turn, which nothing limits. The turn after them brings the folder back (gate `grows`: 300 steps in one turn, with a floor of 20 KB, make a log of 9 MB, and 0.3 MB remain). A compaction writes all that is alive, and nothing is answered meanwhile (open item 7).

It needs room for that beside what is there. It makes its two files, the snapshot and the next segment, before it changes anything; when one finds no room (`ENOSPC`, a quota, too many open files), the part that was written is deleted, the host is told, and the run goes on with the log
as it was. It is tried again once the log has grown by a quarter of what makes a compaction due, or of the snapshot that found no room, if that is more; so what the tries cost together is bounded by what was written (log-store.md 6). A disk with no room for a commit ends the run, as before (6.4). A killed compaction may leave a snapshot that fills the disk: a start deletes the temporary files of the runs that have ended
before it writes anything.

Recovery and a snapshot read and write files over
2 GiB in parts (`RealFS`). The engine holds the store in memory, as before.

## 5. What is open

1. **The id of a program is made at the start, from the text of its functions.** A compiler or a bundler that writes them otherwise gives another id,
   so a change of build tool asks for `replaces`. The solution: `viz gen` writes
   a hash of the program into the module, and the validator of PO17 checks it, which changes the module's form and rules R63 and R66 of po17-proof.md. Not done
   here: that proof comes first.
2. **An older copy of the folder, and another store of the same program, are not told from the store.** A folder with no store is refused (section 3), but these have one. The solution for both is a value kept outside the
   folder: the store's id and the least generation (item 6 has the same need), D-STO-10.
3. **The stop record of a killed run is the operator's to write.** Where the lock proves that the owner ended (Linux, Windows), the start could write
   it itself. That puts a judgment of this machine in the place of the assumption OL, so durable-op6.md 6.4 has to be proved with it first.
4. **A folder on macOS** has the pid alone (section 3). The solution there: a socket in the folder, as the pipe of Windows.
5. **A copy of the folder of a service that runs** is of no one moment. A copy is made while the service is stopped; `look` (durable-op6.md 4.7) can give a
   consistent one of a running service later.
6. **A peer that has taken a much later generation of this store** (its folder was put back from an old copy, or a forged fence under `peerAuth: "none"`) refuses this
   one with 412, and names the generation. Each start takes only the next one, so the service ends again at each start until it has passed that one. The solution: an option
   that says the least generation to take; the lock has it already (`above`).
7. **Nothing is answered during a compaction**, for a time that grows with what is alive: 0.35 to 0.95 s were measured with a snapshot of 33 MB, so 10 to 30 ms for each MB on such a machine, and seconds with some hundred MB. It comes each time that the log has grown by as much, so its share of the
   work stays the same; the wait of one request does not. The solutions, by what they cost: (a) the canonical text of each instance and record is kept in memory already, so a snapshot of the pieces as they are, with no parse and no encoding again; (b) the snapshot made in parts,
   between the entries: the roll first, then the instances one by one, each as of the roll (an instance that a commit is about to change is written before it), and the base linked at the end, which changes the order of 4.5 of durable-op6.md and its proof; (c) the writing in a thread, from the
   segments that are sealed, which need nothing of the memory; (d) a base for each group of instances, so that a compaction writes a part of what is alive. (a) and (b) together bound the wait by the largest instance.
8. **A compaction comes late under a steady load.** It takes a turn of its own (`setImmediate`) after the commit that makes it due, and the requests that are ready come first. With a floor of 20 KB, the largest segment was 0.18 MB with one connection, 0.37 with 4, and 1.1 with 16, which is about 120 messages
   past the due point. It came each time, and with the floor of 16 MiB that is a few hundredths; but no bound is proved, neither of the size nor of the room it takes, and for steps that a host takes with no turn between there is none. The solutions: (a) a hard limit, a second and larger size at which the commit's own turn makes the compaction, before the next entry is taken, which bounds the log by that size and one commit; (b) no
   new entry is begun once a compaction is due, until it is made: the bound is what was under way, and the wait of item 7 comes to all at once; (c) the parts of item 7 (b), one after each commit, so that the work goes on with the load and not after it. (a) is the smallest and enough for a bound; with (c) it is not needed.

## 6. Gates

`test/store-folder.ts`: `reopen`, `first`, `busy`, `cut`, `failed`, `idle`, `ends`, `endings`, `parent`, `grows`, `program`, `damaged`, `torn`, `unusable`, `compact`, `room`, `held`, `moved`, `kills`, `behind`, `names`, `said`, `format`, `heldover`, `faults`, `locks`, `fenced`, `disk`, `parts`, `owner` and `operator` on the
sources, with a mutation for each rule; and the package itself, packed, installed offline in a folder of its own, with a module of `viz gen` and a host in TypeScript under `tsc --strict`:
it is refused without `create`, begun with it, and killed six times under requests, and every message answered is taken once, with its answer.
