# A store in a folder: the public form of the durable runtime

Status: a trial, for the owner's review. The code is `packages/vizlang/src/runtime/store/folder.ts` and `serveFolder` in
`src/runtime/http.ts`; the tests are `packages/vizlang/test/store-folder.ts`. What a user reads is in docs/spec.md, "A service
that keeps its state in a folder".

## 1. The gap

`serveDurable` asks for a `store` and a `generation`, and the package exports nothing that makes either. By hand, as the tests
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

**A is recommended, and built.** It adds two options and one field, and exports no new path. B can be added later under a path of its own, for a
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
- **The generation is above every one that fenced the store**, by the lock files, or by the log when those were deleted by hand (`above`).
- **What was answered is on the disk.** `fdatasync` before each answer (6.4), given FS1 to FS3 of durable-op6.md 4.6. The folder is tried at
  each start for what can be tried: an exclusive hard link, and a link count of 0 once an open file has lost its name. A file
  system of a network is refused where the system names it (Linux: the number of `statfs`; Windows: a path that resolves to a share). What cannot
  be tried stays assumed: that the disk keeps what `fsync` says it has. On Windows the entry of a new segment rests on NTFS's journal (6.8).
- **A store that cannot be read whole is not run** (`runtime.store_damaged`). The looks before the fence find the damage, so a
  start that is tried again and again writes nothing to such a folder but its lock.
- **An instance whose last commit may be lost takes no step** (Q12). The engine names it at the fence (`Store.quarantined`), and the
  runtime quarantines it as it does one whose check fails: `onStoreBreach` has it, its requests are answered 500, and the others go on.
- **The program** (D-EVO-1). `PROGRAM-n` holds an id of the program, made of two hashes: its *shape* (the contracts, the properties, the
  variables, the timers) and its *code* (the text of the handlers, without its spaces). It is written under the lock and before the first
  segment, by an exclusive link as every other file. Another id is refused (`runtime.store_other_program`). `replaces: ID` is the host's word
  that every state of the program named is one that this one may start from. It holds for that program alone, so it can stay in a
  configuration and says nothing of the change after it. With another shape under the same version of vizlang it is not taken.
- **The end.** `close` ends the adapter (every answer, timer and hand-off), writes the stop record, closes the engine, and releases the lock. A
  start that fails does the same, so it leaves no generation that a tombstone waits for.
- **A run that ends by itself** (a later run took the folder; a peer refused its generation; the disk failed) frees its port and its folder,
  tells the operator, and resolves `ended`. It is not started again in the process: after a failed `fsync` only a new recovery knows
  what is on the disk.

## 4. A stopped process, and the size of the folder

A process that is killed, by a signal with no handler too (Ctrl+C), is a crash, which the store is made for: nothing that was answered is
lost. What a clean end adds is the stop record: without it, what the killed run may still have been sending is held (R4, R6), a few tens of bytes for each
of its records, until the operator says that it ended (`service.runtime.stopRuns([g], { reason, log })`, the command OL of durable-op6.md 6.4). The package
installs no handler of a signal: that is the host's, one line.

The log is compacted once it is over 16 MiB and over the size of its snapshot, between two entries. So a folder has at most about three times
what is alive, and 32 MiB. A compaction writes all that is alive, and nothing is answered meanwhile. Recovery and a snapshot read and write files over
2 GiB in parts (`RealFS`). The engine holds the store in memory, as before.

## 5. What is open

1. **The id of a program is made at the start, from the text of its functions.** A compiler or a bundler that writes them otherwise gives another id,
   so a change of build tool asks for `replaces`; and a comparison of the shape across versions of vizlang says nothing. The solution: `viz gen` writes
   a hash of the program into the module, and the validator of PO17 checks it, which changes the module's form and rules R63 and R66 of po17-proof.md. Not done
   here: that proof comes first.
2. **An empty folder in the place of a lost one** (a disk that is not mounted) begins a new store, and takes again what the old one had
   answered. It is told (a notice at the start), not refused. A folder that has stop records and no log is refused as damaged; one that has only the name of its
   program is as a first start that was killed before its first segment, so it is told too. An option `mustExist: true` (not built: the owner's answer first) would refuse all of these:
   - *When.* There is no log and no `BASE`, asked before the folder is made and again under the lock. The name of the program is not enough: a killed first start leaves it. So a first start that was killed
     is refused as well, and is started again without the option; it had answered nothing.
   - *The code.* One of its own, `runtime.store_missing` (`folder`, `why`: there is no folder, or no store in it). Nothing is made, not the folder either. Files of others, damage and another program keep their codes.
   - *What it does not see.* An old copy put back, and another store of the same program. The solution for both is a value kept outside the folder: the store's id and the least generation (item 6 has the same need), D-STO-10.
   - *Its use.* The first start is made without it, once, as a step of the installation. A host that computes it from the folder (`existsSync`) has nothing. The other form is to refuse by default and to have
     `create: true` for the first start: safer, since who does not know of it is safe, and it costs each first start one refusal. To change the default later is a break, so it is decided before 0.2 is out.
3. **The stop record of a killed run is the operator's to write.** Where the lock proves that the owner ended (Linux, Windows), the start could write
   it itself. That puts a judgment of this machine in the place of the assumption OL, so durable-op6.md 6.4 has to be proved with it first.
4. **A folder on macOS** has the pid alone (section 3). The solution there: a socket in the folder, as the pipe of Windows.
5. **A copy of the folder of a service that runs** is of no one moment. A copy is made while the service is stopped; `look` (durable-op6.md 4.7) can give a
   consistent one of a running service later.
6. **A peer that has taken a much later generation of this store** (its folder was put back from an old copy, or a forged fence under `peerAuth: "none"`) refuses this
   one with 412, and names the generation. Each start takes only the next one, so the service ends again at each start until it has passed that one. The solution: an option
   that says the least generation to take; the lock has it already (`above`).

## 6. Gates

`test/store-folder.ts`: `reopen`, `busy`, `failed`, `program`, `damaged`, `torn`, `unusable`, `compact`, `locks`, `fenced`, `disk`, `parts`, `owner` and `operator` on the
sources, with a mutation for each rule; and the package itself, packed, installed offline in a folder of its own, with a module of `viz gen` and a host in TypeScript under `tsc --strict`:
it is killed six times under requests, and every message answered is taken once, with its answer.
