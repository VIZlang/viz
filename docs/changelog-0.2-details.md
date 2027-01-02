This is the development log of 0.2.0, one entry for each change as it was merged, with the repairs of what was new in 0.2 and never published. Two entries on the review tools of this repository were left out.
The rest is the text that stood under `[Unreleased]` in CHANGELOG.md, unchanged. What a user needs to know is in the entry `[0.2.0]` of [CHANGELOG.md](../CHANGELOG.md); where the two differ, that entry holds.

### Added

- **`serveFolder`: several components of one process, and the logs between them, in one folder** (LG3 of docs/design/0.4-log.md; docs/spec.md, "Components and logs in one
  folder"). It is exported by `vizlang/runtime/http`. Each component is served as by `serveDurable`, and each port with `log on` is bound to a log of the folder. A start asks everything before it
  changes anything: whether the contracts fit what the logs take, whether a reader can miss a message without being told, whether components and logs can wait for each other in a circle, whether each
  group goes on where it was, and what each component would refuse as it restarts. Then it fences once for all of them, makes what is new by the host's word (`create`), and each component restarts and
  listens. A start that fails half way ends with its stop record, and the next one is a clean start. At the end the clock of the logs goes on record, and then each component stops; one that stops ends
  them all. The host is told what was made, which group is behind, which step waits for room and which message for a place, what left unread, what does not go on, which log the disk may have damaged, which
  address that came after the start closes a circle, and what cut a turn of the logs (`onNotice`), and has each log in `service.logs`. What a component
  tells, and has no hook of its own for, a breach on standard error too, has its name before it.
  While the disk is full, the steps that wait for room and the answers of peers that are not written yet stand in one line, which asks the disk at most twice a second; a peer's answer is kept until it
  is written, so its message does not go a second time (docs/design/0.4-log.md, OL-23 and OL-24). A `settleUnit`, a `tick` or an `operatorStop` that finds no room says that nobody tries it again, and to
  make the call again once there is room; the last one says which stop records are written, and has the error of the disk as its `cause`.
  `test/log-bind.ts` has each refusal of the binding beside the nearest one that is bound; `test/log-host.ts` runs the host's side on the reference store and on the engine; `test/log-serve.ts` runs real
  folders, and kills the process while orders come in; `test/log-programs.ts` has five small programs on a log, each proved, with what is wrong about the nearest wrong ones. Each rule of the three
  modules is taken out by a mutation that its gate finds. The guide is docs/guide/logs.md, and its example examples/order-log, which `test/examples/order-log.ts` runs with kills. That two components do together
  what each is proved to do is argued and tested, and not proved.
- **The store takes logs, and several components of one folder** (LG1 of docs/design/0.4-log.md; docs/design/log-store.md). One commit changes one instance, or none, and any number of logs, in one frame
  and with one `fsync`. A log has records, groups and rows, and one sum over all that it has, which the check of each pass compares, so that a commit of which a store lost a part is found. The bodies of
  the records are not kept in memory: each is read by its position, from a second name of the file that it was written to, and is compared with its hash. On a store that has a log a full disk does not end
  the run: the commit is answered `full`, and what makes room is still done, after a restart too. `openComponents` of `store/folder.ts` opens a folder for several components, each with its own instances, program and stop; a
  folder that `serveDurable` made is taken as it is, and `serveDurable` refuses one that has several (`runtime.store_shared`); a component that the folder does not have is begun only with `create`
  (`runtime.component_missing`). A start reads every record that is still in the logs, and no step is taken while the files are written anew: where one of them takes more than a second, the host is told,
  with the number of the records. **`replaces` stands for the handlers alone**, after an upgrade of vizlang as on one version: the folder has on record by what a state is read (the ports, the timers, the properties, the variables
  with their types, each in its order), in a text that no version changes, and a program with another one is refused (`runtime.store_other_program`) with the first difference in words. Before, after an upgrade, such a program went on with
  a state that it read as another one. A handler for a message that had none is taken now, on one version too. This is the store under the log. A program without a log writes the same frames as before; the record of its program is longer by 0.5 to 2 KB. Gates: `test/log-store.ts`, the reference model and its
  check, on a store that breaks its promises; `test/log-engine.ts`, the engine beside that model, crashed before every operation, on a full disk and fenced; the gate `components` of
  `test/store-folder.ts`, and `form` and `program` there for the record of a program. No test cuts the power: at every operation of the gates `crash` and `full` the emulated disk keeps any part of what was not synced, for many of the
  parts and not for all, and section 5 of the document has the argument, one operation after the other.
- **The rules of the native log, as functions of its state** (`src/runtime/log/rules.ts`; docs/design/0.4-log.md, and section 1 of
  docs/design/log-proof.md). They say what a group is given next of each key, what of a log a step commits (cursors, floors, appends), what has
  to leave for an append or by age and how a group that has not done it is told (`Truncated`), how a group is registered and removed, which
  limits a log can have, and how long a wait goes on after the store was closed. Nothing serves a log yet, and nothing of it is exported: the
  reader and the binding come after this. Each rule answers with changes for one frame, or with a refusal that names what is in the way.
  Two instances that are given one message do not both end it: the second step is `stale`, and is not committed. `test/log-rules.ts` runs every
  log of 3 operations (with `--all`, 4) in 26 settings, and long runs by chance, some of them on the reference store too. In each state it
  compares the rules with a book that is written from the statements of the proof, and 170 broken rules are each found.
- **A message that is lost beyond the port's `loss` is a breach, `message_lost`** (docs/design/item2-proof.md 4.8, docs/design/roadmap-1.0.md D-FT-10; docs/spec.md, "Lost messages"). `viz check` covers at most as many lost
  messages as the `faults` of the service say, and with no `loss` none. Until now a host was told of each lost message (`onLost`, `onNotice`), and nobody compared their number with that. The breach goes to `onBreach`, or else to standard error. It is new
  for `serveHttp` and `serveDurable`, when a peer refuses a message for good (a 404 or a 413, say), when a message has no peer URL and no answer has it, or when the host or a person settles one as `lost`; for `serveHttp` also when it closes while a message waits, none of whose
  tries can have been taken; and for a transport of your own that calls `settle(entity, port, id, "lost")`. The step that sent the message is not undone, nothing stops, and no verdict of `viz check` changes. What to do: declare `loss` for the port, and check the
  program again; or repair the peer. On a port with `redeliver` a message that is no answer counts as on any port, but where the broker may have been done with its job before it came. On a port with `redeliver` and a `loss`, the answers that the broker refuses and the sends that did not arrive are in one count now: an answer that was lost took nothing off the `loss` before. An `Ack` of the step that took a delivery, after which the broker sends the message again or
  gives it up, counts as well, whatever its transport says later: past the `loss` that is the breach `answer_in_time`, in the commit of that delivery or report. Before, a port with a `loss` never told that breach, so a dead letter that a proof excludes came with no word of why. And if a transport of your own settles a `Nack` as `lost`, and then as `taken` the `Ack` that a later step had sent before it, the `Nack` counts where a delivery came after it: that run had no breach before. The count is a lower bound on
  a port with `dup` too. On standard error the key of the conversation is left out of it, and now of the breaches of a broker too (`ack_refused`, say), since a key may be personal data; `onBreach` has it. The trace has the losses that a commit counted in `losses`, and `unknown` for a message that `serveHttp` gave up with no answer to a try.
  On a port with no URL in `peers`, a message that the step of a request sent on the same port, in the same conversation, is no loss, and takes nothing off the `loss`: the answer has it in `events`, and the client has to read it there. It settles as `unknown`, since nobody says whether it was read.
  `onLost` is called for it as before; `serveDurable` no longer writes a notice for it, which said that no receiver had taken it. An answer has no `events` with `authenticate`, `cors`, reads or senders, and a durable service of VIZ does not read them: there it is a loss, as is each other message of such a port, and one of a request that ended with no answer and has none if it is sent again. `packages/vizlang/test/unit-http.ts` has twenty-two cases on each host (`homeless`), eight of an answer that nobody can have (`unheard`), and thirty mutations.
- **A trace of the run** (docs/design/item2-proof.md, milestone M6b; docs/spec.md, "The trace of a run"). With the option `trace` a runtime writes down each step that it made, with what it read (the message, the
  instant, the counters, the answers of the externals) and what came of it (the outcome, the events, the messages sent, the state of the component after it), each step that it refused, with the violation, and each settlement. In process
  (`Runtime`, `serveHttp`) it is a function that is given each line before the step has any effect, and `traceFile(path)` makes one. Of a service that is kept in a store
  (`serveDurable`, `DurableRuntime`) the entry is in the record of the commit, and `exportTrace()` of the runtime appends what is new to a file: `traceFiles(dir)` makes them. A file of the host's own is an object with `write` and `sync`, and with `cut` if it can take off what a write that failed left; one that cannot gets no more lines from that run, and the next run exports what the store kept. Given a limit, `exportTrace(50)`, a call appends so much at most and says whether there is `more`, since the service waits while it goes on; `skipped` names the instances that it may not read (in quarantine, say). The run closes its file as it ends. One export at a time: a call from a function of the host that an export is calling is refused (the new code `runtime.reentrant_export`). A record then stays in the store until it is exported, also through a run without `trace`. A step that is refused
  commits its entry before it is answered. With no `trace` none of this is written, and no record waits for an export.
  *The form of the store:* each commit record now says the form of its entry (`form` 1), and the hash by which a commit names the state before it leaves out that state's own commit, so that it is the hash that the commit before it recorded. No
  version that was published has written such a record. What checks a trace against the component (`viz trace check`) comes with its own entry.
- **`log on p`: a port at a log** (LG2 of docs/design/0.4-log.md; docs/spec.md, "Logs"). One word, in `faults`, for both sides. On a port that the
  component provides it is the model of `redeliver`, with no change: the verdict, the counts and the counterexample are the same, in each form
  of the search. Only the sentence of a counterexample says "the log" where that of `redeliver` says "the broker". On a port that it requires, an
  append is taken in the step that sends it, and has no answer. `redeliver`, `dead_letter`, `dedup` and `order none` are refused beside it
  (`type.log_excludes`). `Truncated` in the contract is the gap, a message like any other (`type.log_truncated`). A message with a value that is right
  for a time only needs it, and a part of the component that ends with an `Ack` (`type.log_window`). An append port has the appended
  messages alone (`type.log_append_contract`). The contracts are in `std/log.viz`. `assumes` has three rows more: `log_in_order`, on which the
  verdict rests, `log_gap_told` and `append_taken`. The generated module has `most` on each append port, the most messages that one step can append
  there. In process the runtime hands an append to `output` with the step, and it needs no `settle`. `serveHttp` serves a port that reads and refuses
  one that appends, `serveDurable` refuses each program with the word (`runtime.log_unsupported`), and `viz openapi` says so
  (`gen.openapi_not_served`). No verdict of a program without `log` changes. What is claimed of a log of somebody else (section 9 of
  docs/design/log-proof.md) is argued and searched, and not proved: `test/broker-log-reader.ts` has one reader, runs it on small logs against the
  rules of the model and by chance against the runtime, and finds a run that is not in the model when one of its rules is taken out.
  - `viz check` warns where the `Ack` of a message with a window can come in a later step than the message (`warning.window_ack_later`): with a log
    of somebody else, whose reader sends the message again after a time, the key could stop for ever, with nobody told. What helps is a rule
    of the reader, which the spec now has: a delivery that was rejected is none. VIZ's own log does not send such a message again.
  - `importInstance` refuses an instance with messages on the queue of a port that appends (`runtime.log_unsettled`): a program without the
    word exported it, and nothing would settle them.
  - What "Logs" says now too: a `within` rests on the room of the log; two writers of one key of a log mix their messages; and an append is missing
    where `output` throws on it, while the `Ack` of the step goes out.
- **`viz check` warns where time can stand still** (`warning.time_stands_still`; docs/spec.md, "Time"). With `timer lag 0ms`, `on t { start t at now }` fires for ever at one instant, no time passes there, and `never cli!Ok` was `proved` of a program
  with another timer that sends `Ok` 5 ms later, with nothing said. The warning names the timers, or contract timeouts of `0ms`, that can fire for ever at one instant, and says that what would come later in such a run is not checked; other runs can go past that instant, and are. It also says what to change: the lag, the start of a timer, or the time of a timeout.
  No verdict, count or trace changes. It is exact for the states that a whole search reached, with `--accelerate` too (docs/design/at14-proof.md, 5.1, has the proof): `test/standing.ts` compares it with a search over concrete instants on 400 random programs.
  *What it costs.* A program with a lag, or with no timer that can start itself again at once, by itself or through another, costs nothing more; each of the 28 programs with time of the examples and of the conformance and exactness cases is one. For the others, the CPU time of the whole check, as medians of 3 to 11 runs in turn with the checker without the warning:
  2 to 6 % more for five programs with no such run and 1.8 to 8.6 s (4,807 to 50,154 states: timers that start each other up to a count, periodic ones beside them, one that tries again three times and then waits); 5 and 7 % for two that have the warning (4.1 and 2.6 s). On a program of 0.9 s it is 0.1 s, which is 12 %. The states of the search that lead round are looked at again after it, and only
  where the handlers' text and the graph of the search leave such a run possible. With a coarser form of these two steps, which asked only whether the text has such a round and whether a state without its instants comes back, the programs with no such run took 20 to 55 % more.
- **`viz check` tells three more things that a verdict rests on, or does not say.** No verdict, count or trace changes.
  - *`assumes` has the row `kept_until_answered`* for a port with `redeliver` (A12 of docs/design/f9-redelivery-proof.md, section 6): the broker keeps a message that it delivered until its `Ack` or its last delivery,
    unless no other message of its key follows. The proof always needed it, and the spec said it in prose alone. A queue that removes a message for its age, for space or by a purge makes a run that the model does not have.
  - *`assumes` has the row `instances_apart_at_peer`* for a `per` component that requires a port: the peer of each such port keeps the conversations of two instances apart, also where both use one key or the port has none.
    So a result without a broker can have `assumes` now.
  - *`warning.for_each_in_one_instance`*: a property `for each c` in a `per` component is checked in one instance at a time, and `at_most 1 pay[c]!Charge` in a component `per o: Order` lets two orders charge one card. The warning comes where two instances that
    each keep the property can break it together, and can have the same value; it says what to write for a rule on all of them. It does not come for a form that all keep together once each does (`never E`, `A precedes B`, `A respond B` with no value compared, `B only if C`, and a few more), nor for a value that the component makes with `new`.
    None of the 72 programs of the examples and of the conformance and exactness cases has it. `test/assumes.ts` tries each of 31 forms on all pairs of short runs, in every order.
  - The VS Code extension shows the warnings in the Problems panel, and the rows of `assumes` in the tooltip of the status bar and in its output.
- **`viz check` warns of a message that its broker sends again without end** (`warning.window_redelivered`; J13 of
  docs/design/f9-redelivery-proof.md, solution (a)). A message keeps its instant, date or timeline value when it comes
  again. Once that has passed its window, the runtime rejects each delivery, and the later messages of its key wait. The
  warning comes on a port with `redeliver` and no `dead_letter`, for a message with an instant, or with a date or a
  timeline value whose window does not reach back. No verdict changes. docs/spec.md, "Brokers", says what to do, and
  that a goal can rest on a run in which such a value changed.
- **`viz check` warns of a contract on which two services can come to wait for each other for ever**
  (`warning.two_loops`; L0-F15 of docs/design/durable-l0.md, solution (b)). After a contract timeout at one end, each
  end can go on in another loop of the contract, in which it sends more than the other takes. The result then has one
  more text in `warnings`, and its code in `warning_codes`, with the port, the timeout and the two loops, for a
  service that is not `durable` too. No verdict, count, trace or exit code changes. It reads the contract alone, so
  the component may be one that never does it; and no warning is no proof. The text says what prevents the wait:
  timeouts in the states that it names (`add_timeouts` in the values); where these cannot be given, the same
  proportion of messages each way in every loop, which holds after one timeout and for a contract of at most 33
  states. The search has one bound for all the contracts of a service, about 0.1 s. With `--timing`, `ms` counts it.
  The wait itself is still open.
- **`Runtime.receiveUnit(entity, port, messages, { key, sender })`** takes the messages that one step of a peer sent on one queue, in their order and as one: each is taken, rejected or
  refused as if it came alone, no other entry comes between two of them, and the host is given what they made once the last one is in. A message that is deferred, or whose
  step is refused, turns the whole unit away. `unitDespite(entity, error)` is for it what `takenDespite` is for a message. A host with a transport of its own that hands such messages together
  calls it, and not `receive` for each (docs/spec.md, "Generating code and running it").

### Fixed

- **A start could call a good store damaged while two runs before it were alive** (docs/design/durable-op6.md 4.4; no released version has this store). One run was within a commit, the next one was starting, and a third one started too: two containers and more on one folder, or a lock that was deleted by hand.
  Where the third one read the file of the first before that commit, and the file of the second after it, it was refused with `runtime.store_damaged`. Nothing was lost, and the next start took the folder. A start now reads these files from the last one down, and so does the look that a start takes before its fence. Gates `g8fence` and `look` of
  `test/durable-engine.ts`, each with a mutation.
- **The store under the log, in six places** (docs/design/log-store.md; no released version has it). (1) A damaged last record that *made* a log named that log by the number that it was to get, and a later start stopped whatever
  log got that number, while the one that found the damage said nothing. The header of a record names the logs alone that were there before it now; a damaged one that is of nothing that was there is told once, and stops nothing. A damaged
  record of a build from before this is refused with words. (2) After a kill on a full disk the folder was not served before the disk had 1 MB. A start goes on with the little that it takes, which the error says where there is less; what is over
  by age leaves and makes room, as before the restart; and what is of no use on a full disk goes without a restart and without another message: the rest of a message that found no room is cut off its file, a few short messages no longer hold a large one, and the files are written anew as soon as 4 KB can go. Each is tried again only when it can give something or its room may be there. Where the next file finds no room either, a commit is answered `full` and the run goes on. (3) On Windows a
  program that had the reserve of the disk open ended the run when the disk filled (`EPERM`). It is `full`. (4) An opening asks every log for its check, and a run asks it of a log before each change, also an append from outside: a log of which
  the store lost a part is told and stopped there (`log_damaged`). It costs 4 µs a log, with 100,000 records as with 1,000. And a commit whose record says another generation than it is refused before it is written: on a store with a log no
  start could read the folder after it. And where one file of the log takes the place of another, an error of the runtime or of the disk leaves none open, and closes none twice. (5) A start that was held up, while a later run took the folder (two containers on one
  folder, or a lock that was deleted by hand), deleted the bodies of the messages that the later run had answered, or cut a file that it read, and no start took the folder after that. A start now asks whether it is the last run still before it deletes or cuts anything, and is refused if not. On a full disk, a file that another program has in
  its memory no longer ends the run on Windows; what makes room has the reserve of the disk also where only a long message found none; and the host is told how much room is missing where 1 MB is not enough to let go what is of no use. (6) Of two starts at once in a folder where something else had deleted the second name of a file of bodies, the last one could end with `EEXIST`, and the other one with that or `ENOENT` and not as fenced. And a loss of power could take
  the bodies with a second name that one of them had given a moment before. Now the last one goes on and the other one is fenced, and the second name is on the disk before the first one goes. A look beside a run that serves called the store damaged where that run wrote bodies again or stopped meanwhile: it says that the log changed, and is made again. Where three of them say so, `serveFolder` is refused with `runtime.store_in_use`, which says what to do. And where something else deletes a file of the log while the service runs on a full disk, the host is told, and the
  service writes its files anew at once from what it has in its memory: no start could take the folder without that file. It has the reserve of the disk for that, is tried again by the time where there is no room, and once more at a stop. Where the second name of a file of bodies is gone, a compaction makes it again before it
  deletes the first one, and where that cannot be, the first one stays; where both are gone the host is told how many messages are lost. Gates `parts`, `edges`, `crash`, `full`, `back` and `fence` of `test/log-engine.ts`, `look` of `test/durable-engine.ts`, `components` and `cut` of `test/store-folder.ts`, and `start` of `test/log-host.ts`, each with its mutations.
- **`viz check` could say `proved` of a program with a violation, or find a violation that is none, when a handler compares a `new` with a value that it
  holds.** docs/spec.md says that `new` is a value never seen before, and the runtime makes a random one. The search took the smallest `#n` that is
  nowhere in the state while the handler runs. By then the message has left its queue, and a conversation whose timeout fires is closed. So `new` could be
  equal to what the handler had from them: a field, on a port that the component requires (plain, keyed or `key exchange`), and on one that it provides when the client has
  sent its next message already; the sender (`from T`), in the same case; and the key of a conversation that timed out. With
  `mine = new  if mine == v { … } else { … }`, the search took the first branch, which the runtime never takes, and could miss the second one. The same
  holds for a property that compares the two, such as `only if`. Now `new` avoids every value of the state *before* the step, and those made before in the
  same step. docs/design/item5-proof.md, 4.3, has the proof that the model and the runtime then have the same equalities, in each step and over a whole run, and the sentence of docs/spec.md says it.
  The repair is one for all the searches, `viz run` and the reference, as they share the step function; the runtime, its modules and its default values are as they were.
  **Whether your program is concerned:** only if a handler makes a `new`, and that value then meets one that came in by the same step (a field, the
  sender, the key): in a comparison, of that step or of a later one; as keys of one map, set or port; or in a property. Then run `viz check` again: the result can change from `proved` to a violation or the other way
  round, and so can the count of states. Any other program has the same result and counts, and a counterexample with a `new` can have other names. All releases since 0.1.0 have the fault.
  Tested by `test/new-values.ts` (each kind of value that a handler can hold, in every form of the search, in `viz run` and played on the runtime with random values, with
  five mutations) and `test/differential/run-new.ts` (random programs against a reference whose `new` never repeats, and against the runtime).
- **On a port with a broker, such a program could end `viz check` with "internal error: the replay does not reproduce the violation".** With `redeliver`, `dead_letter` and `dup` on the port,
  a job can come once more after its `Ack`. There the search found a violation with two equal values, and the replay, which forgets no job, had two different ones. It has the same cause
  and the same repair: the result is now the one of the program. (`test/new-values.ts`, "a field of a job that the broker may send again".)
- **What a host that gives its own values of `new` has to keep is said whole.** The text of `fresh`, in the options of the runtime, asked for values that never repeat. That is not enough: none may be one
  that a peer sent before, nor the key of an instance. With a count (`#id-1`, `#id-2`, …), a peer that sends `#id-1` first makes a `new` equal to a value that the handler holds, and a proved property can
  fail, with no breach. docs/spec.md, "Generating code and running it", and `RuntimeOptions.fresh` say it now; it is a premise of the proofs with a name, NV (docs/design/item5-proof.md, 4.3), and a row of their
  assumptions (docs/design/durable-proof.md, 1.3). The default, `#` and a random UUID, keeps it but for the probability of a clash.
- **The runtime refuses a step whose `new` gets, from the host's `fresh`, a value that the instance holds already, or that the step made** (`runtime.new_not_fresh`, a `runtime_error`). Before, the two were one value in the
  component. Nothing of the step stays, and the message can come again, with the next value of `fresh`; the step of a timer or of a contract's timeout, which has no sender, is made again by `serveHttp` and by `serveDurable` after `retryDelay`, with the same generation, until `fresh` gives a value that is not there
  (one in which `fresh` or an external throws is not: open item B24, docs/design/f9-redelivery-proof.md, 9.12). `fresh` is read once, as the runtime is made: what the host does with the option later changes nothing. What the instance holds is its state and, on a port with a broker, what is stored beside it: the jobs that the broker is to send again,
  and those whose `Ack` it does not know, while it may still report that it gave them up. Each of the first four values of a step costs one walk of all this, and the ones after
  them one set of its values: 2 to 4 % of a step with one `new`, on a map of 1,000 to 100,000 entries, and under 1 µs for each job that waits at its broker (with 600 of them, 0.2 ms more for a step with one `new`, and 1.2 ms more with six).
  On a port with `dedup` the walk goes over each record that the port keeps too, 0.5 to 1 µs for one: 6 % of a step with one `new` where it keeps 264 of them (100 conversations, `queue 2`, `dup 1`), and a fifth to a quarter of one where it keeps 1,664 (`queue 16`).
  With the default nothing is looked for, and nothing more is stored. With `redeliver` and `dup` on a port, a copy of a job that is over can still bring a value that the runtime no longer holds, and so can a job whose `Ack` the broker does not know, for a time after the host went from the default to its own `fresh`:
  open item B19 (same place). A value of `fresh` that does not start with `#` refuses the step too, whatever the handler does with it (`runtime.not_opaque`). Before, `null` was stored as `none`, so a proved property could fail, and an external was given any value. In a trace (item 2) both refusals say that no step of the model gives them (`host`). Tested by `test/new-values.ts`, with 42 mutations.
- **A copy on a port with `dedup` could run its handler again, once 64 newer messages had come.** The semantics keeps the record of a message while a copy of it is on its way. The runtime kept the record of each conversation's last message and the last 64 others of the port. So a copy that the budgets allow
  found no record after 64 newer ones, also from other conversations. In process its handler ran again, with no word; `serveDurable` did not run it, and told a breach that the peer had not made. Now both keep of each conversation that lives the newest `queue` + `dup` - 1 + `reorder` records: no copy comes further behind its message
  (docs/design/durable-l0.md, Lemma D2 and L0-F29). Two kinds of copies can come later than any number says, in a conversation that has closed and under `order none`. **What changes for you:** when the record of such a copy has gone, it is not run in process either. `receive` throws a `StepError` with the breach that the durable runtime gives, and `serveHttp` answers 500
  `runtime.recorded_not_run`, for which a VIZ sender does not send it again, a message alone as a unit. On a port with `redeliver`, a message whose `Ack` the broker has taken, or may have, is answered `acknowledged` also where its record has gone, with a `dup` too, so that the broker ends it; `serveDurable` refused it before. With no `retention`, an id that a host uses again for a new message is refused too, however late. (An instance that
  an earlier state of 0.2 exported with none does not say which records had gone, so a copy of one of those runs as before; no release has `exportInstance`.) `retention.records` keeps more of them. No verdict changes, and no proof of a component was wrong: to the component such a copy was one more message of its client. What did not hold is that `dedup` handles a message once, and so what the peer may
  assume of the answers. An instance keeps more records, and a step is not slower for it but where the queue is long (the numbers are in 6.3a): it no longer copies them. The new gate `records-broker` of `test/durable-runtime.ts` has a broker's messages, and the gate `records` the bound against the step function, the copy at the bound and one later in both runtimes, and the answers over HTTP, with a mutation for each part.
- **`serveDurable`: a message could wait for the next step of its instance when an error of the runtime cut the answer to it.** When a peer cannot be reached, gives no answer, or defers a message, the
  message stays in the store and the adapter plans its next try. An error of the runtime itself (a full call stack, say) just before that try was planned left the message with no try to come: it was not lost, but it was sent only with the next step of that
  instance or after a restart, and `onOwed` was not called. Now the instance is owed then: `onOwed` is called, and the message is sent again after `retryDelay` (docs/design/durable-proof.md 3.9). `test/broker-torn.ts` (`waitTorn`) cuts four such
  answers at each internal call. Before, 34 of 329 single cuts left a message behind. With a transport of the host's own the same came to an answer that waited for the end of a message, where that message then committed nothing (`answerTorn`).
- **`serveDurable`: a message could be on its way twice at one time.** An error of the runtime itself just after a message was given to the transport counted as an attempt with no answer, so the message was sent again after `retryDelay` while the first request was still open: a copy beyond the
  `dup` of its port, which `onBreach` told. Now the attempt goes on, and its answer is heard. An error while a wake of the adapter was planned could also leave a timer that nothing took back, which kept the process alive for as long as a `Retry-After` asked for; and it could keep the adapter from
  planning any later wake of an instance that is owed. Each wake is kept before it is planned now.
- **`serveDurable` told a copy that the fault budgets allow as out of place.** On a `provides` port without `dedup` it
  told each copy that came behind a later message. But a network can hold a copy while later messages come, and the
  semantics has such runs. Now a copy is a breach only when it comes farther behind its message than any run has one:
  behind more than N others first taken since. N is 0 with `queue 1`; else `queue` - 1 + min(`loss`, `dup` - 1), with
  the port's budgets; where the two ends take strict turns, at most `dup` - 1 (docs/design/durable-proof.md 4.7, Lemmas
  CP and CP2). Once a port has forgotten a message of which a copy may still come, as a keyed port may after `idHorizon`
  others, `queue` - 1 is added to `loss` (Lemma CP3): a copy of one that it forgot counts as a new message, and must not
  make another copy a breach. The check of a trace (W4) has the same rule, in the same function. The end of Theorem 1'
  now has two parts. What `viz check` proved holds wherever a copy stood. That there is a run with the copy as a copy
  needs two things more, which the theorem now names, and where they fail nothing is told (OP-14, with the ways to close
  it). Under `order none` or a `reorder` budget, on a keyed port, a copy is told when its original's conversation is not
  known any more, and the breach now says that, and not that no run has it. No verdict changes, and no step of the
  runtime: only what it tells. `test/copy-runs.ts` has the runs, found by a search of the step function.
- **A dead letter could be missed on a port with `dead_letter` and `dup`.** The broker takes the `Nack` of the last delivery, so only the dead letter is left. A copy of that message that the network made then
  runs, and the component sends its `Ack`. The runtime took that `Ack` for an answer to the message. When the broker did not know it (`unknown`), the message ended as acknowledged, the next one of the key ran with no `~DeadLetter` before it, and a
  `precedes` property that `viz check` had proved broke, with no breach. Now that copy is stale, as it is in the model (rule 6): its `Ack` goes out with `VIZ-Answers-Stale` and changes nothing. No verdict changes, and
  nothing else that the runtime does. `packages/vizlang/test/f9-runtime.ts` has a script on all seven hosts, and a mutation.
- **A broker was told a breach that it did not make, on a port with `dead_letter` and `dup`.** A message comes, the component sends its `Ack` in a later step, and the broker does not know it
  (`unknown`). A further send of the message that was on its way then runs as a copy, as the port's `dup` allows. When the broker reported the message as given up, the runtime said
  `broker_sends_lost`: it took the send that had run for one that reached no step. Now the ledger keeps the count of a send that runs as a copy, and a send that is missing before it is told at that
  delivery and not at the report. Where the broker names each enqueue, or the port has no `dead_letter`, `serveHttp` and `serveDurable` answered such a send from the record of the one before, and where there is a `dead_letter` the same breach was told: it runs as a copy there too now, as in process. No verdict changes. `packages/vizlang/test/f9-runtime.ts` has four scripts on all seven hosts, and four mutations.
- **A broker was told a breach that it did not make, on a port with `dup` and no order** (`order none`, or a `reorder`). Such a broker can send a message again while the send before is still on its way, and the later one can come first. The runtime took
  a send that had not come yet for a lost one: it said `broker_sends_lost` at that delivery, or `message_replaced` where the next message of the key came before the last send. Now it keeps the counts that have not come. While a send is on its way, each later send of the message needs a `dup`. So one that is missing behind more of them than the port has was lost, and is told at that delivery, also with no `dead_letter`. At the next message of the key the limit of `dead_letter` counts as the last send, since the broker gave the message up. The others are told at the broker's report, where that says that the broker gave the message up after its last send (`limit`). None is told twice, also where a next version of the program has another order or other faults; but for the sends that a delivery showed whose step then failed: the next delivery tells them again, with its own, as in order.
  The state of a program with another `dead_letter`, `dup`, `loss` or order is still judged by the new one: let the broker's queue run empty before such a change (docs/spec.md, "Brokers"). On such a port a next message also
  waits while the `Ack` of the one before has no word, as it does on a port with `loss`. With the fix above, a copy that finds no free place counts as a send that came, also after the next message of the key. No verdict changes. `packages/vizlang/test/f9-runtime.ts` has ninety-five scripts, twenty-six of them on the five hosts that can start again with another version of the program and the rest on all seven, and forty mutations; and 300 walks there, of a broker that makes sends past each other, each with an account of its own of what has to be told. `packages/vizlang/test/broker-units.ts` has the rule too, from what its own broker sent and lost, with seven mutations.
- **A dead letter could be missed on a port with `dead_letter` and `dup` where the broker did not know the last `Nack`.** With an earlier `Ack` still on its way, a copy of the message that ran then had its `Ack` taken for an answer to the message, and the next message of the key ran with no `~DeadLetter` before it. Now that copy is stale too. This
  needs the words on the answers out of their order, so it is shown in process. `packages/vizlang/test/f9-runtime.ts` has two scripts and a mutation.
- **`serveHttp` told nobody of a breach that a settlement found, when the host had no `onBreach`.** So `ack_refused` and `nack_refused`, for an answer that a broker did not take, were lost. They are written to standard error now, as the breaches of a timer are, and `runtime.settle` returns what it found.
  `serveDurable` was not touched: it writes each breach there. Found by the fault injector.
- **`viz check` could say `proved` of a program with a violation, with durations of thousands of years.** A bound between two instants is a sum of
  durations. With durations near the largest that the language takes, 2^47 ms, and a few instants and timers at once, it could be at or beyond 2^53, where a double
  loses the bit that says whether the bound is strict: a zone could then come out empty, and a step that the program can take was not explored. With 11 instants of
  2^47 ms, or 22 of 2^46 ms, a violation that `viz run` reaches was not found. Now each sum is checked before it is kept, and the search stops there: `inconclusive`, exit
  code 3, with the new code `limit.beyond_exact`, and a reason that says what to do. A violation whose counterexample has an instant at or beyond 2^53 ms was an
  internal error (exit code 4), and has that code too. On a timeline, a violation whose values span more than 2^53, with a counter that stays below it, was an internal error,
  and is now given with its counterexample. No other program changes: neither result nor count.
- **A counter that kept to its declaration was told as a breach.** With `type H = timeline back 2 max 2`, a counter that went from 10 to 8 and then to 6 between two steps of an
  instance was reported as "moved back by 4, … more than the 2 of 'back 2 max 2'". The runtime reads the counter once at each step, and took each fall for one move. It now counts
  the fewest moves of at most R that give the fall, ⌈fall / R⌉, and takes that many from what is left of `max`. A breach is told if and only if no run of the model has the
  readings so far (docs/design/f6b-proof.md, Lemma 5). So a breach that is told is a true one; the count is a lower bound, since a counter that went back and up again between two steps is not
  seen. After a breach no move is left, and each later fall is a breach. Before, a fall of any size took one move, so a later one could pass in silence. The text of a fall that needs more
  than one move is new: "H moved back by 7, from 95 to 88: at least 2 moves back, and 'back 6 max 2' has 1 left". No verdict changes, and of a step's state only the count of moves left. The same
  false report is in 0.1. Found while the cutoff theorem was proved (docs/design/cutoff-proof.md). `test/timeline.ts` compares the runtime with the model's `move` on random readings,
  with three mutations; `test/durable-runtime.ts` has the count in a refused unit and over a restart (gate `f3`), and `test/instances-apart.ts` two instances on one counter.
- **How the last entry on an entity ended is known after an entry on another entity too.** `cutByClock` and `takenDespite` gave the same answer then, and `halfMade` and `untold`, which the
  durable runtime asks whether a step that threw may be kept, answered no: they read the entry that ended last, on whatever entity. Both are now asked with the error that the entry threw, as the other two are: an entry that is refused before it begins (a sender
  that `allow` does not list) got the answer of the one before it. The durable runtime asks right after the step, so no run
  was found that this changes. `test/instances-apart.ts` asks after an entry on another entity, for ten ways in which an entry can end, and four in which the next one does. The same test now fails for a field of the runtime, of an
  instance, of its state or of the step function that docs/design/cutoff-proof.md has no word on, and for an object that two instances hold.
- **Two messages of one step were lost where their receiver was served by `serveHttp`.** `serveDurable` hands the messages that one step sends on one queue in one request, `POST {base}/v0/{entity}/{port}`. `serveHttp` answered it 404, so the
  sender settled all of them lost after three tries, with a notice. `serveHttp` now takes such a unit, with and without `authenticate` or `cors`: 200 `"taken"` with the outcome of each message in `deliveries`,
  503 `"deferred"` or 500 `"refused"` where nothing of it was taken; and a retry of a unit that was taken gets the answer again from the record of each message (L0-F27 of docs/design/durable-l0.md). On a port that the component provides, without a broker, nothing of a unit runs that has a message on record after one that is not, since that one may have been taken before (500 `runtime.recorded_not_run`): its sender keeps the unit, and tells its host, until `settleUnit` or its next run.
  It takes that word, which comes with no fencing headers, only for a unit of several messages, on a port on which no durable receiver has answered. A service served by 0.1.x still has no path for a unit: upgrade it before its peer sends several messages in one step
  from `serveDurable`. The sender's notice now says that a 404 or a 405 to a unit can mean such a peer. `viz openapi` describes the path for `serveHttp` too. Another method than POST there is 405, where it was 404, and the `error` of a 404 names the path.
- **A breach of `dup` was reported where nothing was sent twice.** Where a `serveHttp` refused the step of a message that `serveDurable` sent (500), the sender did not know that nothing was taken: it sent the message again after each `retryDelay`, counted each as a copy, and reported a breach, with no `dup` left. Now it
  takes such an answer for what it says, on a port on which no durable receiver has answered: no copy is counted, and the message is sent again after `retryDelay`, then after waits that double, up to 1,024 times that. `onNotice` tells the third such answer, once for a unit in a run, with the name for `settleUnit`. (An answer to a step that threw, `"error"`, is counted as before. So is, after a restart of the sender, the first hand-off of a message that was still refused, or deferred: that no copy is counted holds within one run.)
- **An answer to a unit could be too large for its sender to read.** Of a unit that was turned away, `serveDurable` and `serveHttp` now give, of the messages before the one that turned it away, the `outcome` alone: `events` and `sent` are gone from them, and `reason` and `error` of one that was rejected. (`viz openapi`: the new schema `DeliveryBefore`.)
  The sender reads an answer of up to 64 KiB more than its request, where that is more than its `maxBody`. Before, a deferral by `serveHttp` that was larger than `maxBody` was not known for one, and the unit was counted as a copy at each try. Of a 200 that is larger than what is read, `onNotice` now says, once the unit is settled by it, that what became of each message was not read. (A transport of the host's own says so by `HandOff.unread`.)
- **A sender told its host that a unit was held which was settled already.** Where the peer's next message had settled a unit before the 500 `runtime.recorded_not_run` to it came, `onNotice` said that its queue waits. It says nothing of such a unit now. And where a part of a unit that was turned away at each try is settled by a message that the host takes
  within `onBreach`, `onNotice` now names that part, as at any other moment.
- **A message was taken, and `serveHttp` answered that its step had failed, where a hook of its host threw as it was read.** Where `onBreach` or `onOccurrences` is a getter that throws, a step that found a breach was taken and answered 500 `"error"`, and the answer was not kept: a retry with the same id ran
  the message a second time. Now the answer says what was taken, it is kept, and the error is told as that of a hook that throws when it is called. An error of the runtime itself after the step is answered so too. A getter `onNoted` or `onNotice` that throws no longer ends the entry that it was to be told of: its error is written to standard error, as before that of one that throws when it is called. `onNotice` is read once for each notice, so none is lost where a getter gives another thing at the next read.
- **`viz openapi` did not describe two answers of a port whose broker redelivers.** A message alone can be answered 200 `"ignored"` with the reason `"told"`: the end of that enqueue was reported before. And in the answer to a unit a message can be `"ignored"`, `"acknowledged"`, on such a port without `dead_letter`. A client that checks each answer by the description refused both.
- **A message of a durable service that `serveHttp` turned away was tried three times, and told as lost.** A message with the headers `Viz-Store` and `Viz-Generation` and an id gets 200, with its outcome in the body, where it was rejected (409)
  or refused past `max` (429), and that answer is kept under its id (but for one that made no step on a port with a broker, such as a refusal past `max`: a retry of it is asked of the port again). The sender then settles it at once, and tells its host why it was not taken. Every other client gets the 409 and the 429 as before.
- **An instance kept a record of every conversation that it ever had, so each step got slower.** On a keyed port, the stored state of an instance grew with each conversation that ended, and
  so did the memory of `serveDurable`. Now the queues and timers of a conversation go with it when it ends, and `serveDurable` keeps nothing of its messages once
  no request of them is under way, also where a peer deferred one for an hour and then went on. A store written before is cleaned by the next step that each instance takes. A
  timer or timeout of an ended conversation that fires late is still discarded, also when the same key is used again.
- **`live()` of a hand-off stayed true after its messages were settled.** It is false now once the peer's next message, a contract timeout or the answer itself has settled them,
  as it was after `settleUnit`. A sender that waits between two tries is told at once (`ended`), and not when the next message of the queue is handed. So the sender of `serveDurable`
  stops the tries of a message that its peer has shown to have. That is also so where the peer deferred or refused a message at each try, and then sent what it may send only after it took it. Before, such a message was sent again after the pause.
  Now it is not sent again, and `onNotice` names it: the peer broke its contract, and may never have the message. The notice comes once in a run, and again after a restart if no commit of the instance came since.
  (Of messages that one step sent together, a part may be settled so while the tries of the rest go on: that part is sent again with the rest, and there is no notice of it.) A transport of your own can have the same notice: it sets `away` of the hand-off.
  A message that a contract timeout of the component discarded, and that the peer had deferred or refused at each try, is not sent again either (before, it was, after the pause). There is no notice of that one: the component has the timeout.
- **A job could come again without end, though its work was done.** On a port with `redeliver` and `dedup`, an `Ack` that the component sends in a later step is now kept with the
  record of the message. If the broker did not take it and sends the message again, it gets that `Ack` again. A program that `viz check` gave a `deadlock` for this
  can be proved now. `answer_in_time` is listed in `assumes` for such ports, and the runtime tells that breach also where the broker sends a message once more
  after its record gave the `Ack` again; its text says "by the step that took a delivery of it". On a contract where the component sends other messages
  around its `Ack`, a property that was proved can have a real counterexample now. The number of states of such programs can differ.
- **An answer could have the text of an error of the host.** Without `authenticate` or `cors`, the 500 of `serveHttp` and `serveDurable` had the text of what an external predicate, the clock,
  a counter, `instanceKey` or the store threw, which may name a host, a file or a password. Its `error` is now `"the step failed"` (`"the read failed"` for the free places of a broker's port).
  The host is told such an error once, by `onRequestError`, by default on standard error: before, `serveHttp` told nobody. (0.1.4 has these texts of `serveHttp` too, and writes such an error to standard error alone.) The status, `outcome` and `code` are the same, but for the cases below.
  What the runtime itself says of a request (a bad message, a refusal, a quarantine) keeps its text. A client that read the old text finds it no more.
  An error that a function of the host lets through is an error of the host, and not the runtime's word on the request: 500 `"the step failed"`, and the host is told once, with `authenticate` or `cors` too. A function that delivers to another
  instance or runtime, and lets its refusal through, had the request answered as that refusal: 400 for a `BadMessage`, 412 for a `StaleGeneration`, 409 for an `IdReuse` or a `ReceivedBefore`, 422 for an `OverCapacity`, a
  closed connection for a `RunStopped`, 503 for an `OtherRules` (of the clock, a counter or `instanceKey`), and a quarantine that was not of the instance. By the 412 a sender by `serveDurable` stopped its whole run, and by a 400, 409 or 412 one by `serveHttp` settled the message lost;
  now it is sent again. By a 503 of an `OtherRules` one by `serveDurable` held the unit for good: now it is a failed step as any, tried again and settled lost after its tries. So it is of an error that a store of the host's own throws, whatever its class.
  A `RuntimeError` that an external predicate lets through (an `OtherRules`, a delivery to an entity whose step is going on) is as before a runtime error of the step: 500 `"outcome": "violation"` of kind `runtime_error`, with its `code`.
  The free places of a broker's port without `authenticate` or `cors`, in `serveHttp`, no longer give the host's instance key where it is another instance's: 409 `runtime.instance_key_taken`, as every other request gets, where it was a 400.
  `serveHttp` with `authenticate` or `cors` told the host such a `StepError` twice, itself and its cause: it is told once, by its cause. `serveDurable` told nobody of another run's `RunStopped` that a hook or a timer's step let through: the host is told.
  The `breach` in an answer no longer has what a `pure` external answered under `checkPure`: it says that it gave two answers, and `onBreach` has the values.
  A body whose reading fails in the engine (longer than its longest text, under a large `maxBody`) is answered 400 `"the body could not be read"`.
- **An error that an external let through could be told to nobody.** Without `authenticate` or `cors`, a request's step refused for a `RuntimeError` that an external predicate let through was answered 500 `violation`, and a host with
  no `onViolation` heard nothing of it. Now `onRequestError` is told, once, with a `RefusedStep` (its message has the kind and the code only), by default standard error, as with `authenticate` or `cors`.
- **An error that `fresh` threw could be told to nobody.** With neither `onViolation`, `authenticate` nor `cors`, a request's step refused for it was answered 500 `violation`, and the host heard nothing. `onRequestError` is told, once, as for an
  external. `onViolation` has the text of what was thrown, also of a string or a symbol, and a thrown `null` is told as `null`; before, the text was missing or was that of an error of the runtime. A `RuntimeError` with a `message` or a `where` that JSON cannot
  write was answered `"outcome": "error"` by `serveDurable` and told twice; it is a `violation` as the others, 500 as before, and told once.
  An `undefined` that an external throws was told twice by `serveDurable`, or to nobody at a unit of messages, and one that `fresh` throws was told as an error of the runtime. Each is told once: by `serveDurable` as an `Error` that says `the step threw undefined`, by `serveHttp` as it is.
- **The stop of the run was told as a request's error.** With `authenticate` or `cors`, `serveDurable` gave this run's own stop to `onRequestError` when an entry made by a function of the host met it. It is told no more, as without them.
- **`runtime.recorded_not_run` was also given where nothing was on record**, to a step whose error had the same text as its first breach. It follows from the runtime's own finding now.
- **An error of the runtime itself in the middle of a step could leave the instance half written, in process.** After a full stack, say, `Runtime` and `serveHttp` went on with a
  part of the step: a message sent to nobody, a timer not armed, or an instance that each later entry threw on. Now the step is undone, but for what was
  observed, and the same message runs again; or, where the host was given something of it already, it is done whole, and `takenDespite` has its delivery. `serveHttp` makes
  a settlement that such an error cuts once more, and tries a timer again after `retryDelay` where the error cut its step while it was written.
  Each entry asks for 64 KB of stack before it writes anything, and throws with nothing done where they are not there. A dead letter that a delivery showed is told by its
  notice also when that delivery's own step is cut.
  Where `serveHttp` settles a message within the step's own hand-over and the stack has no room for it, the settlement is made once more with a stack of its own; before, near
  the end of the stack, the message stayed in flight and an unhandled rejection ended the process.
  A settlement that throws again (a getter of `retention` that throws, say) ended the process too, or left its message in flight with no word to the host: it is now told on
  standard error, at first and then at every 32nd try, and made again after `retryDelay`, until it is made, the host settles it, or the adapter closes. A `StepError` that a
  getter of the host threw while a timer's step was made was told as a breach of that step, and the timer did not fire again. A `console.error` that throws no longer cuts what
  the runtime was doing when it wrote a line.
  Under `serveHttp`, a timer or a contract timeout whose step an error of the runtime itself cuts before it is done is fired again after `retryDelay`, also where nothing was
  written yet: it was lost before. The line on standard error for a `StepError` with a cause shows its breaches too, and `settleMessage` says when a settlement that was cut is made again.
  Under `serveDurable` such a timer was lost until the next restart: it is fired again after `retryDelay`, once, and `onOwed` is told of it. With `DurableRuntime`, what a committed
  step owes the host is given by the next `wake` where such an error cut the entry after its commit. Under both adapters `onError` is told of each different error of the runtime at a
  timer: the first, and every 32nd of the same text. A breach that a cut attempt found is told once, not twice, and is not lost where the call of `onBreach` itself was cut.
  A step that such an error cut while its timers or messages were handed to the durable runtime is no longer committed without its messages, and the commit refuses a state with a
  message that is not in the outbox. One that cuts the answer of a message, or its request, no longer leaves the message in flight; one just after a commit no longer quarantines the
  instance; one at the end of an entry no longer keeps the instance locked.
  An instance that an earlier version left with a message in flight and no outbox entry goes on, and the host is told of that message once in a run. The breach of a late timer is no
  longer lost where such an error cuts its report. An error that each try of a hand-off throws is written at the first and every 32nd time.
  Such a message could keep a full queue shut for good: `settleUnit` now settles it by its id, as `"lost"` alone, and the notice names the call. A breach of a late timer is told once
  also where the error cuts its report after the step is done. An error of the host, or of one of its hooks, that comes back at a timer beside one of the runtime is told
  the first time and at every 32nd.
- An error of the host that throws as it is read (a getter, a proxy, a `toString`), and a request to a peer that fails before it is sent, no longer end the process or stop a retry: one
  line on standard error says that the error could not be written.
- **An `Ack` could name another job, on a port with `dup` and `dedup`.** When a late copy of a job that was done came while the next one was worked on,
  the `Ack` of that next one named the late copy. It names its own job now. Only `Runtime` and `DurableRuntime` called directly were concerned.
- Where the host's `schedule` threw for one of several timers that waited for a broker's settlement, the next settlement asked again for those that the
  host had too. It asks only for the one refused. An error of the runtime itself at the end of an entry no longer makes the durable runtime forget such a timer.
- **`viz check --brokers native` could stop with an internal error on a program that has a violation.** On a `dedup` port with `redeliver`, `dead_letter` and
  `max` above 1, when four or more jobs that are alike wait at the broker and another one was refused among them, the search found the violation
  and could not rebuild its counterexample ("the replayed state at step ... differs from the state found by the search"). It does now. No verdict was wrong,
  and the default mode was not concerned.
- **A message that was never sent could count as taken by the peer.** The next message of a peer shows that it took what was sent before, so the
  runtime takes that off the queue. It did so also with messages that still waited behind one with no answer: they were never sent, and nothing said so. For example, a
  worker that sends progress and then `Ack`, whose broker sent the next job while the progress was on its way. They stay on the queue now, and are sent.
- **The durable runtime could store a part of a step.** An error inside the runtime while it wrote a step (a full stack or no memory, say) left the instance stored as it was then,
  or the whole step without the messages that it sent, so that the `Ack` of a job was never sent. Now nothing of such a step is stored but what it observed, and the same message runs again.
- **A message could stay in flight for the rest of the run after an error of the runtime itself.** `serveDurable` waits before it sends a message again whose outcome is not known, or that did not leave. An
  error inside the runtime as that pause began (a full stack or no memory, say) left the message with nobody to send it, until a restart. Now the instance is tried again, as after any such error.
- **A violation on a program with a broker could end as `inconclusive`** when a job with a date or an `ordered` value came back from
  the broker, in a program with time or a timeline. The counterexample gave that value in the search's own form, so `viz run`
  did not find the violation, and a second search began.
- **`viz check` of a job with an instant or a timeline value on a port with `redeliver`** ends. Before, it ended in
  `limit.state_budget` whatever the limit, also for a worker that always says `Ack`: any number of jobs that came late wait at the
  broker, and the search kept each. It forgets them now as it forgets the others, since a waiting message has no instant of its own
  (R0 of docs/design/f9-redelivery-proof.md). The number of states of such a program can differ.
- **`viz check` could prove a program whose reply the runtime rejects for its timeline value.** The runtime checks a value of a
  field `H[A..B]` when the message arrives, and rejects it when the counter has moved out of its window since it was sent. The
  model had no such delivery. It has one now for every message with a timeline value, as it has for an instant
  (`"late": true` in a trace). A program that needs a reply with a timeline value to arrive is no longer proved: the peer
  has no more to say after a rejected reply, so the check gives an `obligation` or a `deadlock`. Let the peer
  send a message without the value after the reply, and answer on that one (docs/spec.md, "Timelines").
  A program can also fail with `queue_full` now: a client that goes on after its rejected message, with an answer still on its way
  to it, can make the component send one more than the queue holds. A larger `queue` is enough if the client can go on a bounded
  number of times; else let it wait for the answer. The check looks at more states, so one near its limit of states can end
  `inconclusive`, and a program that failed before can show another violation first.
  The runtime now treats such a rejection as it treats one for an instant: it keeps the id of the message where it keeps ids, so on a
  `requires` port a retry with the same id is `discarded`. Before, the retry was `rejected` or, with its value in the window again, taken.
  Over `serveDurable` that is a 200 in place of a 409, with the breach "a copy ... beyond the port's dup budget" where the port declares
  no `dup`: a sender that wants the message taken sends it with a new id. Only senders outside VIZ are concerned: a component cannot send a
  timeline value in 0.1.
  The runtime holds no message past the queue any more after such a rejection: the step that would send it is refused with `queue_full`.
- **`viz check` could say `proved` of a program with a violation, when an external is called inside `exists`, `all`, `count` or `sum`.** Each
  call is an event, and the calls come in the order of the entries of the map or set. The search explored every order of a `for`, but took an
  aggregate in the one order in which it stores the entries, sorted. So a property of the outcomes, such as `after ok(_) is true never
  non(_) is true`, could be broken by a run that was never looked at; in some programs the check ended in an internal error instead ("the
  replay does not reproduce the violation"). Now an aggregate whose body calls an external that a property names, `pure` or
  not, is explored in every order, as a `for` whose body does not commute, and `order` in a trace's `act` has its choices, in the
  order in which the handler runs the loops. A program is touched only with such an aggregate over a collection that can hold two
  entries. When no property names the external and the body makes no `new`, nothing sees the order, and the counts are what they
  were; a body that calls with a `new`, as `count x in m: ok(new)`, is explored in every order whatever the properties name, since the
  value made is another one in each, so its counts can grow and a step can meet the limit of runs. Its verdict can change
  from `proved` to a violation, or a violation to a shorter one. **It costs time:** n entries have n! orders, times 2 for each
  call, inside one step, which `--max-states` does not count: with one call for each entry, 48 runs for three entries, 3,840 for
  five, 645,120 for seven (about a minute). A smaller `max` helps, or the answer kept in
  a field of the entry when it is put in, so that the aggregate calls nothing. A trace saved with an `order` for a `for` that runs
  after such an aggregate, or that contains one, needs the choices of the aggregate too, in their place. All releases since
  0.1.0 have the fault. The spec said that an aggregate has no side effect; it is corrected.
- **A step with too many runs ends the search instead of holding it for hours.** One step (one action in one state) lists at most
  1,000,000 runs, each an order of the entries of its loops and aggregates with a result for each call, or `--max-states` when
  that is given and larger. Past it the result is `inconclusive` with the code `limit.step_runs`, and the reason names the action. A `for` whose body does
  not commute is bounded too: a program with a loop over ten entries, or
  over eight with a call each, that ended after many minutes may need a larger `--max-states`.
- **An internal error, "the replay does not reproduce the violation", past 12 external results.** With an aggregate over a collection whose
  entries together make more than 12 calls, and a runtime error in one of them, the search could meet the error before the 13th call, and
  the rebuild of the trace, in the order of insertion, the 13th call first. The trace is now written, with every call of its last step, and
  `viz run` replays it; when the rebuild needs too many runs the result is `inconclusive` (`limit.trace_rebuild`), and its reason names the violation.
- **`viz check` could say `proved` of a program with a violation, on a port with a `reorder` budget.** Of the messages that may be taken before older
  ones, the search left out each whose text was that of any earlier one in its queue. With another message between the two, taking one or
  the other leaves the rest in another order: from `M N M N`, one leaves `M M N` and the other `M N M`. Runs were so not looked at, and a violation that only
  they reach was missed, or found later than its shortest run. Now a message is left out only when the one just before it is equal to it. A program is touched only with
  `reorder N`, a queue with three or more messages of which two equal ones stand apart, and such a run; `order none` was right, and
  so was every program without either form. A verdict can change from `proved` to a violation and from a violation to a shorter one, and `states` and
  `transitions` of such a program can change: with more of them, a search near `--max-states` can end `inconclusive`. `viz run` now accepts such a take in a trace, and `--seed` draws from the longer list. All releases since 0.1.0 have the fault.
- The spec said that reordering changes no verdict. That is false: `queue_full`, `obligation` and `deadlock` can come from it alone (docs/spec.md, "Faults"). The
  checker already found them; the text and the test that asked for the contrary are corrected.
- The spec said that a copy that arrives before its original is the message, and the original becomes the copy. That is so only where the two can be told apart: on a `requires`
  port, and for the messages to the component on a `dedup` port. Elsewhere the original keeps its place in the queue, as the checker and the runtime have it. The text is corrected.
- A commit of either store reads the caller's transaction once, before anything changes. The storage engine read it again after its frame was on disk: with one
  that gave something else then, or threw, the next commits went on from another state than the log's, and the next run could refuse the log. The runtime's own
  transactions never change, so no instance served by `serveDurable` is touched by this. A transaction whose commit id or key to delete is not a string, or
  whose version or entry number is not a safe integer, is now refused with an error by both stores, and nothing changes. A commit or a fence that the
  transaction itself makes while it is read stands, and the commit it is in answers `conflict` or `fenced`: two commits on one version could both answer `ok`.
- `serveHttp`: when the host's clock failed as a timer was armed, and `onError` took a step that arms it again, no request and no timer
  was served while the clock was down. Each such error is now told in a turn of the event loop of its own. One of a step taken just before
  `close` was told to nobody: `close` now resolves after it is told. So does it, of `serveDurable` with `stop: false` too, for what the host's
  `schedule` throws at a step that the host takes while `close` waits, in an `onLost` or in `onError` itself.
- `serveHttp`: a message on a port with no peer URL is lost at once, and an `onLost` that took a step which sends another kept every request
  and timer of the process waiting. `onLost` is now called in a turn of the event loop of its own, and no more in a microtask. `idle`, `settled`
  and `settleMessage` resolve after it was called, as before, and `close` after each loss is told, those of messages that `onLost` sent included. The same holds of the function that a transport of the durable runtime sets as a hand-off's `ended`, which could so
  wake its instance for ever while the store failed.
- **A step of a proved program was refused with `queue_full` on a port out of order (L0-F23 of docs/design/durable-l0.md).** On a
  port with `order none` or a `reorder` budget, each message that the component had sent counted against `queue` until it was
  settled, also when the peer's next message could be sent only after it. Two services that take turns could so stop at the
  second round when the answers of their POSTs came late, over `serveHttp` and `serveDurable`. The runtime now counts, of
  each kind of message, how many the peer may still have to take, and a step has the room of the rest. No step is taken for which the peer
  has no room: a message that the peer has not shown to have taken counts as before. Fewer messages wait for their
  settlement too. A step that `viz check` takes can still be refused there while messages are not settled, in fewer cases
  (docs/limitations.md). The stored form of what an instance knows of its peers has a new number: an instance that a version before stored
  is read, and until its conversation ends (on a port without conversations, for good) it knows only that its peer may be anywhere,
  unless its state says where, and its messages count until they are settled. No released version stores an instance. No verdict of `viz check` changes.
- **A request sent again with `Message-Id` alone over `serveHttp` was taken twice.** On a `provides` port with neither
  `dedup`, nor a `dup` budget, nor a broker, only `Idempotency-Key` made a second request a retry. `Message-Id` does so now where
  a request has no `Idempotency-Key`, once the message was taken (200): the second gets that response, with
  `Idempotent-Replayed: true`. After a 409, 429, 500 or 503 under `Message-Id` alone it is delivered again, since the message may only
  have come early; under an `Idempotency-Key` a 409 and a 429 are still the answer to every retry. The last 1,024 responses under a `Message-Id` are
  kept for each port of an instance (for each sender too, with `authenticate`), and an empty `Message-Id` is none, over `serveDurable` too: two requests with an empty one both run, where the second was taken for a retry of the first. **A request with both headers and two values is answered 400**, as over `serveDurable`; before, it was
  taken under the first and the second was not compared. `viz openapi` lists the rule `one-id` for `serveHttp` too.
- **Another request under a name already used was lost with a 200 over `serveHttp`.** A second message, or another content, with the
  `Idempotency-Key` of a request answered before got the response of the first, and was not delivered. **It is answered 409 with the
  code `runtime.id_reuse`** now, under either header, as it was with `authenticate`, with `cors` and in a program with reads or senders. A client that used one key for two
  requests gives each its own. A retry whose values are written in another form (`12.5`, then `"12.50"`; a date with and without its time of 00:00) is the same request, over `serveHttp` and `serveDurable`:
  with `authenticate`, `cors`, reads or senders it was answered 409.
- **An error inside an adapter while it handles a request no longer ends the process.** `serveHttp` and `serveDurable` catch what no check caught, answer 500 (or close the connection, where `serveDurable`
  may have taken the message), and tell `onRequestError`, by default standard error; so that option is now called for every program, not only one with reads, senders, `authenticate` or `cors`.
  A value nested thousands of levels deep is answered 400 with the field's name; before, 500 or 400 with "Maximum call stack size exceeded".
- **An `async` function of the host that rejects no longer ends the process.** The promise of every option that is a function (`onBreach`,
  `onViolation`, `onUnknown`, `onStoreBreach`, `onOwed`, `onDeferred`, `onOccurrences`, `onNotice`, `schedule`, `output`, an external and the others) and of
  an `ack` is heard: a rejection is written to standard error with the function's name and what it was called about. For
  `onUnknown` a peer that closed its connection was enough. What an `onNotice` or an `onOwed` throws, which was told to nobody, is written there too.
- **`serveHttp` answered 500 for a message it had taken** when the host's `onBreach`, `schedule`, `unschedule` or `onOccurrences` threw after
  the step had committed, and the retry under the same id ran the step a second time. It answers from the delivery now, as
  `serveDurable` does, and gives the error to `onRequestError` (a timer's to `onError`), with the function's name, what it was
  called about, and the error thrown as its `cause`: a host that compares the error itself reads `cause`. In process, a call still throws it, once all the
  work of the step is done: a message after one whose `output` threw is handed now. The new `Runtime.takenDespite(entity, error)` says whether the step was taken, and gives its delivery.
  A timer at which `schedule` threw is asked for again by the instance's next step.
- **`serveDurable` tells what a hook threw as `serveHttp` does.** An error of `schedule`, `unschedule`, `onBreach` or `onViolation` in a request went to
  standard error, or with `authenticate` to `onRequestError` as it was thrown, without the function's name; for `schedule` the
  timer that nobody had armed was not named. It goes to `onRequestError` (a timer's to `onError`) in every way to serve, and names the function, the
  instance and the timer, with the error thrown as its `cause`. So a call that the host makes on `server.runtime` returns the delivery now, and that error goes to
  `onError` with the timer when `schedule` or `unschedule` threw it, else to standard error; before, the call threw it. So does one of a wake or of a settlement
  that the adapter makes: `onError` is new there, and the line on standard error names the wake or the hand-off as before. A refused step that `onViolation` was called with is not told to `onRequestError` a second time.
- **`serveHttp` and `serveDurable` answered 500 with the text of the host's error** when its `onViolation` threw at a refused step, or at a step that
  found a response late, which was then not taken. The answer is the step's, and the host is told of its error. Over
  `serveDurable`, a timer's step that was refused, with no `onViolation`, was told to nobody when `onBreach` threw at the same step: `onError` has both now.
- **The answer to a request whose body is too large could be lost.** `serveHttp` and `serveDurable` closed the connection with the answer 413, with
  bytes of the body still on their way: the system then resets the connection, and the client saw that instead of the answer
  (nearly always with a body of 60 MB). The answer has its `Content-Length` now, and the connection is closed once it is sent, after the answers to the requests before it on that connection,
  and once the rest of the request was read and dropped (64 MiB at most, and for 30 seconds after the answer at most).
  A `serveHttp` that sends without `attempts` tried such a message again without end, where the 413 settles it (`onLost`).
- **A request was left without an answer, and its connection open,** when an `authenticate` that returns a promise had said who sends it, and an error of the adapter
  then met the answer as it was made. The connection is closed, as it is when `authenticate` answers without a promise, and `onRequestError` has the error.
- **A request to a name longer than 256 bytes over `serveDurable`** is answered 400. Before, the connection was closed without an answer, though nothing had been taken.
- **The runtime could lose a message to a client that keeps its contract (L0-F8 of docs/design/durable-l0.md).** When
  the client's message crossed one of the component's and was rejected, the runtime took it for never sent. The
  client's next message could then imply that it had taken a message it had not: that one left the queue, and the
  durable runtime did not hand it again. A rejected message, for its protocol, its instant, its date or its timeline
  value, now counts as one the client may have sent, and implies nothing. The same loss came with no rejection: a
  client's message that was on its way while its conversation closed, or behind an opening that was rejected or
  refused, opened the next conversation of its key, whose client the runtime then took to be at the initial state. A
  conversation now starts from every state its client may be in. Where a contract lets the client send an opening from
  another state too, some receipts are no longer inferred. The same holds
  for a message rejected in a unit (every hand-off between two durable services is one), for a broker's redelivery that
  crossed the component's `Nack` or `Ack`, and for the opening after a dead letter. An
  opening refused past `max` implies no receipt; before, its retry could settle a message that its client was never
  handed. A broker's redelivery that is answered from its record now counts as one
  too. A retry of a message already on record, outside its window by then, no longer counts as a new one. 0.1.1 is not
  affected. The stored form has two new optional fields, on ports with `redeliver` and past the bound below; an
  instance stored by a development version may have missed such a send, until its conversation ends. What the runtime
  keeps of a client is now bounded by the states of its contract and by 8,192 places in all, not by the sets of its
  kinds of message (33,026 configurations and 4.7 MB with 8 kinds before); past that bound it infers
  less from the messages it has, and tells later ones apart as before. The set of states a client may start from is
  computed within a
  fixed number of steps, some 100 ms at most: a contract with 100 kinds of message took 8.7 s. `test/durable-l0.ts` no
  longer leaves out the queues whose only messages were rejected, and has generated contracts whose messages cross and
  `--mutations`; `test/honest-peers.ts` plays honest random clients, brokers included, against both runtimes.
- **`serveHttp` gave up a message that its receiver had deferred.** After three tries 200 ms apart, `Retry-After`
  unread, the message was settled as lost, also on a port that declares no `loss`, and the next one was sent; the
  receiver could then take a message of its own for one that the client had. A 503 whose body says `deferred` is no
  longer a try: the message is sent again when the receiver asks, for as long as it is deferred, those behind it wait,
  and `close` ends the wait. `serveDurable` did not lose such a message, but ignored `Retry-After` from a `serveHttp`
  receiver and counted each new hand-off as a copy, which could report a breach of the `dup` budget; it no longer
  does. Any other 5xx is as before. A receiver that
  asked for no pause got the message again at once (142 times in 2 s): the pause is now 100 ms at least, in both
  adapters.
- **Two services could wait for each other for ever, and a service for its own settlements (L0-F9 to L0-F14 of
  docs/design/durable-l0.md).** The runtime deferred a client's message while it could not tell which messages in flight
  the client had taken. Two services whose messages crossed at the end of a conversation, and that used its key again,
  could each defer the other's for ever; so could two at `max + 1` conversations; and a component that always had a
  message in flight could delay an honest client without end. The message is now taken: what was in flight stays there
  until it settles, and counts against `queue` only where the client cannot have taken it. An opening is deferred from
  `max + 65` conversations on, not `max + 1`, and past `max` it is refused before that. A message is deferred only with
  more than `queue + max(queue, 64)` in flight on its queue, and then the host gets a notice (`onNotice`, now an option
  of the runtime and of `serveHttp` too). A client that passed a message over for its own contract timeout, its own
  `max` or a date was taken to have received it, and the durable runtime did not hand it again; a client that gave up a
  deferred message, and a broker that delivered again before an earlier reply had reached it, could have the same. No
  verdict of `viz check` changes, and nothing on the wire but the words of the 503. A stored instance has a new optional
  field, `sides`, the number of the rules by which it was written: what an older version stored of a client is corrected
  as it is read, and needs nothing done before the upgrade. Where messages of the two ends of a contract may cross, or
  come twice or out of order, with a `loss` budget, `dedup`, a contract timeout or `key exchange`, and at the server's
  end of a request/response contract, a message to such a client waits for its own
  settlement from then on, until the conversation ends (on a port without conversations, for good), where the client's
  next message settled it before; nothing is lost for it. Let the queues drain before going back to an older version.
  One wait is left, in a contract with two loops, after a contract timeout (L0-F15, open).
  `test/two-services.ts` plays two services against each other, in memory and over HTTP, and fails on a wait without
  end; `test/honest-peers.ts` records that none of its messages waits.
- **A message lost between two durable services, since another one of the same step was rejected (L0-F16 of
  docs/design/durable-l0.md; an answer that changes).** The messages that one step puts on one queue are handed in one
  request, a unit. When one of them was rejected, or refused past `max`, the receiver refused the whole unit, also the
  messages that its state takes, and after three tries the sender settled them all as lost. That happens where messages
  of the two services cross, in programs that `viz check` proves; the two could then go on in different places of the
  contract, end in a false `queue_full`, or wait for each other for ever, with no contract timeout. The receiver now
  takes a unit as `viz check` has it: each message as if it came alone, in one commit. The answer is 200, with the
  outcome of each message, also when a message was rejected (before: 409 or 429, for a unit of one message too),
  whoever sends the unit: **a client that sends units has to read the outcome of each message**, since a 200 no longer
  says that all of them were taken. A client's request with one message, without the fencing headers, still gets its 409
  or 429. The sender's `onNotice` tells of the messages that the receiver did not take, and why. A unit is still refused
  whole when a message of it is deferred, or its step is refused for a violation, and the answer is then that message's
  (503 or 500), also after one that was rejected. A
  rejected unit that an earlier run had handed no longer holds its queue for ever, and what a unit's own messages leave
  in flight never defers it. A transport of the host's own may give the ids that the receiver rejected
  (`HandOff.rejected`). The receiver is what has to be upgraded, and first: one of an older version goes on refusing a
  unit whole, and one that the sender handed before its own restart, its upgrade too, then stays in flight and holds its
  queue until the receiver is upgraded or the operator settles it (`settleUnit`). The body of the answer to a message
  rejected for a date or a timeline value outside its window has the cause in `error`, as for the other rejections, on
  a host that gives neither `authenticate` nor `cors` too.
  An older sender settles its units rightly, but its host has no notice of a message that was rejected. The stored form
  is the same, but for a mark on such a notice while it is not told. `test/two-services.ts` plays every walk of the
  durable runtime beside the same messages given one after the other.
- **A message that its receiver had rejected could be taken later, from a copy that came late (L0-F22 of
  docs/design/durable-l0.md; an answer that changes).** Over `serveDurable`, a copy of a request that was rejected (or
  of an opening refused past `max` in a unit) is answered with the same rejection while that is on record. Once the
  rejection had left the response horizon (`horizon`, by default the last 64 requests of a port), the copy was a new
  request, and was taken if the state took it by then, though its sender had been told that it was not. Two rules close
  it. A rejection now raises the fence of the store that sent the message, as a message taken does, so a copy of an
  earlier run of that store gets 412. And the ids of rejected messages are kept as those of messages taken are (the last
  `idHorizon` of a port), each with its answer, so any other copy gets the same answer again, as a replay, and is not
  run. A store whose one answer was lost so settles its message by the second, however late it asks. **A client that
  wants to try again what got a 409 or a 429 sends a new id**: the same id asks only what became of the first request.
  The stored form has one new optional field; an instance stored without it is read as before.
- **After a contract timeout whose handler uses the key again, the runtime went on with the old conversation of its
  peer (L0-F17).** A proved program could be refused a step as `queue_full`, one that sends past `queue` could go
  through, and after enough such timeouts in a row the peer's answer was deferred for ever. With `key exchange` the new
  exchange had the id of the old one, whose late reply was taken for its own. The peer's side and the exchange now end
  with the conversation; an instance that an older version stored after such a timeout is corrected as it is read (the
  field `sides`, above). An exchange that an older version opened again keeps its id until it ends, and the late reply
  of the first is taken for its own: so let the queues of a service whose handler does that, with `key exchange`, drain
  before the upgrade. The late reply is discarded where the peer sends the id of the exchange back; a VIZ service does
  not, and its reply is read in the exchange that is open.
- **Two exchanges of a `key exchange` port could swap over `serveHttp`.** It sent each exchange on a queue of its own.
  The first message of one could then reach the peer before the last of the exchange before it. A VIZ service rejects it
  there, and two services that `viz check` proves waited for ever. The port is now one queue, as in the model and in
  `serveDurable`. The cost: an exchange waits until every message of the ones before it is answered, or given up after
  its tries.
- **A reply that names a closed exchange is discarded also while no exchange is open.** It was rejected (409), or, where
  the contract lets the peer open an exchange with that message, it opened one. It is now answered 200 with the outcome
  `discarded`. A message with no exchange id, or with a key that the runtime did not give, is read as before.
- **A message that a contract timeout discarded could make the runtime lose another one (L0-F17 and L0-F18).** Such a
  message may reach the other end after newer ones, or never. The runtime took it to come first, in its order. Two
  services that `viz check` proves could then stop for ever: a message was settled that the peer had not taken, and was
  not handed over. It was so for a timeout at either end, where the key was opened again in the same step or in a later
  one, and with `key exchange`. The places where a peer can be are now also computed by a second definition, written
  apart from the runtime, and compared over every contract of a small size (`test/peer-worlds.ts`). Some receipts are no
  longer inferred (about 2% of those of the test programs). Where the peer has a contract timeout, a message that comes
  with more than `queue + max(queue, 64)` in flight may wait for their settlement where it did not before.
- **A broker that delivered again after a contract timeout of the component could lose a message of it (L0-F20).** The
  timeout dropped the mark of the message that the broker may repeat. If the handler opened the conversation again, the
  redelivery then settled what the component had sent since. The rule now follows a definition of the broker: it
  delivers again the message it sent last, or the one the component took last, at any time, until it takes an `Ack` of
  it. The same loss came where a redelivery was discarded by a timeout of the broker, given up or overtaken, and arrived
  after a later message. Both are played by `test/peer-worlds.ts`, which now has brokers, and ports with several budgets
  at once. A log that is read again repeats older messages too: with more than one message of a key without its `Ack`,
  such a port needs `dedup` (L0-F21, open; docs/spec.md). On such a port no message of the
  broker settles an `Ack` any more, which a log may not have taken yet: only the transport does (L0-F25). A log that reads its batch again
  before a job is done sends that job once more after another one of its key: the job is answered from its record, and does not run twice. An operator who
  sends such a job again under its old id has to give another `Enqueue-Id`, else it gets the old answer (docs/spec.md, "Brokers").
- **A late message of a conversation that a contract timeout closed could settle a new one, with a peer that starts
  again.** A peer that is not a VIZ service may forget a conversation that ended and begin anew while the message that
  the timeout discarded is still on its way. The runtime now expects that message in the new conversation too.
- **A message that its sender gave up within a `loss` budget could make the runtime lose another one (L0-F19).** After
  its tries `serveHttp` went on with the next message, and the request that was given up could still arrive. The
  runtime took it for sent in its order, and could settle a message that the other end never had. On a port with `loss`
  such a message is now expected at any later time, or never. Fewer receipts are inferred there: a message that the
  component sent more often stays in flight until the transport settles it. It takes no room from the component: with
  `loss`, `queue_full` no longer comes only since the transport settles late. A stored instance with such a port is
  corrected as it is read (the field `sides`, above). `serveHttp` gives none up any more (next).
- **`serveHttp` went on past a message that could still arrive (L0-F19; its behaviour changes).** It gave a message up
  after three tries, and took any answer below 500, a proxy's 429 say, for its receiver's. If an earlier request then
  arrived after the next message, the other end read it out of order and could lose a message, though neither end broke
  its contract. It now goes on only once no try can still be taken: after a try with no answer (a 5xx, a time out, a
  broken connection) the message is sent again, after waits that double up to 128 times `retryDelay`, until its
  receiver answers. **For a user who upgrades:** `attempts` has no default any more, and ends a message only when every
  try was answered as not taken, or never left; without it, a peer that is down makes its conversation wait, `idle()`
  waits with it, and `onNotice` is told after three tries, where `onLost` was called. A 401, 403, 404 or another 4xx
  that is no answer of the protocol, which was passed over in silence, is now a loss told to `onLost`, at once if no
  earlier try can still be taken; so is a 307 or a 308. No redirect is followed any more, and another 3xx proves
  nothing: the message is sent on. So a peer behind a plain 301 from http to https, which was followed before, now holds
  its conversation, with a notice: give `peers` its https URL. `peers` is read at each try, so a peer may move (the new URL must be the same
  receiver's); a URL to which no request can be sent is told to `onLost` at once, by its cause. A message that its
  receiver defers on and on is told to `onNotice`. A peer outside VIZ answers 2xx to what it has, and drops a repeated
  `Message-Id`. New: `settleMessage(id, as, reason)`, by which the operator ends a wait. What a contract timeout
  discarded is not sent again, nor, on any port, what the host settled itself (`runtime.settle`), also before the step had handed it over; a try of it that waits for its answer is ended. Nor is a message whose every answer was lost, once a later message of the peer shows that
  it was taken: the queue goes on at once, or, while a try waits for its answer, after `retryDelay` at most, which ends the try. So `idle()` waits for
  it no longer than that either, whether another message follows it or not. (On a port with a contract timeout the
  try goes on to its answer or `timeout`: the message may be one that the timeout discarded, which may still be taken.) A message whose instance the host takes out or replaces
  (`importInstance`) is sent on, where it could be dropped with nothing told, also one that a contract timeout had discarded and that an
  older state brings back; if its peer is down, `settleMessage` ends the wait. `docs/spec.md` says when a state is right to put back. `test/http-sender.ts`.
- **`close` of `serveHttp` could resolve before a message was told lost,** when it waited behind a request in flight.
  It now resolves once every message is settled and `onLost` called (a promise that it returns is not waited for), which takes `timeout` at most for a peer that does
  not answer.
- **What the host is told.** A port on which the component itself opens conversations that do not settle, past
  `max + 65`, gives the notice too, also when one step opens many: it says how many there are after the step. A promise
  that `HandOff.ended` returns and that rejects goes to `onNotice`, as what it throws does; it could end the process.
  docs/spec.md said that a runtime without `onNotice` writes notices to standard error: only `serveHttp` and
  `serveDurable` do.
- **`close` of `serveHttp` left the waits between tries.** A message waiting for its next try held the process for up to `retryDelay` and was
  told lost only then. The waits now end at `close`, and `onLost` is called for each such message before the promise of `close` resolves.
- **`serveHttp` with a `retryDelay` or a `timeout` over 2^31 - 1 ms.** Node.js fires a timer that long after 1 ms, so every try of a message
  followed at once, and with such a `timeout` each try was given up before its answer, or never made, and the message lost. The first is now waited in
  parts, and the second cut to that longest wait, in `serveDurable` too. Tested by `test/frontend-http.ts`.
- **Two names of an entity with one instance key made two instances (an answer that changes).** In a `per` component `a` and `#a`, or
  two names for which `instanceKey` gives one key, each had an instance, so a property proved for each key, such as `at_most 1`,
  was false of the key. An instance is now made only when no other has its key: an entry on a second name throws
  `runtime.instance_key_taken` (new; `InstanceKeyTaken`), and is answered 409 with that code by `serveHttp` and `serveDurable`; nothing is run or recorded.
  A VIZ sender settles such a message lost and its host is told the code: `serveHttp` through `onLost`, `serveDurable` through `onNotice`, which now has a notice of every unit
  settled lost, kept in the instance's payload until the host was told, so that no error, crash or other commit loses it (only a store that loses the instance's state record can: docs/design/durable-proof.md 3.5). Two instances stored with one key go on, with a notice at the restart. The store's format is the same but for that list, there only while a loss is not told. Names with
  different keys are answered as before; `instanceKey` is asked once for a request, not twice, and `snapshot` of a second name is refused too. docs/design/item9-proof.md, 3.12; tested by `test/instance-key.ts` and its mutations.
- **A list whose own iterator gives other values than its places.** The runtime counted the places of a message's values, or of a read's arguments, and
  checked what the iterator gave: such a list was taken with fields unchecked or missing. Each place is now read once, by its number, and checked; the messages of a unit too.
- **`serveHttp` ran a retry again when its `Conversation-Key` differed, on a port that reads none.** On a port without a key, or
  keyed by the instance, the header was a part of what a retry is known by, so a request with one `Idempotency-Key`, sent once with it and
  once without, ran twice. It now gets the first response, as docs/spec.md says. A client that used one `Idempotency-Key` for two requests
  on such a port, told apart by that header alone, has to use two.
- **A reply with a field named `from` lost its last field (item 9).** On a port with senders the runtime took the field for the
  sender, in the messages that the component sends too, and expected one value less. Only a message received has a sender.
- **An error was lost when `onRequestError` failed (item 9).** When the hook of `serveHttp` threw, rejected or could not be read,
  standard error had the hook's error alone. It now has both.
- **`viz run` with a `scale` below 1 reported violations that are not of the program.** Only the API has that option. A
  duration that is no whole number of ticks was rounded: at 0.1 ticks per ms a timer of 4 ms fired with one of 1 ms, and a
  property that `viz check` proves was broken. Such a scale is now refused (`trace.invalid`), for programs with and without
  dates: those with a timer, lag, window, timeout, bound, duration type or unit of dates that is no whole number of ticks.
  Where each is whole, the comparison of two instants no longer misses by the error of a product (300 s at 0.00001), the
  `ms` of a seeded step is exact, and an `advance` between two ticks is refused, but for the error of a product: 2^-50 of its
  size, and a millionth of a tick at most.
- **An ordered value with many digits took quadratic time.** A message whose decimal had 80,000 zeros at its end held the
  runtime for seconds, so one request could stop a server. A decimal is now read and compared by its digits, in linear time;
  the values and their order are the same.
- **`viz run` broke a property that `viz check` proves, for two instants plus durations.** At 9 decimals of ms, two instants
  1e-9 ms apart, each plus one day, were compared as equal: the sums pass 2^53 ticks, and both rounded to one number. They
  are now compared exactly (docs/design/item4-proof.md, Lemma 9).
- **A counterexample with a map or a set of opaque values ended the check in an internal error.** Where only a message told
  two entries apart, the replay kept them in another order than the search, and found no way to the violation. It now
  follows the search entry by entry (docs/design/item3-proof.md, 9.1). Every counterexample given before is the same.
- **A counterexample with a pure external had names that `viz run` does not give.** The checker forgets an answer with
  its value and `viz run` keeps it, so a value made later had another name there: the trace did not break the property in
  `viz run`, or, with time, the check ended in an internal error. When `viz run` does not give a counterexample name by
  name, it is now built again with its names, and replayed before it is given; every other one is as before. With time or a
  timeline the text of the violation names each key as the steps do.
- **A pure external asked about `none` was asked again.** The checker forgot the answer about a variable that is not set
  after each step, so a second answer could differ from the first: `viz check` reported a violation that is not one of
  the program, ended in an internal error with time, or proved a goal that only two different answers reach. The answer
  now stays, as in `viz run`, and the runtime asks the host once.
- **A list of values with a hole is malformed (item 9).** `receive` and `read` took `new Array(1)` for a list of one
  value, and the handler ran with `undefined`; it is a `BadMessage`, as `[undefined]` is.
- **`viz run` with a `scale` below 1** wrote ticks where it says ms: 10 ms read "time passes: 1 ms".
- **An instance stored under one release of the tz database went on under another as if its rules had not changed (item
  O5 of docs/design/item4-proof.md).** A timer at a date fired at the instant of the old rules, and `now(D)` could go
  back. An instance of a program with a named zone now carries the hashes of the rules its clocks read, in the durable
  store and in `Runtime.exportInstance`. One of the same hashes goes on, whatever the release; one of others, or with
  none, is refused before any step with the new code `runtime.tz_stored_mismatch` (503 and `Retry-After` in the durable
  HTTP adapter: a durable sender keeps the message, one of `serveHttp` sends it on, and calls `onLost` after its `attempts`, if they are set and no
  try may still be taken), its
  timers not armed, its sent messages still handed on, and the refusal changes nothing stored, so the version that
  stored it can go on with it. What a program with no named zone stores is the same, byte for byte. Statement and proof
  in 5.8 there; tested, with mutations, by `test/zones-runtime.ts`.
- **A hook written as a method lost its `this`.** Both runtimes called some of the host's functions apart from the
  object that holds them: `onViolation` for a late response, `clock`, `fresh`, `instanceKey`, `schedule` and
  `unschedule`, `copies`, `outside`, each counter and each external; and the durable runtime and the two HTTP adapters
  called others on a copy of the options, which left out what the object inherits, the methods of a class included. An
  `onViolation` that reads `this` threw, the step was not taken, and the response counted as reported. Every function
  among the options is now read on the object the host gave, whatever its shape, each time it is used (`fresh`, when the
  runtime is made), and called as its method; one that cannot be read, a getter that throws, counts as one that throws:
  an `onError` so made ended the process at a timer's report, in both HTTP adapters. Counters that are the static
  methods of a class are read by every runtime. A hook that takes itself away is called no more, and what it was told
  goes to no other: a second response late at the same step waits for the next hook, and a timer of an HTTP adapter
  gives `onError` only what no hook was told. A late response whose `onViolation` throws still counts as reported, since
  the call was made; each other one late at that step is told at a later step.
- **A clock that throws in a timer's callback ended the process of `serveHttp`.** Nothing caught it there, and a clock
  that could not be read at the firing, or when a step armed the timer, lost the timer. The error now goes to `onError`,
  and the timer is kept and tried again after `retryDelay`, until the clock can be read or the adapter closes. `peers`
  that cannot be read (a getter that throws) ended the process at a message sent, and is now a try that failed. In the
  durable runtime, a clock given by a getter that throws counts as one that throws: its timer was lost too. A clock that
  read low when a timer was armed, or at its callback, held the timer for as long as that reading asked, up to 24.8
  days, with nothing reported: both adapters now read it again, and the timer is late by one pause after the clock reads
  right, or by as long as the readings were wrong (docs/spec.md); after a reading that is high, or on a clock that
  stands, it is not read at every pause until the deadline. An error of the clock that a timer's callback or its firing
  meets, or a step that arms a timer, a request's included, is not reported after `close`; another error of that entry is. A clock
  that stepped back below the deadline between the callback's reading and the firing's lost the timer; it is now tried
  again. An error of the clock that a hook lets through from an entry on another instance does not have the firing made
  again.
- **An HTTP adapter and the errors of its server.** `serveHttp` on a port already taken gave no answer, and its error
  went uncaught: it now rejects, as `serveDurable` does. The first error of `serveDurable`'s server after it listened
  was swallowed, and ended the run in silence: it is now the host's, on `server`, in both adapters.
- **A tick at a clock that went back lowered the instance's instant.** The next step could then be taken before one
  already taken, and `now(D)` go back. `Runtime.tick`, and the durable runtime's, now refuse such a reading inside the
  ranges of the date clocks as a step does; `snapshot` of the durable runtime then gives the state as committed.
- **An episode of `tz_rules_differ` was told twice, or never, when a new release calls its zone by another name, splits
  the name or merges it with another.** An instance now keeps its episodes by clock, not by name (`InstanceData.tz`
  holds places in `rules`); one that holds names is read, and a tick that finds nothing new on it commits nothing.
  Statement and proof in docs/design/item4-proof.md, 5.8.
- **The durable runtime: a unit refused whole on a new entity asked `instanceKey` a second time.** One that threw then
  lost the breaches the unit had found, and another answer changed the key of the instance stored.
- **A late response found by a run without `onViolation` was never reported (docs/design/po11-proof.md, section 9).**
  The run entered it in the ledger of the responses reported late, though it had reported nothing, so a later run over
  the same instance that has the hook took it as told. Such a run now enters none, and the later one reports the
  response while it is owed. The entry of a run without the hook that a store already holds cannot be told from a
  reported one: it hides that one response until it is answered.
- **Engine E4 cut an action for every state of a skeleton when one of them needed more than 12 external results.** `viz
  check --engine bdd` could answer `inconclusive` (`limit.external_calls`) where the default engine finds a violation at
  another value of an integer or, since it listed the results true before false, for the other result of an external,
  and the reverse. It now cuts the action at that state only, in the order of the default engine, and both give the same
  result (docs/design/item5-proof.md, section 5; `test/d6.ts`, 300 random programs). A calendar table that only a run
  after the cut reads no longer ends the check with `limit.e4_calendar_calls`; the calls made for such tables have a
  bound of their own, `--max-states` again in each search, so a check makes at most 4 times `--max-states` calls.
  **Results of `--engine bdd` change for programs with such a run**, those without dates or opaque values included.
- **A run started at an instant with decimals of ms ran from another one, far into its range (item O7 of
  docs/design/item4-proof.md).** One day in, `…:59.9999` was run and shown as `…:59.999900000006`, in `viz run` and in
  the first step of a counterexample whose start has decimals. Every start of at most 9 decimals of ms is now the one
  written, or the one the checker solved. A start in the last unit of a range that ends after the year 9999 is read back
  too: `viz run` refused the start it had shown. Such a counterexample shows another start; no result, property, count or
  step changes.
- **`viz run` listed steps that no trace may take at the end of a trace (item O6 of docs/design/item4-proof.md).** With a
  clock of dates, `enabled` held the checker's `tick`, and at the end of the range the steps that are refused there. It
  now lists what the stop of a seeded run lists. No verdict and no step of a run changes.
- **The durable runtime: a `copies` that commits an entry at every call kept a step from ending
  (docs/design/durable-proof.md, 3.9 (4)).** After such an entry a publisher read its instance again and asked `copies`
  again, without a bound. It now asks once in a turn, uses that answer on the state it reads again, and leaves the
  queue alone when the entry has handed its unit. Nothing is handed any more when an entry taken from `copies`
  quarantined the instance. An error of the host with thousands of causes behind it is thrown as it is, where a stack
  overflow took its place, and it is not given one of its own causes a second time. The HTTP adapter writes each error
  that came with another, up to 100,000, and says when there are more. What an entry's errors hold is read once, at its
  end, for the entry, the one it lets the error into and the adapter alike: an error with 100,000 others behind it, let
  through a callback, kept the process for the square of their number, and a list of more than 100,000, or what came
  with a `SeveralErrors`, was not written. What is written is bounded too: thousands of plain objects, each with the
  next as its cause, were written out whole at each of them, and kept the process for minutes; a value that is no error
  is now written by its first fields when it is large, however many it has, a list that JSON cannot write by its first
  members, and the texts of one notice, or of one report, have a bound together, in which fields that are not enumerable
  count too. An error with 100,000 members no longer hides the error of a step met beside it, an error of the host
  thrown again keeps the `hostError` the host had given it, and a thrown `NaN` or `-0` is told once, also beside an
  `Error` that carries it. An error of the host that cannot be read (a getter or a proxy that throws, a `SeveralErrors`
  whose list throws or has no end) no longer takes the place of the errors of the entry, hides a store breach or ends
  the process. An error let through by an entry of another runtime keeps what came with it, also when a third has thrown
  the same object since. An attempt reported unknown after a later one of its queue no longer takes back that one's
  wait. An `onBreach` that cannot be read no longer cuts a payment, a reply given from the notice of a stale answer no
  longer has the next hand-off ended with the one before, a tick the clock cuts settles the answers that waited for it,
  an error the store throws cuts the entry also when the clock had thrown the same one in it, and a `RuntimeError` of an
  external whose message cannot be read is a violation. The new gate `edges` of
  `test/durable-runtime.ts` holds these; the gate `nested` now fails on a quarantine or a stop the test did not cause,
  on a store breach an entry does not give, and on an error only an entry already dealt with has met.
- **The durable runtime: an episode that a refused unit found was reported twice, or the next one never
  (docs/design/po11-proof.md, section 9).** A unit refused whole kept nothing of what its attempt observed of the clock,
  of the host's tz data and of the counters. An episode of `outside_date_range` or of `tz_rules_differ`, or a timeline's
  move back, that began on a later message of the unit was reported again, under a second id, by the next step; a new one
  could get the id of the recorded one and be left unreported; and a counter's reading made by a refused unit was
  forgotten, so a move back from it was not seen. The refused unit's observation commit now keeps those ledgers,
  readings and counts, and nothing the unit did; on an entity with no stored instance it stores the initial one, of the
  instant its attempt made it. A refused unit in which one of these changed and no breach was found commits too. The ids of
  the occurrences that a store already holds are not changed; one that only a refused unit had found, in a store written
  before, keeps the defect until the instance's count of observations passes it. A deadline past its lag keeps its
  identity.
  Gates `f3` and `identity` of the durable runtime, whose oracle now computes every observation itself, of the host's tz
  data too.
- **`runtime.tz_mismatch` of a zone the runtime's release does not have** gave the release as both `module` and
  `runtime`; it gives the hash the module has, and `none`.

- **The durable runtime: a response owed past its bound was reported again by each retry of a refused unit
  (OP-10 of docs/design/durable-proof.md).** `onViolation` got the same late response once per retry, in one run and in the
  next. The commit of a refused unit now keeps, in the ledger of the responses reported late, those that the instance
  before the unit owes, so each is reported once; one of a trigger inside the unit goes with the unit. The statement and
  its proof are in docs/design/po11-proof.md, section 9.
- **A signed refusal of one try could be given to a later one (docs/design/durable-op6.md 11.2, Lemma AT).** With
  `peerAuth` keys and no `https:`, a party on the path could record the refusal of a hand-off's first try and give it in
  the place of the answer to the next, which the receiver had taken: the unit was settled `lost`. Each try is now signed
  with a value of its own, the new header `Viz-Try` (128 random bits), so an answer verifies for its own try only. **The
  signed string changes** (`viz-request-2`): two services with keys are upgraded together, and until then each hand-off
  between them stays in flight, reported on both sides. Without keys nothing on the wire changes. `https:` between the
  peers is still needed against a party that sends a refused request again itself (the assumption NR).
- **A peer learned under `peerAuth: "none"` bound its port after the switch to keys.** If the receiver there was by then
  one outside VIZ, no answer of it settled a unit, and the queue waited. The durable store now says how each peer was
  learned (`Payload.verified`), and one learned under `"none"` binds nothing (`HandOff.bound`). One of a store written
  before binds, as it did, until an answer says more.
- **Each copy of one unit beyond its port's `dup` budget was a breach with a new id.** A unit whose receiver refuses it
  for ever was reported at every hand-off. The copies of one unit beyond the budget are now one finding (`f-…`), with
  the same id and text in every run (a replay's copy, another unit with the same message ids, has its own), reported once in a run; each copy is still counted by a commit before its hand-off
  (docs/design/durable-op6.md 11.5). And the first hand-off of a unit was counted as a copy when a step had settled,
  before this run handed it, the unit before it that an earlier run may have handed.
- **A run of the durable runtime stopped by a callback of the host within a step still committed that step after its stop
  record.** Nothing was lost and no answer was sent, but a copy could be counted and never handed, and the next run then
  report one copy too many. The step now ends with `RunStopped` before its commit (docs/design/durable-op6.md, Fact S).
- **An entry of the durable runtime committed on an instance that a callback of the host had quarantined meanwhile**, a
  settlement on the operator's word included, or answered for it, and reported the store breach a second time. It now ends with that breach, before
  its commit or its answer (docs/design/durable-proof.md 3.4, Q12). The restart, which goes on past a breach that an entry of a
  callback found, does not give what `onStoreBreach` threw to that entry.
- **`serveDurable` wrote nowhere the clock's error that refused a request or a settlement**, once closed, when the clock threw the same
  object at a later reading to arm a timer. An error object that the store once threw is no longer the store's for good.
- **A control character in the name of an instance, or in a message's id, went to standard error as it was.** Both HTTP adapters
  now write such a line as the text of a JSON string, a double quote escaped too, and say so in it. The hooks have the text unchanged.
- **The notice of a `Conversation-Key` that HTTP does not carry printed the key**, on standard error for a host with no
  `onNotice`. It now names the reason and the unit's messages.
- **The lateness of the timer of a map's entry printed the entry's key on standard error**, for a host with no hook, or
  whose `onError` failed, also by throwing what it was given. The adapters now write the timer there as `m[...].t`; the hooks, the answers and the traces are unchanged.
- **A store breach that a request or the restart found was written nowhere for a host with no `onStoreBreach`**: only the
  client had a 500.
  It is now written to standard error, once.
- **The ledger of the responses reported late grew with each of them, in the runtime and in the durable store (OP-11).** An
  instance now keeps the entries of what it still owes, at most one for each `respond … within` property. What is
  reported does not change.
- **A generated module with `start T at` and date arithmetic, such as `start T at day_start(d) + 16`, did not pass
  `tsc --strict`.** The runtime's type of the date was narrower than what the module gives it (`HandlerContext.startDate`).
  The module's text and what it does are unchanged. Found by `examples/daily-cutoff`.

### Added

- **A service that keeps its state in a folder: `serveDurable(generated, { folder: "data", peers })`** (docs/spec.md, "A service that keeps its state in a folder"; docs/design/durable-folder.md).
  What was answered is there after a crash or a kill of the process, and a retry gets its answer. The folder's lock, the generations, the check of the files, their compaction and the end of a run are the runtime's.
  - **The first start takes `create: true`.** A folder that is not there, or that holds no store, is refused with `runtime.store_missing`, and nothing is made: a wrong path, or a volume that is not mounted, does not begin an empty service. With `create` left set for good, that refusal is given up.
  - `replaces: "ID"` goes on from the state of a program whose handlers were others.
  - `ended` resolves when the service has ended: `closed`, `fenced` (another run has the folder) or `failed` (the disk). The `error` of `fenced` has a code: `runtime.store_taken`, `store_taken_ended` (that run has ended too: start again) or `store_taken_unknown` (look first).
  - One process serves a folder at a time. A folder that cannot be served is refused at the start: `runtime.store_in_use`, `store_other_program`, `store_damaged`, `store_moved`, `store_format`, `store_unusable`.
  - **Breaking: `serveDurable` takes no `store` and no `generation`.** The package never exported anything that makes a store. Both are out of the types, and a TypeError says so. `DurableHttpOptions` has `folder`, `create` and `replaces` in their place, and `DurableHttp` has `ended`.
- **The runtime plays the broker's part on a port with `redeliver`** (docs/spec.md, "Brokers"; docs/design/f9-redelivery-proof.md, section 9). Before, it never saw a dead letter, and could keep a
  conversation for each key that it had seen. Now:
  - a delivery has the message's id and the broker's count of its sends (`delivery`, `Delivery-Count`), and `enqueued`, `Enqueue-Id`, if the broker has one. **Id and count are required on a port with
    `dead_letter`**: a delivery without them is refused with 400;
  - `Ack` and `Nack` name the delivery that they answer (`answers` of `output`; `Answers-Id`, `Answers-Delivery`, `Answers-Enqueue`, `Answers-Stale`), and may be settled as `unknown` (200 with
    `{"outcome": "unknown"}`) or refused (410);
  - `deadLetter`, over HTTP `POST .../{Msg}/~DeadLetter`, reports a message that the broker ended. `p~DeadLetter` goes to the monitors, to the goals and to the trace;
  - `places`, over HTTP `GET .../~places` and the header `Places`, says how many messages the adapter may ask for;
  - what a broker does against its declaration is a breach: sends that never arrived past `loss`, a message sent again after its `Ack`, two messages of one key, one without a free place, one id for two messages;
  - what a sound broker can do and the runtime cannot decide is told by `onNotice`: a message that came again after its `Ack` and did not run, for example;
  - a delivery does not run where the broker does not have the message any more, by its answer to a `Nack`, and an `Ack` that is on its way can be the reason;
  - where the next message of a key shows that the broker gave up the one before it, the event `p~DeadLetter` is made before that message is handled, and the later report is `ignored`; when the step of that message throws or is refused, a notice tells of the event;
  - a timer that waits for room on a broker's queue is no longer lost where the settlement that asks for it again is not kept, or where the host's `schedule` throws at a settlement or at a step, in process, stored and over HTTP: the next settlement asks for it;
  - a step that finds no room on the broker's queue while messages there are not settled is `deferred` with the reason `receipt` (503), and not refused as `queue_full`: a message of any port is to be sent again,
    and a timer is asked for again once something settles;
  - a dead letter that breaks a property is told by `onViolation`, and by `onNotice` or on the standard error where the host has none;
  - **the adapter sends nothing further of a key while a request of it has no answer**, and applies an answer to exactly the delivery that it names (docs/spec.md has a check for that);
  - **each message that a step sends to a broker is a request of its own**, also with `serveDurable`, which sent those of one step as one unit, whose `Ack` and `Nack` had no `Answers-*` headers. An `Ack` or a `Nack` that is handed again counts as no copy. Another message does, and one that is handed again
    while a later one of its step waits is a new breach, "a copy out of place": no run of the model has it there. The option `copies` says that the adapter ignores a message that it has taken. The name of such a unit, for `settleUnit`, has the number of the message at its end;
  - an `Ack` that the broker refuses is the breach `ack_refused` only if the step sent it that took the delivery: the time of the delivery may be over before the `Ack` of a later step comes;
  - a breach that was told before under the same name (kind, port, key, id) is told as a notice, since it can be of another enqueue; and `dead_letter_inferred` is told too where the answer has no events (`authenticate`, `cors`, reads);
  - a store with such an instance is refused at the start by a version that does not know the ledger (`runtime.stored_needs`), and an instance from before is converted when it is read;
  - `viz openapi` describes all of this for a service with such a port.
- **A violation says when it may come from a copy.** In the durable mode the violation of a refused step has `copy`, the message's id, when that id was taken before and no `dup` of the port is left.
- **`viz openapi` (item 9, M4).** It prints the OpenAPI 3.1 description of a service over HTTP: the messages and reads that a
  client may send, the exact form of each value (dates included), the headers and the answers. The adapters' checks of a request's form and
  the description are read from one table, so a request has a right form when it is valid against the description and
  keeps its rules (`x-viz-rules`), and only then. `x-viz-numbers` says how numbers are read, and `x-viz-answers` what a client may
  conclude from each answer (to a unit of messages, 200 with the outcome of each: L0-F16 above). `--adapter` names the adapter described, and `--json` prints `{"result": "described", "code":
  "gen.described", "adapter", "document"}`. A service that the adapter does not start is the error `gen.openapi_not_served`.
  In a service with reads or senders, or whose host gives `authenticate` or `cors`, a body that gives a key twice in one object, an instant of 2^53 or
  more in size, and a number of an `ordered` field that is not the one its double is written as (`9007199254740993`, which no double is, and also 2^60 = `1152921504606846976`, whose double is
  written `1152921504606847000`: send such a value as a string) are now refused (400), as are a body of nothing but a byte order mark or other white space than JSON's, which was read as `{}`, and
  a path or a query with a byte that is not ASCII, or a tab, that is not percent-encoded: Node 22 refuses it itself, and Node 20 let it pass.
- **The operator's settlement of a unit no answer settles (docs/design/durable-op6.md 11.5, the assumption OU).** A unit
  that its receiver refuses for ever, or has recorded and cannot answer, held its queue with no way to end the wait.
  `DurableRuntime.settleUnit` settles it `taken` or `lost` on the operator's word, with a reason that is logged first;
  the adapter's notices give the unit's name (`HandOff.unit`, made of the commit that sent it and its queue: the same
  whichever messages of it a reply settles, and no other unit's; the key of a conversation is in it as a hash with the
  store's id, a pseudonym) and its messages. It ends the unit's last attempt for
  good, one that was answered or threw included, and is refused when a callback of the host has the unit handed before
  the commit. It is refused for a unit not at the head of its queue, and as `lost`
  while an earlier run with no stop record may hand the unit. When a commit throws (this one, or a step's that settles the unit), the
  attempt under way sends no more unless a read of the store shows that the commit was not applied. An attempt also ends
  with the quarantine of its instance. The adapter's pause between two tries, an hour when a receiver defers for as long, ends with the attempt
  (`HandOff.ended`, for a transport of the host too: called once, after the entry that ended the attempt), so `idle` does not wait for it. Nothing on the wire changes, nor the form of the store.
- **Reads and senders over HTTP: `serveDurable` (item 9 of 0.2, milestone M3; docs/spec.md, "Over HTTP"; docs/design/item9-proof.md,
  3.11 and 6.13).** The checks and the options `authenticate`, `cors` and `onRequestError` of `serveHttp`; `authenticate` is asked
  for a VIZ peer too, and is given the store its signature verified (`peer`). The ids of two callers are apart in the store. An
  id used again for another request is 409 `runtime.id_reuse`, by a hash in the commit's record (`input.content`, optional). An id used again on a port that the component requires, in another conversation, or beside a new one in a unit is refused the same way, with no breach. An id received before the host gave `authenticate` is not
  run again: 409 `runtime.received_before` (new), which tells nothing of the first. The signed string of a request has a line for
  `Viz-Contract` and one for `Authorization` when it has them (a hand-off has the second when its peer's URL has a user and a password). *Answers that change*: a request with a fencing header and an `Origin` is
  403 `runtime.peer_unauthenticated`, for every program and under `peerAuth: "none"` too, where it was taken. Tested by `test/frontend-durable.ts` and its mutations.
- **`serveDurable` refuses a start that no longer names its callers (item 9; `runtime.callers_unnamed`, new; docs/design/item9-proof.md, 3.13).** With `authenticate`
  the ids on record are by caller, and a start without it ran a retry again. The option `unnamedCallers: true` goes on all the same, with a notice; a retry is then
  409 `runtime.received_before`, and does not run, for every program of `serveDurable`; a VIZ peer's own is answered from its record.
  An instance has one more optional member in the store (`callers`). The refused start leaves the run that serves as it was,
  on VIZ's engine too: a `Store` may give `look()`, the store as it is before the fence (new, optional). A look that throws is made again, three
  in all; when all throw, or the first such commit comes between the look and the fence, the start is refused after its fence, and that run is over.
- **The durable runtime refuses to start on a store that a later version wrote and that it cannot follow (`runtime.stored_needs`, new; docs/design/item9-proof.md, 3.14).** The stored payload of an instance
  may have a list `needs`, the names of what a reader must know; this version writes none. A name is a member of the payload, or the path of a field elsewhere
  (`outbox.fence`). The start is refused before the fence, so a run that serves goes on, but in the cases of the entry above; no instance changes in any case.
  Tested by `test/frontend-durable.ts`, gate `needs`, and its mutations.
- **Reads and senders in `DurableRuntime` (item 9 of 0.2, milestone M3; docs/spec.md, "In the durable runtime";
  docs/design/item9-proof.md, 3.10).** `read` gives a value on the last committed state, with the instance's count of commits, and
  is refused on a fenced run; `receive` and `receiveUnit` take `sender`, checked before the store is read; `authorize` asks
  `allow` alone. `DurableRuntime` refuses only request clauses now (`runtime.frontend_forms`). Tested by `test/frontend-runtime.ts` and `test/zones-runtime.ts`, with mutations.
- **Reads and senders over HTTP: `serveHttp` (item 9 of 0.2, milestone M3, the first of its parts; docs/spec.md, "Over HTTP";
  docs/design/item9-proof.md, 3.9 and 6.13).** `GET {base}/v0/{entity}/{port}/{Read}` gives a read's value and version. New
  options: `authenticate`, which says who sends each request (a service with `from` does not start without it), `cors`, the
  pages that may call, and `onRequestError`. A request is refused by the first check it fails, before anything of the instance
  is read; its answer says nothing of other callers' requests or of the host's errors. The responses kept and the ids are by
  what `authenticate` gives, on a port without `from` too; without it, a port's callers share them. `Viz-Contract` refuses a client
  made for another version of the contract (`contractHash`). New codes `runtime.unauthenticated`, `runtime.origin_refused`,
  `runtime.contract_mismatch` and `runtime.rr_needs_durable`: `serveHttp` refuses request clauses, whose records must outlive the
  process. New in `Runtime`: `version`, `authorize`, `readArguments`, `ownConversation` and `needsKey`. A `Conversation-Key` that is not the instance's own is refused on
  a port keyed by the instance, for a message and for a read. A program without these forms, whose host gives none of
  these options, is answered as before. Tested by `test/frontend-http.ts` and its mutations.
- **`key fresh` in a contract with request clauses (item 9 of 0.2, decision Q17 (a); docs/spec.md, "Fresh keys";
  docs/design/item9-proof.md, 6.12).** `key fresh k: K` says that a key is used by one conversation only. The checker's client
  never opens a conversation with a used key, and its state keeps a used key only while the program can compare it (Lemma
  K, checked against the search that keeps them all). The runtime refuses such an opening while it remembers the key
  (`runtime.key_reuse`, reported as `client_deviation`). A counterexample gives each new value, one that `new` makes
  included, the name that `viz run` gives it, which keeps every used key. New codes `type.key_fresh` and
  `runtime.key_reuse`. A program without `key fresh` has the same verdict, the same states and the same module.
- **Requests, reads and senders in the generated code and the runtime, in process (item 9 of 0.2, milestone M2;
  docs/spec.md, "In the runtime"; docs/design/item9-proof.md, 3.8).** `viz gen` and `Runtime` take programs with request
  clauses, reads and senders. A request is answered once: `Delivery` has its `reply` (and `replies`, those of the step,
  also from `fire` and `timeout`), and a retry with its id gets the same answer with nothing run (outcome `replayed`, or
  the new `pending`). An id used again for another request is refused (`runtime.id_reuse`), and that and a request out
  of the protocol are each reported once, as the breach `client_deviation`. `Runtime.read` gives a read's value between
  steps. `receive` and `read` take the `sender`, refused with nothing left behind when `allow` does not list it
  (`runtime.sender_refused`), and reported when it is no value of its type (`sender_form`). A request whose bound may
  pass the end of the range of dates is refused. The durable runtime still refuses these programs
  (`runtime.frontend_forms`), and it, `viz gen` and `Runtime` refuse a component that is the client of such a contract.
  The validator has the rule R69, for reads. Tested by `test/frontend-runtime.ts` with its mutations, two conformance
  cases and `examples/cart` in process, and `run-timed.ts --frontend`, which now runs the generated module beside the
  interpreter. A module of a program without these forms is the same, byte for byte.
- **An example with a named time zone, `examples/daily-cutoff` (item 4 of 0.2, milestone M5)**: a daily collection at 16:00
  in Paris and a promise of 24 hours. Its wrong component is proved with a fixed offset, and has a counterexample on the
  day of 25 hours. docs/spec.md, "Named zones", also says what a proof assumes of the rules, and what to do when a new
  release of the tz database comes.
- **Named time zones in the generated code and the runtime (item 4 of 0.2, milestone M4; docs/spec.md, "Named zones";
  docs/design/item4-proof.md, 5.6).** `viz gen` and the runtime take a program whose date types name a zone. A module
  records each zone's name, the release and a hash of the rules its dates read, and the validator compares them with the
  source; `new Runtime` computes them from its own data and refuses a difference before any step (the new code
  `runtime.tz_mismatch`). A timer at a date fires at the date's first instant, across a jump or a repeated hour too. The
  runtime compares the host's tz data with the program's release at each step, and reports a difference, or a zone the
  host does not know, once per stretch as the breach `tz_rules_differ`; no step reads the host's data. The codes
  `gen.named_zones` and `runtime.named_zones` stay in the registry and are no longer given. Tested by
  `test/zones-runtime.ts`, ten conformance cases (`test/conformance/cases/zone-*`) in process and over HTTP, and the
  gates `f3` and `owes` of the durable runtime. A module of a program without a named zone is the same, byte for byte.
- **Named time zones in the language and the checker (item 4 of 0.2, milestones M2 and M3; docs/spec.md, "Named
  zones"; docs/design/item4-proof.md).** A date type may name a zone of the IANA database, `date 1h in A .. B zone
  Europe/Paris`, and the service then states the release of its rules, `tz 2026f`. A unit begins the first time the
  wall clock reaches its label, so a day may last 23 or 25 hours and a unit inside a jump has no instant: the boundary
  step skips it. `viz check` proves such programs exactly, and the `range` of a proof names the release and the zones;
  `viz run` follows the same clock, writes `start` with its offset, and refuses a start without one that the clock
  never shows or shows twice. New codes `syntax.zone_name_form`, `syntax.tz_form`,
  `type.zone_needs_tz`, `type.tz_release`, `type.unknown_zone` and `type.date_range_empty`. Tested by `test/zones.ts`,
  with its mutations, and `run-timed.ts --zones`, random programs around the transitions of random zones against a
  reference that computes the clocks by itself (G5). A program without a named zone that is accepted gives the same output, byte for
  byte (G7, `test/differential/dates-golden.json`); of the refused ones, three messages now mention a zone or `tz`
  (`syntax.date_needs_zone`, `syntax.offset_form`, `syntax.expected_service_item`), with the same codes. The VS Code
  extension's checker, whose build had stopped working, builds and loads again, with the zones, and `npm test` runs the
  extension's tests on it (`test/vscode-checker.ts`).
- **`viz run --seed` with time.** A seeded run ended in an error when a timer was at its deadline and time could pass to a
  later one, in most runs of a program with two timers, and in every long run of a program that reads a clock of
  dates. Now what is due comes first, time also passes from unit to unit, and the run stops at the end of the range
  (`stop.no_action`). A step refused there says that the range has ended, whichever clock is declared first, and a
  crash of the checker inside a trace's step is no longer reported as an invalid trace. A start with many decimals of a
  ms no longer ends a seeded run with a plain error: a number of ms is read as the decimal it is written as, in an
  `advance` and in the `times` of a delivery alike, a step that would pass the exact integers is not taken (another is
  drawn), when only time is left it passes up to the last exact instant, and a run with no other step left gives
  `trace.decimals`, with its steps. The API's `scale` of a run must be a power of 10, as it says: another is refused
  (`trace.invalid`), and one below 1 now runs a program with dates.
- **The last instant of a run with several clocks of dates (docs/design/item4-proof.md, O4).** When `viz run` advances
  to the exact end of a date range, every other clock now shows the unit that ends there, as in the checker; before, a
  clock with a boundary at that instant showed its next unit unless a timer waited for it. The same holds
  for a counterexample that ends at that instant. Only the `today` (and the `tick` of the enabled steps) at that last
  instant changes, also in fixed offsets: of a counterexample, the dates of its last step, and never the result, the
  property or the steps. Reviewed and accepted by the maintainer.
- **The tz data of named zones (item 4 of 0.2, milestone M1; docs/design/item4-proof.md).** The reader of compiled
  zones (`src/lang/tz.ts`: TZif version 2 or later and the rule of its footer, expanded as far as a date type needs; a
  file it does not understand in full is refused), the wall clock of a zone (`src/lang/dates.ts`: the first instant of
  a label, the monotone wall clock, the unit of an instant), and the build script of the vendored files
  (`scripts/tz.ts`), which takes the archives of the release pinned in `scripts/tz-release.json` and downloads
  nothing. The package ships the 341 canonical zones of release 2026f (`tz/`), and CI compiles them again and
  compares. Tested by `test/tz.ts` (gates G1, every zone against the release's own `zdump` through 2100, and G2, with
  their mutations) and `test/tz-host.ts` (G4: the same output under three host time zones). The reader also refuses a
  file whose local time types, names or marks are out of range, a time with a sign in a version 2 footer, hours of three
  digits where the format has two, and a footer whose daylight saving or name is not that of the last transition, when
  there is one; the build script checks the release each archive states.
- **`viz run` with reads (item 9).** A read that a goal names no longer has the limit of the checker's list of choices, and
  a seeded run that ends with `no action enabled` lists the reads that no property names.
- **Requests, reads and senders in the language and the checker (item 9 of 0.2, milestone M1; docs/spec.md, "Requests,
  reads and senders").** A contract may pair each request with its replies, `request Add -> Added, Full within 200ms
  else Busy`: the protocol then alternates request and reply, and the checker proves the generated property
  `cli.Add.answered`, for each conversation, that the reply comes in time. On such a `provides` port the client takes a
  reply in the step that sends it, and a refused request returns it to the state it was in. A contract may declare
  reads (`read Total: Amount`), which the component defines (`read Total = total`): each is evaluated in every reachable
  state for every argument, and `cli@Total(v)` is an event of properties. A port may have senders (`from Role`), with
  `allow { cli?Add by Customer }` listing who may send each message and make each read; a handler binds the sender
  with `from who`. A port may declare its service budget, `serve within S`. A proof lists `requests`, `reads` and
  `senders` as data. What the runtime runs of them is the entry of M2, above. New codes `type.rr_*`, `type.read_*`, `type.sender_*`, `limit.read_arguments`,
  `syntax.request_clause_form` and `syntax.allow_form`; the example `examples/cart`; the gate `test/frontend.ts` with its
  mutations, and `run-timed.ts --frontend`, random programs against the reference explorer and against the rules written
  a second time (which steps are possible; of each step the events, the refusals, the handler that runs and the
  whole state after, that of a violation too, with every field of the result; the faults on the requests and on the way
  to a backend; and the checks on a state and the bounds of time; but not what a handler computes), with a sweep of the mutants of the step
  function that says what those rules hold (`test/differential/sweep-rules.ts`, run by hand), which fails when a rule, or a form of property that reads a sender, has no program on some kind of port
  (docs/design/item9-proof.md, 11.1). `run-timed.ts` refuses a `--count` below 1, and says that a run of fewer than 150
  programs does not hold that table. No other program changes.
- **The mode of the search of brokers and its conditions (item 3 of 0.2, milestone M1; docs/design/item3-proof.md).**
  `viz check --brokers native` or `--brokers reference` (the option `brokers` of `check`). Given, every result except an
  error has the new key `search`: the mode and, for `native`, for each port with `redeliver` or `dead_letter`, the
  reductions the search made (`layers`), those whose conditions hold and that this version does not have
  (`not_built`), and the conditions the port fails, each with its reason (`failed`: NB, c1 to c5). **This version makes no
  reduction:** both modes run the reference search, `searched_by` says `reference` for every port, and no verdict, count
  or counterexample changes; without the option the output is what it was, byte for byte. `--text` prints the same in
  lines. The conditions are in docs/spec.md ("Brokers"). New tests: `test/brokers-native.ts` (a program for each way to fail a
  condition, a mutation of each test of one, both modes over the corpus, and gate G3 run on the reference search
  against itself, with the explorer `test/broker-explorer.ts`); `test/broker-measure.ts` measures the broker programs of the
  corpus (the design document, 15.1), `scripts/bench.ts` has the broker family in both modes and `scripts/bench-scale.ts` takes
  `--brokers`. Two rows of the document's section 1.3 are corrected (92,028 and
  209,450 states in the reference; no count of the checker changed). Layer A is not built (Q7).
- **`--brokers native` searches with fewer states (item 3 of 0.2, milestone M2; docs/design/item3-proof.md, 15.2).** On a
  port with `redeliver` or `dead_letter` that meets the condition NB, the search stores one state for all the orders of the
  port's conversations (layer B). The result is the same and every counterexample replays with `viz run`; of several
  violations of one depth, another may be reported. A state whose conversations hold each other's keys in too many ways
  makes the search start again without the reduction (the condition `bound` in `failed`). `search` says `"searched_by":
  "native"` and `"layers": ["B"]`. Two more cases fail NB: a component not written in the language, and `--accelerate` on a
  program with time. Only `--brokers native` changes: without the option, and with `reference`, every output is the same,
  byte for byte. New test: `test/brokers-orbit.ts`. The document claimed counterexamples of the same length; they can differ
  by one step, and it now says when.
- **Acceleration of periodic timers: `viz check --accelerate` (item 7 of 0.2, milestones M1 to M5;
  docs/design/item7-proof.md).** Off by default; without it every output is as before, byte for byte. With it
  (`accelerate: true` in the library), the search with time skips the whole periods of a timer that re-arms itself in
  which nothing else can happen (Theorem B): the 5 s poll of `test/time.ts` takes 6 states whatever its deadline,
  against one per period. Where something else can happen in the period (a client that may send at any time), and the
  timer lag is not 0, it explores all the periods from the (period / lag)-th on as one zone (Theorem A): a 1 s heartbeat
  with a lag of 50 ms takes 116 states inside a minute or a month. It does so only when more than four of them come
  before any other deadline: taking fewer stored more states than the plain search in programs with two periodic timers;
  and only when they start within the program's durations, since after them the periods are one zone without the option
  too. There the cost still grows with the deadline (O6). The result is the same whenever both searches conclude, and
  the counts differ. The option never loses a verdict: when the accelerated search stops at a limit, the search without
  acceleration runs with the same budget and its result is given (Proposition D). A violation found after a chain
  skipped or a tail is reported by the search without acceleration, counterexample included; when that search reaches a
  limit first, the counterexample is the accelerated search's own, with every period as its own steps, replayed by `viz
  run` and marked in the result, or past 100,000 skipped periods, or 100,000,000 characters of steps in them, the result
  is `inconclusive` with the new code `limit.accelerated_trace`. The new key `acceleration` (`jumps`, `tails`,
  `stepped`, `note`), only with the option and only when the search met such a timer, says what was skipped, what was
  taken as one zone, and what is not accelerated yet: periods in which something else can happen, with a lag of 0 or
  with another deadline too soon. A program with a clock of dates (`now(D)`, a timer at a date, a window of a date
  field) is searched as before (section 5.1 of the document goes through the forms of 0.2). `test/accelerate.ts`, with
  53 mutations, and `test/differential/run-timed.ts --periodic`; the conformance case `heartbeat` has a periodic timer.
- **A counterexample of any length is printed.** `viz check` ended with `Invalid string length` and exit code 4 when its
  result was longer than the longest string of the platform, some 540 million characters (28,000 periods of a timer with a
  map of 100 entries in the state). The result is now written step by step, as JSON and with `--text`, with the same bytes.
- **`viz run` looks up the answers of pure externals that it keeps.** It read all of them again at each step, so a
  counterexample of 4,000 periods that each ask about a new value took 24 s, and takes 2 s now.
- **Long counterexamples with time are solved in time that grows with their steps, and not with their cube.** The solver
  of the instants (`solveTrace`) finds longest paths over the bounds of the trace and no longer closes a matrix of all
  pairs of instants: 400 steps took 9.7 s, and 20,000 now take 0.1 to 0.4 s in the shapes measured. That it grows with
  the steps is proven for each number of clocks alive at once, by whose square the cost may grow too
  (docs/design/item7-proof.md, section 8). The instants are the same: `test/solve-trace.ts` compares the two on random
  traces.
- **Engine E4 takes opaque values (item 5 of 0.2, milestone M1; docs/design/item5-proof.md, PO7).** `viz check --engine
  bdd` accepts opaque types in variables, message fields and the arguments of externals that are not `pure`, and
  properties that bind opaque fields; it refused such programs before (`type.outside_e4`). An opaque value stays in the
  skeleton, in the default search's canonical names; a peer's message takes its opaque fields one after the other (a
  value of the state, one a field before it took new, or one more new one); a counterexample gives each new value a name
  not used before, and is replayed by `viz run`. Dates, durations beside opaque values, and the other forms of 0.1 are
  still refused. No result of a program E4 took before changes, but at a cut (Fixed, above; gate G4: 1,000 random
  programs, those of `test/e4.ts` and the corpus, byte for byte against outputs recorded with the engine as it was). New
  gates: `test/differential/run-e4.ts --opaque` (G1 and G3: 3,000 random programs of `generate-opaque.ts` against the
  default engine) and `test/e4-opaque.ts` (the corpus, directed programs and 13 mutations). Open item O7: the ids of
  copied messages on a requires port can give E4 more skeletons than the default search has states.
- **Engine E4 takes the clock of dates (item 5 of 0.2, milestone M3; docs/design/item5-proof.md, PO8, Lemmas 9 and
  10).** `viz check --engine bdd` accepts `now(D)` and the windows of received fields, in fixed offsets and in named
  zones, in a program without `time`; it refused such programs before (`type.outside_e4`). The boundaries of the clocks
  are one list, and a state holds the number of those passed. Ten years of minutes with a window and a stored `now(D)`
  are proved in seconds, where the default engine lists every start. A range with more stretches than `--max-states`
  ends `inconclusive` (`limit.date_stretches`), as without it. The verdicts, the `range` of a proof and the `start` of a
  counterexample are the default engine's. No result of a program E4 took before changes, but at a cut (Fixed, above;
  gate G4). New gates: `test/differential/run-e4.ts --clock` (G2: random programs of `generate-clock.ts` against the
  default engine and the reference explorer, which walks every instant) and `test/e4-clock.ts` (the list of boundaries,
  directed programs, wide ranges, the mutations).
- **Engine E4 takes dates, without their clock (item 5 of 0.2, milestone M2; docs/design/item5-proof.md, PO8).** `viz
  check --engine bdd` accepts date types and values of `duration` types in variables, message fields and the arguments
  of externals that are not `pure`; it refused such programs before (`type.outside_e4`). A range of a hundred years of
  minutes costs 26 bits a place, where the default engine lists its units. The four calendar functions are tables made
  with the calendar and checked at every point before they are used; every error of a date is the default engine's, with
  its text and line. The dates of a named zone are taken too. The new code `limit.e4_calendar_calls` (`inconclusive`)
  says that the tables of a check would take more calls of the calendar than `--max-states`; equal rows of a table are
  kept once, so a table within the budget does not exhaust the memory. A property that binds a date is refused (open
  item O8). No result of a program E4 took before changes, but at a cut (Fixed, above; gate G4). New gates:
  `test/differential/run-e4.ts --dates` (G2: random programs of `generate-dates.ts` against the default engine and the
  reference explorer) and `test/e4-dates.ts` (G6: the tables; directed programs and the mutations).
- **A coded error for the calendar outside its domain (item 5 of 0.2, owner decision O6 (a);
  docs/design/item5-proof.md section 12).** **Verdicts change for programs that reach it.** `add_months`,
  `month_start`, `day_start` and `weekday` of an intermediate date outside the instants the calendar covers (wall time
  before -271821-05-21 or from +275760-09-13 on, for example `d + 100000000` days) are now the runtime error
  `runtime.calendar_out_of_range`, with the call's line, in `viz check`, `viz run`, the runtime and the generated code.
  Before, all but `day_start` gave NaN: a comparison with it was silently false, so a program could be proved, or
  refuted on a property, on a value that is no date, and an integer operation on it failed with the JavaScript
  engine's own message. `day_start` still gave a right value there, and so did some calls of the others within 31 days
  of the lower end; they are the same error now, so that the domain is one for all. No example, conformance or exactness
  case that existed before changes. New: the code, the conformance case `calendar-domain`, the lemma checks
  `date.domain`, and in `test/dates.ts` both ends of the domain with 13 mutations of the check.
- **Retention by age in the durable runtime (item 1 of 0.2, milestone M4c's part on OI-12 (b); docs/design/durable-proof.md
  Q10 amended, 3.2, 3.7, L9a).** Built as an option internal to the durable runtime (`aged`, per provides port:
  `expiry`, `skew`, both required, and `capacity`, by default the id horizon), which no host can set before item 9's
  milestone M3 builds the expiry check it is combined with: it is not part of `DurableOptions` or
  `DurableHttpOptions`, the `runtime/durable` module stays outside the package's exports, and `serveDurable` refuses
  an option `aged` with a TypeError (as the 0.1 `Runtime` refuses a key `age` in its option `retention`). On a port that has it, each commit's ids, response index entry and `dedup`
  records stay until the first reading of the port's clock past the commit's stored expiry instant (its instant plus
  the run's `expiry` and the largest skew any run used), never dropped by count, and leave together once the model
  keeps none of the records; the clock never goes back (a step back of the host's clock is reported through
  `onNotice`); a new id that finds the port full, or that arrives while an id an earlier run dropped could still be
  let through after a raise of `expiry`, is deferred (503 `deferred`, reason `retention`, `retry_in` and
  `Retry-After`), nothing committed or recorded; a unit with more ids than the capacity, none of them recorded, is
  refused with 422 and the new code `runtime.unit_over_capacity`, which a VIZ sender takes as a refusal, once the
  reading is past the drop bound plus `expiry` (deferred before). What a run without the option left is stamped by an
  observation commit at the first request with ids that meets it; a request with no id adds no entry to the port's
  response index; `expiry + skew` is at most 2^48 ms, and a reading whose expiry instant is not a safe integer is
  refused (a RangeError) before the step. Ports without the option are unchanged. The gate `retention` of
  `test/durable-runtime.ts` (on the reference store and on the engine) and 37 mutations, each failing it.

- **Authenticated peers in the durable HTTP adapter (item 1 of 0.2, milestone M4c's part on OI-13 (a);
  docs/design/durable-op6.md section 11).** **Breaking: by default `serveDurable` refuses the fencing headers.** A
  request that carries `Viz-Store`, `Viz-Generation`, `Viz-Fence` or `Viz-Fence-Store` is answered 403 with the new
  code `runtime.peer_unauthenticated` unless it is signed by a peer the service knows, and a sender takes no answer
  with fencing headers it cannot verify. Two durable services that exchange hand-offs must configure the new option
  `peerAuth: { key, peers, ports? }` (an Ed25519 private key, `node:crypto`'s `generateKeyPairSync("ed25519")`, and
  each peer store's public key by its store id; optionally the ports bound to a peer store, or declared `"outside"`),
  or opt out with `peerAuth: "none"`, which keeps the behavior of M4b-1 (the fencing headers taken from anyone) and
  says so in a notice at the start. With keys: each hand-off carries `Viz-Signature`, an Ed25519 signature over the
  request's string (`requestString`: the method, the path, the fencing headers, the ids, `Conversation-Key` and the
  body's bytes, length-prefixed); the receiver checks it after the fencing headers' form and before the body is
  parsed or the instance read, and records nothing for a request it refuses; every answer written once the body is
  read is signed over the answer's string (`answerString`, which holds the request's), while the 404, 405 and 413
  written before carry no fencing header and no signature; on a port bound to a VIZ peer (in `ports`, or learned from
  a verified answer) an answer that does not verify, one without fencing headers included, is no answer (`unknown`,
  handed again, reported through `onNotice`); the store's id and public key are written in a notice at the start. A
  503 or a 403 `runtime.peer_unauthenticated` of a VIZ receiver keeps the unit in flight, never settled `lost`: it is
  handed again at the body's `retry_in` or `Retry-After` (a 503), or after `retryDelay` (a 403, reported); before,
  a deferral answered at every try ended `lost`. The durable runtime gains the transport's answer `deferred`, the
  option `onDeferred` (the host releases a deferred unit), and `HandOff.peer` (the port's learned VIZ peer). A
  `Viz-Signature` without fencing headers is answered 400. A sender keeps an answer's body up to its `maxBody` to
  verify it; a hand-off with a signed value that HTTP does not carry as it is (a `Conversation-Key` with a space at an
  end) is never sent, and `serveDurable` does not start with such a store id. The gate `peer-auth` of
  `test/durable-runtime.ts` (both stores) and 32 mutations of G6; the gate `http` runs M4b-1's wire under `peerAuth: "none"`.
  docs/design/durable-proof.md (1.3, 3.5, M4c) and durable-op6.md section 11 mark the part built; the 422
  `runtime.unit_over_capacity` and the 503 of retention by age come with that retention.
- **Retention by age and authenticated peers: the design of item 1's M4c (design amendment, no code changes).** The
  owner's decisions of 2026-12-21 on item 9's open items OI-12 (b) and OI-13 (a), the follow-ups of M4b-2, written
  into the design documents before anything is built. docs/design/durable-proof.md: Q10 amended (a port may opt in to
  retention by age, also a `dedup` port, as every rr provides port is: each entry of `seen`, of the response index and
  of the `dedup` records kept until its commit's instant plus `E + σ`, never dropped by count, an internal option
  until item 9's M3 turns it on with its expiry check; the counts a capacity; a new id on a full port deferred, 503
  `deferred` with `Retry-After`, nothing committed), L9a (L9 as a theorem on such ports, with its proof), the ledger,
  3.2, 3.4, 3.5 and 3.7, the gate `retention` and its mutations, and milestone M4c. docs/design/durable-op6.md section
  11: the fencing headers taken only from an authenticated VIZ peer (an Ed25519 signature, `Viz-Signature`, over the
  method, the path, the fencing headers, the ids, the conversation key and the body itself, length-prefixed, an
  answer's string carrying the request's; `peerAuth` binding each store id to its key; 403
  `runtime.peer_unauthenticated` before anything of the instance is read; refused by default, `peerAuth: "none"` as
  the opt-out, a breaking change once built; answers signed and verified by the sender), Lemmas AP and AR (a replayed
  signed request is a network copy, no nonce needed), the named assumptions PK and EU, the gate `peer-auth` and its
  mutations; and the senders' rule: a 503 `deferred` or a 403 `runtime.peer_unauthenticated` of a VIZ receiver keeps
  the unit in flight, never settled `lost`. docs/design/item9-proof.md: OI-11, OI-12 and OI-13 and their restatements
  point to these, and section 14 records the decisions. docs/design/refusal-policy.md 4.2 and section 7: the durable
  sender's handling of a deferral, checked against `wait`.
- **The monitors of Theorem 1', Q10's bounds, O2 (b) and PO11 met in full in the durable runtime (item 1 of 0.2,
  milestone M4b-2).** docs/design/durable-proof.md 4.7, 3.2 and Q10; durable-op6.md section 10 (O2 (b));
  po11-proof.md section 9.
  - *The monitors of 4.7* (`packages/vizlang/src/runtime/durable/`): the payload gains `mon` (a payload written
    before has counted nothing): on each `provides` port without `dedup`, the ids taken and the messages of each queue of which a copy may still come
    (`near`), and the copies counted against each `dup` budget. A message whose id was taken before on such a port
    runs its handler as a copy, and is a breach when it comes farther behind its message than a run of the model has a copy (a copy out of place; Lemma CP) or when its port has no `dup` left (each copy spends one). A unit handed again
    (`HandOff.again`) to a receiver that may act on copies is counted, one `dup` of its port per message, by an
    observation commit before it is handed (PUBLISH line 3); a copy beyond the budget is a breach that commit
    records. The new option `copies(queue)` says which receivers may act on copies. Its default is the owner's
    decision Q16, "learn VIZ peers": every receiver but a VIZ peer, one that has answered a hand-off on the port with
    its fencing headers (it answers a copy from its response index and acts on none); a receiver not heard from yet
    is counted, and one that takes a unit without fencing headers is forgotten as a VIZ peer. A unit goes uncounted
    only when every earlier attempt of it was handed by the same run and answered with the peer's fencing headers;
    after an attempt with no such answer (a lost answer, or an attempt of an earlier run) each later hand-off of it
    is counted. The owner's decision
    on the network's copies: assumption EA6, named, on a port whose `dup` budget the runtime's copies spend the
    network does not duplicate the component's messages (the runtime is the only source of their copies); the HTTP adapter meets it
    by construction (one request per try on one connection, nothing below the runtime sending again), a proxy that
    replays requests breaks it, and with any other transport the host is responsible for it.
  - *Q10's bounds*: the new options `idHorizon` (the ids kept per port, default 4,096, the oldest dropped first, never
    the id of a record kept) and `recordHorizon` (the `dedup` records kept per port beyond the model's, default 64,
    as before); a value that is not a whole number, or an `idHorizon` below 1, is refused. A record dropped is remembered while its id is kept: a copy of it is a breach, and is not run (the
    model would replay it), also on a `key exchange` port with `dedup`, whose record has no key whatever key the host
    gives; so is, on a keyed `dedup` port, a copy of an id taken in another conversation that finds no record in its
    own (L4 of durable-proof.md 4.5; the 0.1 runtime still runs it as a new record). A retry beyond the response
    horizon is found on a `provides` port without `dedup` too. A new id is numbered
    one past the highest kept by a loop (a spread of many ids as call arguments threw a `RangeError`); and an id is in
    the list of one queue at most (the queue that took it first), so what is kept of the
    queues is at most the ids kept, whatever conversation keys a client sends. A prune reads each port's ids
    seen once, as a set, to keep the dropped records whose id is still kept (it built an array of them per dropped
    record: with about 4,000 dropped, each delivery took about 50 ms, now under 1 ms; the same records kept, in the
    same order).
    The 0.1 runtime gains the options behind them (`retention`, unset in 0.1, which keeps its behaviour, and
    `onOccurrences`) and `recordDropped`, `recordTaken`, `recordsTaken` and `recordElsewhere`.
  - *O2 (b)* (`stopLifts` in `packages/vizlang/src/runtime/store/rule.ts`): a hold none of whose lower runs may
    still act (each one's stop record found by the listing before the read: the operator's, OL, or the run's own,
    Fact S) is lifted by a commit, also on an outbox entry a lazy receipt settled, and released by a later one (the
    hold judged is the one the commit keeps, as its own R4 raises it: R4 is stated once, `heldAfterR4`); the
    lifts on an operator's record are counted with its tombstones' (`monitors().operatorLifts`). While a hold waits on
    a stop record not found, the stop records are listed again before each read (`holdsWait`), as while a tombstone
    waits, so a run stopped later lifts the hold at the next commit, not only after a restart.
  - *PO11 met in full* (po11-proof.md section 9): an occurrence a unit refused whole found is identified by its
    identity in the monitors' ledger, so each retry of the unit has the same id (`o-...`) and reports nothing again;
    what the runtime finds about a request before any step (a retry beyond the response horizon, a unit partly taken
    before, a copy without its record, also a unit member whose record an earlier member of the same unit dropped,
    the unit then refused whole, what its earlier members found committed and reported first, each with its own
    id) is committed in an observation commit with a deterministic id (`f-...`, from
    the instance, the port, the conversation, the sorted message ids and the kind of finding), reported with it, and
    thrown as a `StepError` with it: exactly once within a run, at least once across a crash, the same id in every
    run. `onBreach`'s fourth argument is the id of every report; `Delivery.breach`, `tick().breach` and an HTTP
    answer's `breach` carry none (`commitOf` and `StepError.id` give it in process). A `StepError` whose breaches
    are all recorded carries the id of their record: its step's own commit's when that commit recorded any of them
    (also a retry that finds an occurrence recorded before and a new one), else the id its first breach was recorded
    under (a retry that commits nothing). New on `StepError` (an API addition, the owner's decision): `ids`, the id
    each breach was recorded under, index for index with `breach`, each matched to its record by its occurrence, not
    by its text (two occurrences may share it), every one defined (the durable runtime throws a
    `StepError` only once each of its breaches is recorded, which every gate checks; undefined is the 0.1 runtime's);
    `id` stays for compatibility.
  - *The HTTP adapter*: `serveDurable` gives the runtime an `onBreach` of its own when the host gives none
    (`breachToStderr`: each breach to standard error, with its id), so every breach is reported and marked reported
    and none waits in the payload; a breach never also goes to `onError` (the rule of one report). Its transport ends
    a hand-off `unknown` at the first try with no answer that proves the unit not taken, and the publisher hands it
    again after `retryDelay`, counted as a copy; the transport no longer tries again itself after such a try. Both
    adapters take the option `maxBody` (the largest request body, default `MAX_BODY`, 1 MiB).
  - *Gates*: `copies` (both stores: the input copies, a restart keeping the counts, `idHorizon`, the count before a
    hand-off, beyond the budget, across a crash between the count and the hand-off, `copies: () => false`, a copy
    without its record, its id across attempts, runs and a crash, a retry beyond the horizon without `dedup`, and O2
    (b) on a lazily settled request, with and without the operator's record); G1' in `g1` and `g1-engine` (in every
    run the receivers act on copies, and each unit handed again is counted by the commit just before it, against the
    model's budgets; and the extended run, the trace with each counted copy as the model's `dup` and `env_receive`, is
    run in `viz run`, a refusal for want of budget coinciding with a budget breach reported, and the converse (the
    copies to the component the network made and never delivered left out, and an original it lost whose copy was
    delivered where the trace without it is a run of the model, a run outside EA6 excused, no other);
    `extendedRun`, `withoutUnseen` and the per-step hook `Transport.step` in test/conformance/harness.ts), and
    `g1x`, G1''s own checks on crafted runs (a replay is taken only when it reaches the end of the extended run:
    `viz run` stopping it before, for a violation other than the one the trace ends in at its last step, or for an
    external result missing, fails G1'; `replayEnd`), with a mutation of the harness that takes such a replay as
    complete (`g1x-replay-short`); `f3`, `unit`, `ol` and `http` extended; `g1-engine` gains order-lease, a
    pair with a `dup` budget (six pairs; quick: charge-timeout and order-lease); `identity`, new: the rule of
    occurrence identity explored on seeded random sequences against an oracle of it; 79 more mutations of G6, each
    failing a gate, and one of the store's (`o2b-read-hold`). A copy the runtime answers from a `dedup` record or
    discards on a requires port spends a `dup` too (a broker's redelivery none, on any port whose broker redelivers;
    a copy whose delivery changes nothing, rejected or refused for a violation, none: Lemma N of durable-proof.md
    4.7, the owner's decision, and G1' replays the run without it and the `dup` or `resend` that made it; nor a
    message the protocol rejected before, on a `dedup` port too, where an id is taken before only when its delivery
    made a record), and the count commit's record names the copies it counted, and an id repeated within one unit is a copy as well. PO11 (i)
    has one rule of occurrence identity: A2 (the timelines) and A3 (the date clocks) each count their own
    observations in the instance (`InstanceData.obs`), and A1 (the lags) places an occurrence by the deadline's arming
    and its generation, both kept only when the instance is committed; an occurrence is identified by that place, and
    kept in the payload (`known`) until the committed instance has passed it (`Runtime.absorbed`), a tick committing
    when it would drop one. So a tick, a timeline-window rejection or a keyed deferral numbers apart no occurrence of
    a monitor it did not run, and a retry of a refused unit whose clock moved on reports an overdue arming once. The
    run's memory of the occurrences it reported drops, at each commit, those the committed instance has absorbed.
  - *Changed, with their upgrade impact*: a host of `serveDurable` without `onBreach` now finds the breaches on
    standard error, with their ids, and no longer in `onError` (one report per breach); a host that has `onBreach`
    sees no change. A unit whose try had no answer is handed again by the publisher after `retryDelay`, not by the
    adapter's next try, and to a receiver that may act on copies it is counted first, so a program with no `dup`
    budget on that port reports a breach for it: set `copies` (or give the port a `dup` budget) for receivers that
    ignore copies (EA4). A finding about a request before any step is now a `StepError` with an id, and the
    request's instance gains an observation commit. `serveHttp` (the 0.1 adapter) takes `maxBody` too: its default is
    the 1 MiB it had, so nothing changes unless it is set; a host whose clients send larger bodies can now raise it.
    No verdict changes.
- **The proof document of item 9 of 0.2, the frontend contract (PO12 to PO15, and PO19 proposed; a draft for
  review).** docs/design/item9-proof.md defines a frontend as the checked peer of a `provides` port and states the
  language changes: request/response contracts (`request Req -> R1, R2 within D else T`, with type rules that make the
  protocol alternate per conversation and a generated timed `respond` the checker proves), reads declared in the
  contract and defined by the component as pure expressions, senders (`from T` on a port and an `allow { … }` block,
  deny by default), and the contract's hash (`Viz-Contract`). It proves that each request gets exactly one reply
  within its bound (Lemma A and the checker's soundness), that the adapter answers a request with its own reply,
  correlated by the request id and never by the conversation key (Lemma C), that a reply can be taken in the step that
  sends it (Lemma ET) and that an HTTP client's lost requests, lost responses and retries are delays or absorbed copies
  (Theorem F), that reads change nothing and are linearizable on one node, that a forbidden sender is refused before
  anything of the instance is read, that the generated OpenAPI description accepts exactly what the adapter accepts
  (with the rules no OpenAPI parameter can say listed as data), and that a generated client (a fixed library,
  `packages/vizlang-client`, over generated data) behaves as the model's free peer, with D-FT-1's unknown outcomes never
  taken for "not taken" (a refusal before the response index on a retry included; a retry that arrives after its id
  has left the server's retention is an open item). It gives the ledger rows, the composition with item 1's durable
  mode, fencing and response index, an answer table of every HTTP status with its retry class and model image, gates
  with mutations, milestones, open items with proposed solutions, and decisions Q1 to Q21 for the owner. No code
  changes.
- **The proof document for native brokers (item 3 of 0.2: PO5, D12; a draft for review).** docs/design/item3-proof.md
  takes as its reference the semantics 0.1 already has (the std contracts and F9's freedoms, run by the step
  function's generic peer: there is no broker component in 0.1) and defines the native broker as three layers of
  `viz check`'s search, each with its theorem: a compact broker record (an isomorphism, so PO18 holds byte for byte),
  unordered conversations of a broker port (a strong bisimulation: the same verdict and counterexample length), and
  the broker's take of the component's `Ack` or `Nack` made in the step that sends it (a reduction that keeps the
  verdict, under conditions the checker tests per port). PO5 is stated for verdicts (the counts fall: on the queue
  worker with two jobs at once, measured from 209,450 states to 11,790), every native counterexample is rebuilt as a
  run of the reference that `viz run` replays, and nothing outside `viz check` changes, so the runtime's and the
  durable runtime's proofs stand as they are. It adds the ledger rows, the gates with their mutations, the
  milestones, the open items (among them a redelivery after a lost `Ack`, which the reference offers only as a
  reopening of the key, and a message that always fails on a `dedup` port, redelivered without end since a replayed
  `Nack` does not count toward `dead_letter`) and the owner's decisions Q1 to Q10. No code changes.
- **The proof document for named zones with daylight saving (item 4 of 0.2: D16, PO6; for review).**
  docs/design/item4-proof.md defines a date type with an IANA zone (`zone Europe/Paris`, the release pinned by the
  program), its units as labels of the wall clock with a monotone semantics for gaps and overlaps (a unit begins the
  first time the wall clock reaches its label; labels in a gap are empty; repeated wall times stay in the current
  unit), and proves that units are intervals partitioning the span, that `now(D)` never goes back, that the
  transitions in a span are finite and the calendar functions total, that the zone search of 0.1 stays exact with
  unit lengths in place of G (and is unchanged byte for byte for fixed offsets), and that the runtime computes the
  same clock from the same table (shared code, the zone's table hash in the module, the runtime refusing another
  release). It states the tz data's provenance as named assumptions, the gates and mutations, the milestones, open
  items, and eight decisions for the owner. No code and no verdict changes.
- **The proof document for engine E4 with opaque values and dates (item 5 of 0.2: PO7, PO8; for review).**
  docs/design/item5-proof.md keeps opaque values in E4's skeleton in canonical form and dates as integer places with
  `none` in the skeleton, encodes the calendar functions as piecewise-affine tables of value and error pieces checked
  exhaustively against `lang/dates.ts`, and the clock of dates of a program without `time` as a position in its list of
  boundary events (coincident boundaries of different clocks kept as separate steps, a clock's empty units skipped in
  one, as the default search does). It proves E4's verdicts equal the default search's by the quotient of the concrete
  system by the permutations of the opaque domain (equivariance, a level-preserving quotient, the data-independence
  bound of names), and the date encodings exact. It states the effect on counts (E4's skeletons at most E2's states on
  proved programs, programs E4 accepted before unchanged byte for byte), the gates and mutations, the milestones, open
  items, and five decisions for the owner. No code and no verdict changes.
- **The proof document for the acceleration of periodic timers (item 7 of 0.2: PO10; for review).**
  docs/design/item7-proof.md defines a periodic cycle (a timer that fires, re-arms itself for P and changes nothing
  else), proves the iterates in closed form, that the union of the iterates from ⌈P / L⌉ on is one zone (with an example
  of why the earlier gaps must be kept), that the periods in which nothing else can happen can be skipped in one step
  (for every lag, 0 included), and that the accelerated search, explored to the end, reaches exactly the discrete states
  of 0.1's and gives the same result whenever both searches conclude (near the state budget, the search's only budget,
  either one can be `inconclusive` where the other concludes). It lists exactly what changes with acceleration on
  (counts, which violation is reported and its trace; nothing with it off, the recommended default), how counterexamples
  are expanded period by period for `viz run`, the gates and mutations, the milestones, open items, and five decisions
  for the owner. No code and no verdict changes.
- **The proof document for fault injection, trace checking and measurement (item 2 of 0.2: PO3 and PO4, milestone M6
  of durable-proof.md; a draft for review).** docs/design/item2-proof.md defines the runtime's log (the commit
  records, their trace entry extended to hold everything a step read and produced, exported by a sequential exporter
  before a new clause D3 of the deletion rule lets a record go, with the rules W1 to W8 of a log's own form), and
  proves PO4: the trace checker computes the exact, finite set of model states that explain each prefix of a log,
  closed under the actions the runtime cannot see, and accepts a log, with a witness `viz run` replays, iff a run of
  the model records it; its first rejection is final; every effect leaves after its step's record is committed, and no
  committed record is lost before it is exported; with Theorem 1 (and 1'), every log of the durable runtime is
  accepted up to the first breach. It defines the injector's schedules (traces of the model in the single trace
  format, with delay directives for crashes, dropped answers, held requests and pauses) and proves PO3: every schedule
  is a run of the model; on the small examples, enumerated exhaustively, in process the injector plays exactly the
  model's runs up to a bound, so the fault behaviors the verdict covered, and over HTTP exactly the runs the transport
  can realize (a queue's units taken in order and whole), which are all the running system can do (Lemma U); on every
  other program it plays a run through every fault edge within the bound (run coverage there is an open item). It
  says what is measured and proves that a write-only observer whose calls return changes nothing the runtime does
  (Lemma M; an observer that never returns is an open item). It names every assumption, the gates G9 to G12 with the
  mutations each must catch, two bounded checks, the milestones M6a to M6f, four findings on the current code as open
  items with their proposed fixes (the trace entry cannot be replayed, a refused step leaves no record, records can be
  deleted before any export, losses are not counted against `loss`), and fifteen decisions left to the owner. It
  relies on EA6, Lemma N and G1' of milestone M4b-2, not yet merged. No code changes.
- **The HTTP adapter's durable mode, the receivers' rule R3, the operator's stop record and PO11 restated (item 1
  of 0.2, milestone M4b-1), with the durable runtime gated on the storage engine too.** M4b is split: M4b-1 is this
  entry; M4b-2 is the entry above.
  - *R3 in the runtime* (`packages/vizlang/src/runtime/durable/`): the payload gains `fence` (per sending store, the
    highest generation the instance has taken, as a receiver or from an answer) and `peers` (per port, the store that
    last answered a hand-off on it); a payload written before has neither, and reads as having taken nothing.
    `receive` and `receiveUnit` take the sender's `from`, `generation` and `echo`; a message of a lower generation
    of its store is refused with `StaleGeneration` before the response index is read, so a stale retry is refused
    too. Each `HandOff` carries the store's id, the handing run's generation and the echo of the receiving store's
    generation, and its `done` takes the answer and the answering store and generation: `fenced` stops the run (2.4),
    and an answer of a generation below the one taken of its store is no answer. The store interface gains `id()`
    (the same for every run on a store: the engine's is in its frames; the reference store draws one when created)
    and `stopRecord(g)`.
  - *The durable mode of the HTTP adapter* (`serveDurable` in `http.ts`; docs/spec.md): the fencing headers,
    `Idempotency-Key` as the message id answered from the commit record (F4 fixed, Q8), units of several messages
    in one POST, a VIZ sender's single-message hand-off received as a unit of one, a unit
    taken only on a 2xx answer, 412 for a refused generation, R6's stop flag tested in the same turn as a request's
    bytes are handed to the socket, each try bounded by its timeout from its start, and a stopped run answering
    nothing. A timer's refusal, without the host's hook, goes to `onError`, as in the 0.1 adapter (its breaches go to
    `onBreach` since M4b-2, above). An answer's body is drained, not kept. The 0.1 adapter shares its field and response
    helpers, and now tests a field's presence with an own-property test (a field named like a property of
    `Object.prototype` was taken as present).
  - *OL* (`operatorStop`, durable-op6.md 6.4, O5 (b)): the operator's command that writes the stop record of a run
    whose process has ended. It requires a reason, logs the command before the record is written, marks the record
    as the operator's, and skips a run already stopped; the runtime counts the lifts on operator records
    (`monitors().operatorLifts`) and lists every operator record in a store breach report. A stop record that cannot be read is a notice, read again at
    the next listing, and the lifts made on it before are counted once it is found the operator's.
  - *PO11 restated* (Q11, docs/design/po11-proof.md section 9): exactly once within a run, at least once across a
    crash for a breach a commit recorded, each report with the id of its commit. Rule H (a host error during the work after
    a commit): the acknowledgement, the timers, the reports, the hand-offs of every queue and the waiting settlements
    (at the restart, of every instance) are done whole whatever a host callback throws; the first host error is
    thrown at the end; when the commit recorded breaches and there is no `onBreach`, as a `StepError` with them and the
    id of their commit (`id`, new on `StepError`; a refused step's own `StepError` carries it too; `commitOf(answer)` gives
    it for a returned answer, an in-process lookup the wire never carries), else unchanged; a step's own `StepError` keeps its report's host error as `hookError`; only the run's own stop or store breach cuts the work (a peer's, thrown through a transport, is a
    host error); a transport that throws before it answers leaves the unit `unknown`. Rule S (the HTTP adapter's
    shutdown, one function for a failed restart, a failed listen and `close`): nothing more is armed, sent or
    settled, and every pause, try in flight (its request and deadline), timer and wake is cancelled. Only a report through `onBreach` marks a breach reported, so a run without the hook leaves
    the breaches pending in the payload rather than dropping them at the next commit; and a first tick outside the
    date ranges, on an entity with no stored instance, commits its observation.
  - *Gates*: `r3`, `ol`, `f3` and `http`, each on the reference store and on the storage engine; `g1-engine`, G1 on
    the storage engine (six pairs; a crash at every point reached, and a second); 92 more mutations of G6, each
    failing a gate. The full `test:durable-runtime` now takes about two and a half hours on one process
    (`g1-engine`: about 135 s, 13,855 runs), and much less on several (`--jobs`, below); `npm test` runs it
    reduced, about six minutes on one process with its mutations.
  - *Choices where the design is silent*, each stated at the code that makes it: the echo travels with a header
    of its own, `Viz-Fence-Store`, and lifts a hold only for the store it names (approved by the owner); a refused generation is answered
    412; `Viz-Store` and `Viz-Generation` (and `Viz-Fence` and `Viz-Fence-Store`) go together, else 400; a unit of
    one message is POSTed on the single-message path (a peer outside VIZ takes it), and only a request with the
    fencing headers and an id is received there as a unit of one (a client's is the 0.1 delivery); a retry answered
    from the response index at a higher generation than the fence holds raises it first, by an observation commit,
    when its recorded answer took the input (a committed rejection raises nothing, as its live refusal does not);
    a delivery the step rejects, committed as in 0.1, has no sender's fencing effects either, live or from the index
    (its generation raises no fence, R3; its echo lifts no hold, R4);
    a host callback that throws is kept apart from the runtime's work: a store breach's report that throws leaves
    the `StoreBreach` thrown (its `hookError`), a wall clock notice that throws is ignored, and in the HTTP adapter a
    host clock that throws in a timer's callback goes to `onError`, while one that closes the adapter leaves no
    timer armed and no step dispatched;
    a stop record that cannot be read is a notice, read again at the next listing; a unit is `lost` only when every try was answered (with the last answering
    run, whose generation is taken, and the answering runs of the earlier tries: a stale one at any try makes the
    unit `unknown`, R3), `unknown` otherwise; a try whose request cannot be built (a peer URL of another scheme) is
    never written, so a hand-off none of whose tries was written is `lost`, as with no peer URL; an answer that comes
    after the adapter closed settles nothing (a crashed run); a transport that throws before it answers leaves the
    unit `unknown` (rule H);
    an answer of a stale generation makes the unit `unknown`, even when it says `lost` or `fenced` (a stale 412 stops
    nothing); a request body over 1 MiB (`MAX_BODY`) is answered 413 and not buffered, by both adapters; past an
    input's take point (`takesBegun`: its commit begun, or the input found in the response index) a durable receiver
    answers only with the step's own answer, and closes the connection on any other failure, and the sender counts
    only an answer that proves the unit not taken as a refusal (a 307, a 308 or a 4xx, or any answer of a durable
    receiver; a 5xx or another 3xx without fencing headers is no answer, since a receiver may answer 303 to a unit that
    it took, and the operator is told of the unit), D-FT-1 (since M4b-2, the first try with no such answer ends the
    hand-off `unknown`, above); a repeated request is
    answered from the index only on a `provides` port; a stopped run closes the connections it would answer; a
    held unit that a lazy receipt settles keeps its hold, and so its entry is kept (no lift of R4 reaches a settled
    entry; approved by the owner; the stop records lift it since M4b-2, above); each stop record is read once per run, when first read successfully; `peers` is learned only from answers;
    `close({ stop: false })` ends a run as a crash, writing no stop record; a restart that fails clears the timers
    it armed, and a server that cannot listen (its port taken, or refused at once) ends its run as at a crash, with
    nothing armed.
- **The storage engine of the durable runtime (item 1 of 0.2, milestone M5), and its gates `test:durable-engine`.**
  `packages/vizlang/src/runtime/store/engine/` implements the store interface on files (docs/design/durable-proof.md
  section 6, with the fencing layout of docs/design/durable-op6.md section 4): frames with a header hash and a frame
  hash; the commit path (the version and generation checks, one frame, `fdatasync`, the writer's check of its next
  segment and of its own link count and length, then the index); recovery from the highest base up to the seals, with
  damage inside the log stopping it, a torn tail noted, and a whole last COMMIT frame that fails its hash copied to a
  side file that quarantines its instance; compaction that rolls first, links its snapshot as `BASE-M` and deletes in
  increasing order; the lock by generation (section 7, no takeover by rename); stop records (R6). Every file operation
  goes through a small interface, so the same engine runs on the real file system and on an emulated one.
  `packages/vizlang/test/durable-engine.ts` (`npm run test:durable-engine --workspace vizlang`; `npm test` runs it
  reduced) holds G3 (the engine against the reference model on seeded random sequences, also after recovery, on the
  emulated and the real file system), G4 (a crash before every file operation of two runs, every subset of unsynced
  directory operations and unsynced 512-byte sectors up to a bound, also inside recovery; damage after the `fsync`),
  G8 (two and three starters racing on a stale lock, every interleaving or a bound on preemptions; a writer paused at
  every file operation of its commits, checks and compaction while a new run fences, seals and compacts), and, with
  `--real`, G5 and G8 on real processes (killed writers, racing lockers, a takeover that fences a live writer). The
  mutations of G6 that M5's code carries, and forty beyond them, each fail a gate. Before it links a new segment, a
  run `fsync`s the directory, so that a crash never keeps a segment's entry and loses its predecessor's (a gap that
  would stop every recovery). No frame header crosses a 512-byte
  sector: an append whose header would cross one first fills the rest of the sector with `0xFF`, so a crash keeps a
  header whole or zero and never stops recovery (about `H²/1024` bytes per frame for a header of `H` bytes: 1.6 with
  1-byte instance ids, about 6 with 36-byte ids). The reference model (`MemoryStore`) and the engine refuse alike, by
  a thrown error before anything changes, an instance id that a frame's header cannot carry exactly (a lone
  surrogate, or more than 256 bytes of UTF-8: `checkInstance`, new export). durable-proof.md 6.7 gives the argument of
  EO case by case. Under EO's crash model, a crash that keeps the length of the last, unacknowledged COMMIT frame with
  a sector of it zero quarantines its instance: the false alarm OP-7 names; no acknowledged commit is lost. The owner
  decided (2026-12-17) that EO admits it, and only it, and that no crash stops recovery; G4 counts the quarantines and
  fails on any stop and on any other quarantine. Platform facts observed on
  Windows are recorded there (a file deleted while open reports no links, and its name stays listed until it is
  closed). No runtime dependency, and no verdict changes.
- **W-ext and W-peer closed by tombstones (item 1 of 0.2, OP-6; owner decision O5, 2026-12-17).** docs/design/durable-op6.md
  section 6 closes the two windows fencing left, with no assumption on timing: an HTTP answer to a client outside VIZ
  (W-ext), and a hand-off to a peer outside VIZ that does not honor the generation (W-peer), sent by a run after a
  later run fenced the store. Such an answer is true (its commit applied); what failed was naming it, once the later run
  released and deleted its record. A new rule, R6: the later run's first commit leaves a tombstone in the manifest (the
  key, the input's id or queue, the record's hash, and the generations that may still act on it) for every input record
  of a client outside VIZ that a lower run may still answer and for the head unit of every queue to a peer outside VIZ;
  the record is released as before; every breach names the tombstones; and a generation leaves a tombstone only on that
  run's stop record, which a run writes after it has stopped (every hand-off tests its stop flag in the same
  synchronous turn), listed before the lifting commit's read, or on the operator's logged assertion that the process has
  ended (OL, named). Lemma T proves that a breach then names every effect sent since the last passing check, with no
  window (Theorem P4F). docs/design/durable-proof.md and docs/design/roadmap-1.0.md (D-FEN-2, Q2) are updated. The
  bounded check `test:durable-op6` gains a client and a peer outside VIZ with R6 (no miss, also with a retry and with
  a faulty commit), the same without R6 (misses inside W-ext or W-peer only), and three mutations of the lift, each of
  which misses: by time, by a later commit of the older run, and by stop records read after the check. No code of the
  runtime changes and no verdict changes; every earlier result of the check is unchanged, state counts included
  (about nine minutes; `--full` about sixteen).
- **The durable runtime on the reference store (item 1 of 0.2, milestone M4a), and its gates `test:durable-runtime`.**
  `packages/vizlang/src/runtime/durable/` implements docs/design/durable-proof.md section 3 over the store of M3, with
  the fencing of docs/design/durable-op6.md but its receivers' rule R3: `DurableRuntime` keeps each instance in the
  store (the payload: the 0.1 instance, the response index and the count of entries it has dropped, the breaches not
  yet reported), runs each step as STEP does (read, check, the 0.1 step, one commit, the check after it, the
  acknowledgement, the check after that, then the timers, the reports and the publishers), publishes each queue sequentially by units (Q1, Q9; a unit the transport
  answers `unknown` stays in flight, never settled `lost`, roadmap-1.0.md Q3 and D-FT-1; nor does a later attempt
  answered `lost` settle it, or a unit a lower run may have handed: such a unit is reported `unknown` and handed again
  at the next wake), restarts by fencing first and checking
  every instance before acting on any, answers a retry from the response index with no commit, takes a unit receipt in
  one commit or not at all (a unit with a member deferred, or refused for a violation, is refused whole, a unit of one
  message included; one that is rejected is committed with the others: see "Fixed"), answers `receive` and
  `receiveUnit` each in its own shape, also across retries, commits what a refused step's monitors recorded
  (observation commits), stops a fenced run as
  a crash, tests its stop flag at every effect, writes its stop record, leaves R6's tombstones and lifts them only on
  stop records listed before the read, and runs model time on a monotonic clock that does not go back across restarts
  (Q7). The payload's instance, a commit record's response and trace, and an outbox entry's message are kept as JSON
  text: the store's canonical form sorts object keys, while a record value keeps its fields in declaration order (G1
  found it). It is opt-in. Two changes to the 0.1 runtime come with it: `exportInstance` and `importInstance`, which
  it serves only; and F1's fix (durable-proof.md 10.2), for the 0.1 runtime and the durable one alike: a `dedup`
  replay now sends its copies with the message ids the recorded replies were sent with, not with new ones, so that a
  receiver can tell them for copies, as the model does. A copy then shares its id with the reply it repeats, so it
  is settled by an identity of its own, `Outbound.ref` (its reply's id with a suffix `~r<run>.<n>`, the run and counter of the runtime that made it, so
  that copies made by two runtimes over one instance, across a restore, differ; an original has none
  and is settled by its id): a late settlement of the original changes nothing of the copy. A transport settles a
  message by `ref ?? id` (the HTTP adapter does; its `settled(id)` waits for every send of the id, and `idle` for all
  of them), and the snapshot's `in_flight` lists the ids on the wire. A record's reply ids are kept by the record's
  identity, its port, conversation key and id, so the same id in two conversations replays each one's own. The M2 row of durable-proof.md section 9 had listed F1 as
  fixed; it is fixed in this change. Where the design is silent, M4a chooses, each choice stated at the code that
  makes it: a copy with the id of a committed input, delivered as a retry, is answered from the response index, from
  the last commit that holds the id; a refused unit commits nothing of what it did (what its attempt observed is kept: see "Fixed"); the dates of a
  date clock come from model time, as in 0.1 (D-FT-3's wall clock for dates only is not applied); a held unit that a
  lazy receipt settles keeps its hold (M4b-1 keeps this choice); G1 counts as not comparable step by step, rather than failing, a
  run where a unit is settled part taken and part lost, settled out of order, lost while held, or lost before the
  first commit after a takeover (the runtime hands it again, beyond the trace), or where a copy whose own step a crash
  cut is answered from the response index (the model's run without the copy); the rest of such a run is not compared
  with `viz run`, nor are its inputs retried at the end, but its own checks are made on what it ran (order, G2's
  converse, F1); `tick` commits only when a ledger changed, a restart's snapshot ticking the payload
  again; within a unit, a member that is a replay or a discard counts as taken, as the model's step takes it; a
  `receive` retry of one message of a committed unit gets that message's delivery (and a `receive` retry of a message
  refused as a unit runs, nothing of it being committed); an acknowledgement that throws after a commit does not cut the work after it (the check, the timers, the reports, the
  publishers), and its error is thrown at the end; a wake before the restart is refused; a hand-off answered `lost`
  after an attempt answered `unknown`, or before the first commit after a takeover, is reported `unknown` and handed
  again at the next wake, not at once (a transport that answers `lost` at once would loop), and reported after the
  instance's window is released (the host may wake the publisher from the report); this run's `unknown` answers are
  kept in memory only, for the entries still unsettled after a checked commit: after a crash the next run never
  settles the unit `lost` either (the takeover, then R4's hold: tested with run 1's transport answering `unknown`, a
  crash at every crash point of run 1's script, and run 2's answering `lost` at the takeover and after its first
  commit); and the settlements that waited for an instance's
  window run one at a time, so that one whose report throws leaves the later ones queued for the next wake. A retry of
  a unit whose ids left the response horizon is reported (Q10) and not run, as a retry of one message is; this holds
  across a restart with a larger horizon, since the state record's payload now counts, per port, the entries the
  response index has dropped (`evicted`; a change of the stored payload format, and a payload without it is read as
  before, judged by its index being full). The store
  gains R6 at its interface: the stop records (`stop`, `stops`), the tombstones in the manifest (computed by `prepare`
  from the stop records listed before the read) and named by CHECK. `packages/vizlang/test/durable-runtime.ts`
  (`npm run test:durable-runtime --workspace vizlang`, about two and a half hours on one process, much less with
  `--jobs`; `npm test` runs it reduced) holds G1 (every conformance trace of
  every example and conformance case on the durable runtime, compared with `viz run` after every step, with a crash at
  every crash point it reaches and with a second crash at each of the next three points (on up to 250 traces per
  example or case, sampled evenly), the client resending by id
  until answered, and every committed input retried at the end for the step's response), G2's converse on those runs
  (no breach), the order of checks and effects, PUBLISH (also with a wake nested at π1 or π3), the unit receipt and
  the answers' shapes, RESTART, R2, R5, R6, Q7, an acknowledgement that throws, and F1 on small components (on the 0.1
  runtime too: a copy settled by its own identity, the records of two conversations), and the mutations of G6 that
  M4a's code carries, each failing a gate. M4b-1 and M4b-2 (the entries above) follow. No verdict changes.
- **The store of the durable runtime (item 1 of 0.2, milestone M3), and its gates `test:durable-store`.**
  `packages/vizlang/src/runtime/store/` implements docs/design/durable-proof.md section 2 with the fencing of
  docs/design/durable-op6.md: the records and keys of an instance, the manifest, the store interface (`fence`,
  `read`, `commit` with the generation, `list`, `outbox`), the in-memory reference model, the transaction of a commit
  with the deletion rule (D1, and the holds of D2), CHECK (K0 to K6, a fenced check apart from a breach, and what a
  breach names), and the fault-injecting store of section 8.2. `packages/vizlang/test/durable-store.ts`
  (`npm run test:durable-store --workspace vizlang`, about two and a half minutes; `npm test` runs it reduced) holds
  G2 on a small runtime written in the test (each fault of 8.2 on each commit of a workload, one at a time, with and
  without a crash, and the converse on the honest store; several faults through the run of durable-p5.md section 3.1
  and the models), the run of durable-op6.md section 1, a paused executor resumed at every point after a takeover, a
  check of the code against the bounded models of `test:durable-p5` and `test:durable-op6` (which now export their
  definitions), and the mutations of G6 that M3's code carries, each failing a gate. A breach names every outbox
  entry not settled in `live` `may have been handed`, unless the executor's memory says it handed it: the manifest a
  breach reads may be stale, so durable-proof.md 5.5 no longer names an entry behind an unsettled unit `never handed`.
  The runtime does not use the store yet (M4), and no verdict changes.
- **The refusal policy: what a component does with a message it does not take (its decisions taken).**
  docs/design/refusal-policy.md inventories every way a received message is refused or not taken today, in the model
  and in the runtime (the protocol gate, an instant, date or timeline value outside its window, an opening beyond
  `max`, stale replies, copies, bad messages, refused steps): each consumes the message and reads the next, and only
  the opening beyond `max` is visible to properties. It reports eight findings, RP-F1 to RP-F8, among them that the 409
  body does not say why a message was rejected, that `late` is reported for an instant on either side of its window,
  and that the `Idempotency-Key` keeps the 409 of a value that was only early, so the same request is still refused
  once the value is inside its window. It proposes three policies, `reject`, `wait` (the message stays at the head of
  its queue, for values above their windows that time can bring inside them at once, or an opening beyond `max`) and
  `park` (set aside, with the event `p~Parked`), declared in a `refusals { … }` block of the service and flagged by a
  warning when undeclared, with the new codes, reports and HTTP answers (and L0-F3's 503 deferral of an opening while
  the port has `max + 1` entries, under every policy), the argument that keeps them proved (a deferral is a delay the
  model already has), milestones, risks, and the owner's decisions Q1 to Q13, each accepted as recommended, with
  their refinements after review. No code changes.
- **OP-6 closed by fencing by generation (item 1 of 0.2; its decisions taken), and its bounded check
  `test:durable-op6`.** docs/design/durable-op6.md implements the owner's decision Q2 of roadmap-1.0.md (2026-12-16):
  instead of a lock that proves an owner dead, which no lock can, every run takes a unique generation (`LOCK-g`) and
  fences the store with it before it reads; a commit compares the generation with the version in one atomic step; a
  check of an older run is fenced (K6) and the run stops, with no breach; every hand-off and answer carries the store
  and the generation, and the receivers VIZ controls refuse a lower generation; and a newer run holds every record an
  older run may still act on until that record's receiver has shown it refuses the older generation. It proves P4 with
  fencing (Theorem P4F) for any number of executors, pauses, crashes and faulty commits, except two named windows: an
  HTTP response to a client outside VIZ sent by a run after a later run fenced the store (W-ext), and a hand-off to a
  peer outside VIZ that does not honor the generation (W-peer); and that a pause with a takeover is a delay, never a
  breach, on an honest store. It also designs how VIZ's engine realizes the fence on one node (one writer per log
  segment, the fence as the exclusive creation of the next segment, a seal of the previous one, no truncation, base
  pointers by exclusive link), which drops the per-commit `stat` of `LOCK-(g+1)`. docs/design/durable-proof.md is
  updated: OP-6 closed with the windows named, the store interface (`fence`, the generation in `commit` and in a read;
  SA2 to SA4 extended, its generation part SA2g named in the ledger), the check (K6), the deletion rule (holds, D2), the
  restart, section 7 (the generation is the fencing token), the gates and the decisions; item 1 now waits only on what
  OP-0 leaves open. The owner accepted the four points of detail O1 to O4 as recommended (2026-12-16, durable-op6.md
  section 10). A new test,
  `packages/vizlang/test/durable-op6.ts` (`npm run test:durable-op6 --workspace vizlang`, not part of `npm test`, about
  five minutes; `--full` about eleven), explores two executors at once with every pause: with the five rules,
  no miss, no rollback, no orphan and no breach without a fault; each rule removed brings back a miss or a breach; a
  client outside VIZ gives misses inside W-ext only (without the tombstones of R6, above); a faulty store that applies
  a commit of a fenced generation gives a miss. Nothing of the runtime is built and no verdict changes.
- **The scope of VIZ 1.0 as proof obligations (its decisions taken).** docs/design/roadmap-1.0.md turns the owner's
  goal for 1.0, that VIZ covers every core concept of data systems that must stay correct under faults, grow with
  their load and be changed safely, each proved or declared out of scope with a reason, into a scope. It states what
  "1.0 proves" means and the system model every verdict must carry (processes, storage, network, time, peers,
  externals, scope of the claim, liveness premises, identity). It catalogues 153 obligations, 81 of them P0, in a
  cross-cutting group and 14 areas (storage and recovery; encoding and evolution; integrity and state invariants;
  transactions; faults, time and clocks; fencing and locks; replication; partitioning; consistency and consensus;
  messaging and logs; derived data and replay; end-to-end correctness and audit; operability and overload; privacy
  and retention), each with a statement, a method, a target version, a priority, its dependencies and its status
  today. It lists what is out of scope for 1.0 and why, and reports findings against the current designs, most
  urgent first: L0's E2 ("a message the transport reports lost was not taken") is asserted by the HTTP adapter after
  timeouts where the peer may have taken it; OP-6's closure asks for a lock that proves death, while the lock
  generation is already a fencing token; the store records no program identity; durations run on the wall clock;
  the `Idempotency-Key` replay does not compare the request; refused steps are answered 500 and retried; externals
  block the process; request bodies have no size limit; N8 has one clock for the whole system; the colocated
  transaction does not fit the per-instance store interface; and the response horizon counts commits, not time. It
  places the work in 0.2's remaining items, 0.3, 0.4, 0.5 and 1.0 as milestones with gates, and lists twelve
  decisions for the owner. No code and no verdict changes.
- **The research document for 0.4's composition (N8), its decisions taken.** docs/design/n8-composition.md states what
  an end-to-end property is, on the product of components joined by links with their declared faults, and why the
  per-instance cutoff does not cover it. It proposes a minimal `system` declaration (instances, links, link faults,
  properties that name events of several components) and states five results with their status: the projection of a
  system's runs onto each component's own check (Theorem 1; closes under side conditions, with one lemma on copies
  left to write and one discrepancy found in rule 2 for copies of replies); the per-message-key cutoff for
  key-preserving pipelines of `per` components, one key for a per-key property and r keys for r distinct keys (Theorem
  2; closes); key views for services that couple keys, such as a queue with a capacity (Theorem 3; a sketch that
  closes for safety and for `respond` with the global quiet test); a circular assume-guarantee rule for safety, with
  assumptions on linked ports only (Theorem 4; closes); and liveness when every linked provider answers in the handler
  that takes the request (Theorem 5; a sketch, a provider that waits for another input left open). The worked target
  is the queue-worker example with a producer, the queue as a component and a deduplicating ledger: "every confirmed
  job is processed with effect exactly once" is false as stated when the job's external can fail forever, so the owner
  accepted in its place "applied or parked exactly once, never both, never dead-lettered", on runs that reach a quiet
  state after the confirmation (S1 to S3 and L, now the roadmap's N8 gate); the document sketches its proof by
  Theorems 2 and 3 and lists what the language lacks to state it. Gates, milestones and risks follow, and the
  owner's twelve decisions, each accepted as recommended. Nothing is implemented and no verdict changes.
- **The CI runs the tests in parallel jobs (development only).** The same tests as before, each once: `test:durable-runtime
  --quick`, four fifths of the time, in four parts of its mutations (its new option `--shard K/N`), and all the others in two
  jobs. `scripts/ci-parts.ts`, run in the CI, fails if the parts are not exactly the tests of the scripts, or if the last job
  could pass when another did not; gate `ci-parts`. They are `npm test`, unchanged, and `npm run test:examples`,
  `test:replay` and `test:conformance`.
- **The differential check of 0.3's solver (milestone M0.7; docs/design/0.3-m0-solver.md, 6.2 and 6.4; development
  only).** `scripts/sat/` gives the solver generated problems, 57 published formulas and BMC of published models. It
  checks each "sat" by its model and each "unsat" by its core and a proof of a new solver, and compares every answer with
  that of CaDiCaL, or of MiniSat, and with the known one. Six of the 1,601 "unsat" of BMC were not proved again in ten
  times the budget, and 36 of the 57 formulas and 48 of the 1,661 BMC queries got no answer in theirs. A finding is
  written whole as it is seen, and then reduced until nothing more can go. The published files are pinned by SHA-256
  and not in the repository, and each formula is compared with its pin when it is read. No disagreement was found. The
  AIGER reader and the evaluator agree with AIGER's own tools on the 324 models of HWMCC 2020. The harness's review
  found that it could lose a disagreement (one between other solvers or with a known answer where ours was unknown,
  one that did not repeat, and one during whose reduction a program failed) and pass a run of nothing; corrected, and
  every run repeated. The review of that correction found that an answer which came as the time ended was lost, and
  options that were ignored in silence; corrected, and the only runs with answers not given in time repeated. A third
  one changed no answer: a formula larger than `maxProof` is now "unknown" also when its answer needs no proof; the speed
  report stops ours at its time and gives the times of BMC over the queries that both solvers answered; a model may have
  more latches than a call takes arguments; and a reduction whose tests are spent ends there. Gate `sat-harness`: solvers and stand-ins for other programs with a defect each, all found. The
  speed report is written and still to be taken on a machine with no other load; the CI job is written and not
  enabled. A verified checker, cake_lpr, gives a second opinion on ours, by hand: it accepts all 811 proofs of the smoke
  set and the 28 of 1,467 edited ones that ours accepts. No verdict changes.
- **Incremental solving in 0.3's solver (milestone M0.5; docs/design/0.3-m0-solver.md, 3.9 and 5.3).** Assumptions, the
  core of an "unsat" under them, clauses and variables added between calls, groups of clauses with an activation literal,
  and `freeze`. A core is not trusted: the proof document states what is claimed (K1'), which is what the checker accepts
  of the clauses given and the core as units, solved again with a proof. The gate, in `sat-cdcl`: 600 random sequences
  and three larger ones, each answer compared with a fresh solver and, on the small ones, with enumeration, and each core
  certified. Its review found no wrong answer, and these, corrected: a proof taken in parts could pass `maxProof`, for the
  parts already taken did not count; the search for a new watch took quadratic time in a long clause (80,000 literals:
  10 s, now 0.03 s); and the proof document said that a core that names an activation literal shows that its group was
  used, which is wrong when the assumptions hold its complement too (the claims of K1' are untouched). The gates now
  also have limits and budgets under assumptions, and each incremental sequence twice. Nothing of it is exported or used
  by a command, and no verdict changes.
- **The CDCL solver of 0.3, and the proofs it writes (milestones M0.3 and M0.4; docs/design/0.3-m0-solver.md, 3).**
  `src/sat/solver.ts`, not trusted: two watched literals, first unique implication points with recursive minimization,
  EVSIDS, phase saving, Luby restarts, three tiers of learned clauses, simplification at level 0, and budgets that count
  work and never time. `solveWithProof` gives, for each "unsat", an LRAT proof that the checker of M0.2 accepts. Its
  review found that M0.3 alone could say "unsat" of a satisfiable formula, with the default options too, or never end: a
  call after one that a budget had cut took the learned clauses for given ones and moved literals that were watched.
  That was corrected with M0.4, before anything used the solver, and the formula of 12 variables that showed it is a
  test. Gate `sat-cdcl`: answers against enumeration, every proof checked, an observer that compares each step and each
  statistic with its definition, and mutations, at least one in each method, each found. The gates of the AIG and of
  the certificate checker run with this solver now, and in part still with the stub that they were built with. Nothing
  of it is exported or used by a command, and no verdict changes.
- **The certificate checker of 0.3's solver (milestone M0.8; docs/design/0.3-m0-proof.md, K2).**
  `src/trusted/certificate.ts`, as the proof document has it: given a sequential model, a candidate invariant and an
  untrusted solver, it builds the three queries of an inductive invariant itself and accepts only if the LRAT checker
  accepts a refutation of each. Gate `sat-certificate`: against an explicit search over the states of generated models,
  with hostile certificates and provers, and 70 mutations, each found. On 12 published models with few states (HWMCC
  2020) it accepts the reached states of the 8 safe ones and refuses the 4 unsafe ones and 38 changed sets. Nothing
  of it is exported or used by a command, and no verdict changes.
- **The AIG of 0.3's solver (milestone M0.6; docs/design/0.3-m0-proof.md, K3 and K4).** The two encoders of an
  and-inverter graph, as the proof document has them: the reference one, trusted, and the fast one, with only the clauses
  of the polarities used. And, not trusted: graphs with structural hashing and their evaluator, the cone of influence and
  the unrolling of a sequential model, and AIGER files of version 1.9 read and written, in text and binary; justice and
  fairness are refused. Gates `sat-encoders` and `sat-aig`. Nothing of it is exported or used by a command, and no
  verdict changes.
- **The LRAT checker of 0.3's solver, and its files (milestones M0.1 and M0.2; docs/design/0.3-m0-proof.md).** The proof
  document has the code of the trusted base and proves four claims against it (K1 to K4). Built from it:
  `src/trusted/lrat-check.ts`, the checker, with no imports, which accepts only refutations of unsatisfiable formulas
  (K1; a test holds the code to the proved text); and, not trusted, `src/sat/`: DIMACS files read and written, LRAT files
  in text and binary, and their translation to the checker's stream. Gates `sat-checker` (against the definitions and
  enumeration, and 46 mutations of the checker, each found) and `sat-formats`. The text readers now hold every integer up
  to 2^53 - 1 as itself: near that bound two numbers were read as one, and the largest was refused. Nothing of it is
  exported or used by a command, and no verdict changes.
- **The design of 0.3's milestone M0, solver foundations (its decisions taken).** docs/design/0.3-m0-solver.md
  designs what the roadmap's M0 contains, with no VIZ semantics: a CDCL solver in TypeScript with assumptions,
  failed-assumption cores and clauses added between calls, which writes LRAT proofs directly; the AIG with structural
  hashing, AIGER read and write, and two Tseitin encoders; and the trusted base, an LRAT checker of about 250 lines
  with no imports, a reference encoder, and a certificate checker that builds its own query CNFs from the model and
  the candidate invariant, with no untrusted AIG operation. It states the checker's algorithm and format, and sketches
  the proof of K1 (the checker accepts only refutations of unsatisfiable formulas, through RUP and RAT lemmas), leaving
  the correspondence with the code (Lemma 3) to the proof document of M0.1; it proves K3 (the reference encoding is
  satisfiable exactly when the AIG's constraint is) and K4 (the same for the polarity-aware encoder). The gates:
  random formulas against enumeration, formulas mutated to satisfiable and mutated proofs rejected, and, in
  development only, SAT competition and HWMCC subsets fetched by pinned SHA-256 and cross-checked against a C solver
  in a separate CI workflow, with a speed baseline that is reported, not promised. It splits M0 into M0.1 to M0.9,
  each gated only on what its dependencies provide, and records the owner's twelve decisions, each accepted as
  recommended. No code and no verdict changes.
- **The proof document for the durable runtime (item 1 of 0.2: PO1 and PO2; accepted as reviewed by the owner, milestone M1).**
  docs/design/durable-proof.md states the store interface, the runtime's algorithm with its crash points, the
  reduction theorem and the manifest chain's detection theorem, VIZ's own log-structured storage engine, how fault
  injection and trace checking attach to it, the open problems it found, and the decisions left to the owner.
- **L0: the proof that the thin runtime refines the model (item 1 of 0.2, OP-0, milestone M2),
  its bounded check `test:durable-l0`, and seven findings.** docs/design/durable-l0.md proves that every execution of
  the 0.1 runtime on one entity is a run of the checked model, in an environment that satisfies E1 to E5; its first
  statement had the conditions C1 to C5, which the fixes of its findings remove but for one residue, C4f (see Changed
  and Fixed below). Two points found in review, each with a counterexample, are closed: C4r (without a bound on a
  peer's messages in flight the theorem failed for the runtime, CX1), by the closure the owner chose, c2 (the
  runtime defers a peer's message while the explanations it can follow disagree on a receipt it needs; no new
  assumption on the environment), and L0-G (the proof's choice of the model's run, CX2), by lemma F (the run chosen
  with hindsight, the runtime allowed to hold messages the model's peer took), so L0 is proved under E1 to E5 and
  C4f. A new test,
  `packages/vizlang/test/durable-l0.ts` (`npm run test:durable-l0 --workspace vizlang`, about 40 s; `npm test` runs it
  reduced), plays the reference explorer's runs of every example and conformance case on the model and on the
  runtime side by side and compares the abstraction strictly after every action, every external call matched with
  the model's by name and arguments: 48 programs, 29,372 runs, 78,968 comparisons, no difference. Its `--findings`
  mode runs the reproductions of the seven places, L0-F1 to L0-F7, where the runtime did not do what the model does
  (among them a `queue_full` refusal while a settlement is pending, the HTTP adapter's sends of one queue out of
  order, and a timeline's range checked in the runtime's origin), each now a check of its fix.
- **P5: any number of faulty commits between two checks (item 1 of 0.2, OP-5, milestone M3), the change D1 to the
  deletion rule, and its bounded check `test:durable-p5`.** docs/design/durable-p5.md shows that P5 is false for the
  design as first written (two faulty commits and two crashes of one executor leave a store the restart's check
  passes while a message sent from a lost commit is out), and proves it, for any number of faulty commits, crashes
  and executors, with D1: a commit never deletes the commit record of the state record it read. It also proves P4
  for any number of faults with one executor, and narrows OP-6 (an effect a breach can miss is never an orphan). The
  owner approved D1, and docs/design/durable-proof.md now rests on it (OP-5 closed; item 1 stays blocked by OP-6 and
  by OP-0's open points). A new test, `packages/vizlang/test/durable-p5.ts` (`npm run test:durable-p5
  --workspace vizlang`, not part of `npm test`, about four minutes; `--full` about 25), explores every interleaving of
  a small-scope model of the store, the commits, the check and the crashes with a faulty store: it finds the
  counterexample without D1 (21 actions) and none with it, up to every commit faulty.
- **The proof that `viz gen` always writes a module its validator accepts (PO17, milestone M6, V16; a draft for
  review).** docs/design/po17-o7.md proves, case by case over the generator, that every well-typed program's module is
  an image under the rules R1 to R68 with their side conditions met. The generator's bounds agree with the
  validator's wherever it writes plain arithmetic, and the exact forms it writes elsewhere are always accepted. The
  proof found three programs that `viz gen` handles wrongly, left open for a decision: a `-0` written in an integer
  range, a count or a zone (`int[-0..3]`, `zone -00:00`) makes `viz gen` refuse the program; a negated timeline offset
  (`now(H) + -3`) is refused too; and a broker on a port named `loc` or `__proto__` loses its `redeliver` and
  `dead_letter` in the module's service data without a refusal. A new test, `packages/vizlang/test/po17-o7.ts`, part
  of `npm test` (about 2 s), runs the proof's bounded checks: every string, number and name the generator prints read
  back by the validator's parser, about 8,000 integer expressions at the edges of 2^53, every form of the instant,
  timeline and date cases, names that collide with the generated code's, and the three findings (fixed since: see
  Changed and Fixed below).
- **The gates of PO17 in `npm run check` (milestone M5, docs/design/po17-proof.md section 5).** A new test,
  `packages/vizlang/test/po17-gates.ts`, part of `npm test`: G1 validates 1,858 programs with no finding (the
  corpus, the gate's own programs and seeds 1 to 300 of each of the six differential generators; none skipped); G2
  rejects each of 88 mutations of the generator (the prototype's 22, the fixes of M2 reverted, and at least one per
  rule R1 to R68, the bounds R30 to R33 included), printing the rules each targets and the program that rejects it;
  G3 runs the lemma checks on copies of the sources with each of #43's three fixes reverted, each of which must fail
  its check, and checks that the helpers a module may import are the interpreter's own functions; G4 fails unless
  every rule and every branch of a side condition or a bound that the validator counts is used by a program (131 in
  all). Two programs were added for coverage (`own/bound-edges`, `own/none-and-now`), and the lemma check
  `call.helper`. The validator now counts the branches it takes (no verdict changes). The gate takes about 9 s.
- **`viz gen` validates the module it writes (PO17, milestone M4, decisions Q5 and Q8).** Before it writes or prints
  a module, `viz gen` parses the text back with its own parser of the generated subset of TypeScript (no TypeScript
  at run time; the package still has no runtime dependency) and checks it against the component, rule by rule (R1 to
  R68 of docs/design/po17-proof.md, with their side conditions, among them the interval bounds of the plain integer
  forms and SC-F1): each handler must be the image of the source handler, and the module's data the source's. A
  module that fails is refused and nothing is written: `"result": "refused"`, the new code `gen.validation_failed`,
  `findings` (each with `rule`, `handler`, `line`, `message`), exit code 4 (a bug of viz gen, never of the
  component). Every module of the examples, the conformance and exactness cases and the random programs of the
  differential generators validates with no finding, in about 1 ms a program; each of 50 mutations of the generator
  (the prototype's 22, the fixes of M2 and F1 reverted, one per rule) is rejected; and the parser gives TypeScript's
  tree on every one of those modules (`test/po17-validate.ts`). The library function is `validateModule`
  (`src/gen/validate/index.ts`); `generate` (`src/check/oracle.ts`) runs it.
- `scripts/bench.ts`: the benchmark corpus of the checker. It has 41 variants in 11 families (one per engine and
  feature), each at 3 or 4 sizes, and the verdict and state count of each is fixed, so a change of the search shows
  as `DRIFT`. It measures the built checker of one checkout, or of two (`--compare`, alternated run by run), and
  reports the time ratio per variant, per engine and overall. A new workflow, `Bench`, runs its quick set on every
  pull request that touches the checker, against the pull request's base. For now it only reports: a table in the
  run's summary and the JSON as an artifact, without failing on a slowdown. An A/A run (the release against itself)
  gives a geometric mean of 1.004 and flags nothing.
- **Structured output: a code for every error, limit, warning and stop (item 10, docs/design/item10-output.md).**
  The keys are added after the existing ones; no key, text, verdict or exit code changes.
  - Every syntax and type error has `code` (a stable dotted name such as `type.unknown_contract`), `rule` (the
    section of docs/spec.md its rule is in) and, when its message has parts a program may need, `values`. An
    error may have `fix`, with an exact `edit` only where the fix is certain (`&&`, `||` and `!` for now).
  - A `runtime_error` has `code` and `values`, in viz check, viz run and the runtime (`Violation.code`); an
    `inconclusive` result has `code` (`limit.*`); the warnings of a durable service have `warning_codes`; every
    `stopped` result and trace error of viz run has `code`.
  - The registry: docs/codes.md (281 codes) and `vizlang/codes.json`, shipped with the package. Codes are only
    added; a test checks that none is removed and that every rule names a heading of the spec, and another
    raises every code with a program (guards no program reaches have no code).
  - The command line prints `version` as the last key of every object, a usage error as `"result": "usage_error"`
    and an unreadable or unwritable file as `"result": "file_error"` on stdout (the text stays on stderr, exit
    code 2), and has `--text`, the same result as text for people (with `ms` and `external_call_bound`, and every
    control character of a name or message escaped), wherever it is among the options. `viz gen --json` prints the
    module in an object. A none instant is `runtime.instant_none` and a none timeline value `runtime.timeline_none`
    in the generated code too. A module generated before is refused by this runtime (see "Changed": the module's
    version): regenerate it.
  - A `--trace` file that is not JSON: the result on stdout says so (`trace.invalid`) without the parser's
    message, which may quote the file; the message stays on stderr.
- **The parallel search (PO16, docs/design/item11-parallel.md): `viz check --workers N` and the option `workers` of
  `check`.** Off by default. The search without time expands states on N worker threads and merges them in the
  serial order, so the result, the counts, the counterexample and the whole store are the serial ones, byte for byte
  (tested on every program of the corpus with 1 to 8 workers, and with workers lost or hung, which make the search go
  on serially). `check` stays synchronous and blocks its caller, as the serial search does; an asynchronous entry point
  may be added later without changing it. With time, with the forms of 0.x and with `--engine bdd` the search stays
  serial. Measured on one desktop machine (AMD Ryzen 7 3800X, 8 cores and 16 threads, Windows 10, Node 20.14, other
  programs running), the search alone: 905,237 states, 38.2 s serially, 21.4 s with 2 workers, 12.1 s with 4, 8.4 to
  10.3 s with 8 when the machine was not loaded; 113,959 states, 4.0 s serially, 1.6 to 1.8 s with 4 or 8 workers.
  The whole `viz check` command on the 905,237 states: 37.6 s serially, 11.9 s with `--workers 4`. The pool's start
  costs about 0.5 s, and each worker about 40 to 70 MiB of memory. One pool of workers is kept idle after a check, for
  the next check with the same number of workers; `disposeWorkers()`, beside `check`, ends it. Where worker threads
  are denied (Node's permission model), or the workers are lost or hung, the check goes on serially with the same
  result; a worker refuses texts that build another program than the one checked. A worker's answer for a chunk is
  bounded (16 MiB, and the successors the remaining state budget can take plus 4,096): a wide action no longer makes
  a worker keep every successor of its chunk; past the bound, the main thread expands the rest of that chunk itself,
  with the same result, and the parallel search goes on. A pool ended (another number of workers, a lost worker,
  `disposeWorkers()`) is waited for until its threads have exited before another starts, and `disposeWorkers()` returns
  then (synchronously, at most ten seconds). A worker is given the program only with its first chunk of a check, so
  no program waits in the queue of a worker that a later chunk would wait behind.
  The workers get about half the stack depth the main thread has left (not Node's default 4 MiB), so that a state too
  deep for the main thread overflows a worker first and is redone there, as the serial search would fail.
- `npm run check:parallel` (`scripts/test-parallel.ts`): the build, typecheck and every test of `npm run check` on every
  core. A differential test runs as parts of its seeds, every k-th seed each, and a merge that makes the test's checks
  over the summed counts (`test/differential/shard.ts`, `--shard i/k` and `--merge`): the same checks on the same totals
  as one run. On 16 cores: 265 s instead of about 43 minutes. `npm run check` is unchanged.
- `test:durable-runtime --jobs N` (`packages/vizlang/test/durable-runtime.ts`; default: the cores but one, at most 10): the suite
  on N worker processes (Node's `child_process.fork`, no new dependency). The units are the gates on the code but
  `g1` and `g1-engine` (one unit, in their order), each mutation (its gates in their order, up to the first it fails),
  and `g1` and `g1-engine` in parts of each pair's traces. The output is the one of `--jobs 1` (the run on one
  process, as before) but for the times: the same lines in the same order, the same tallies, reasons of runs not
  comparable, failures and verdict. A part with a failure is run again with its entities numbered as on one process.
  `npm run check:parallel` runs it with `--jobs 1`, its pool already using every core.
  `--quick` (in `npm test`) on 4 workers: 274 s instead of 942 s on one process, with another full run on the same
  machine. The full run, 8,849 s (about two and a half hours) on one process, took 1,371 s (about 23 minutes) with
  15 workers, the default on 16 logical cores (8 physical, AMD Ryzen 7 3800X), and 2,019 s with 10 workers. Its
  longest unit is well under five minutes, so the machine's throughput bounds it: each process runs about twice
  as slowly when every core is busy.
- **Checks that could pass without comparing what they name.** No verdict changes. A differential test, whole or merged
  from its parts, fails unless it ran every seed of `--count`, and a case of `test/exactness` that is skipped is a failure
  (`test/shard.ts`, new). The comparison of engine E4 with the default engine checks the kind, property, code and detail E4
  reports, does not count two inconclusive results or two errors as agreement, and needs the whole record of gate G4.
  `test/encode.ts` tests the columns and tables of the state store around 2^16 entries and records of 255 bytes, and
  `test/always.ts` compares its count of states. `test/po17-lemmas.ts` has programs with two timelines, tells NaN from `none`
  and fails on a check without a case. New conformance case `two-timelines`.

### Changed

- **A program with `redeliver` is proved only where its contract lets the client's side close.** `viz check` proves a program with `redeliver` only where the contract
  of that port keeps three conditions: the client sends only in the initial state, the component never sends there, and each `Ack` leads to the initial state or to an
  end, a state that nothing leaves, neither a transition nor a timeout. `Deliver` of `std/broker.viz` keeps them. With another contract a search that comes to its end and finds no failure
  is now `inconclusive` (exit 3), with the new code `limit.broker_client_side` and a reason that names the port and the transition; it was `proved`, and that could be
  wrong: the model does not follow all that a client may still send once the broker is done with its message. Violations are reported as before, and the runtime does
  not change. To have a proof, send the `Ack` last, when the work is done, and give what the client sends later a conversation of its own.
- **Broker ports: a program proved before may now be refused (F9'; docs/design/f9-redelivery-proof.md).** The broker of a port
  with `redeliver` has a ledger that it alone writes, from what it sends and the answers that it takes, as an at-least-once broker
  does:
  - *It sends a message again until it takes the `Ack`*, and not only until the component sends it: after a lost `Ack`, after a
    contract's `Nack -> Done`, and when no answer comes in its time. For one `dup` it does so past a job or an answer on its way
    too.
  - *`dead_letter N` counts the broker's sends of a message*, and not the `Nack`s of its handlers. A send that is lost, not
    answered, rejected or answered from a `dedup` record counts; a copy that the network makes does not.
  - *A refused message leaves the component free.* The place of `max` is free when the component sends the `Nack`, so it may have
    other jobs before the same one comes again, and any number of refused jobs may wait. The broker sends only where there is a
    place, so nothing is refused on such a port.
  - *The dead letter is told by the broker's adapter*, and may come later than the last `Nack`, with other jobs in between.
  - *A message has one answer for each delivery, and none when the broker is done with it.* A late `Ack` or `Nack` has no effect
    on the next message of its key. While the broker has a message it sends no other with that key.

  Two new errors: `type.dead_letter_needs_redeliver`, for `dead_letter` without `redeliver` on the port (add it: a broker that
  gives a message up has sent it again before); and `type.broker_second_message`, for a contract that takes a message while an
  earlier one of the conversation has no `Ack` or `Nack` (remove the transition: a copy needs none; for jobs worked on together,
  give each a key of its own).

  A result `proved` on such a port has the new key `assumes`, with the duties of the adapter: it asks the broker only when the
  port has a place (`broker_places`); every delivery of a message meets the state that the ones before it left
  (`one_state_per_key`); it has one request of a key at a time (`one_request_per_key`); it applies an answer to the delivery that
  it names, and to no other (`answer_to_its_delivery`); no two messages have one id (`one_id_per_message`); it hands over
  the broker's identity of each enqueue, where there is one (`enqueue_identity`); with
  `dead_letter`, it reports each message that the broker gave up (`dead_letter_reported`);
  and the `Ack` of the step that takes a delivery reaches the broker before that delivery's time ends, where the answer to one delivery does not end the time of another (`answer_in_time`).

  An `Ack` that a later step sends than the one that took the delivery may come too late, with no `loss`: the broker sends the message again, or gives it up after the last delivery, so a dead letter can follow the `Ack` in a counterexample.
  The broker may still take that `Ack` afterwards, while the component has the message again. The next message of the key can then come and be rejected. This is so with `redeliver` alone too. In a trace these steps are `lose` of the `Ack`, and `env_receive` with `"late_ack": "taken"`.

  Every result that changes is of one of these kinds:

  | Your program | Before | After | Why, and what to do |
  |---|---|---|---|
  | `never p~DeadLetter`, and a counter in the component that is one for all the jobs | proved | violation | another job uses up the tries. Count by key, or in a component `per` key, as `examples/queue-worker` does now |
  | `never p~DeadLetter`, and: `loss` for every `Ack`; a `Nack` answered again from the `dedup` record; or a contract with `Nack -> Done` | proved | violation | those sends count |
  | `never p~DeadLetter`, and a worker that answers in a later step, or not at all | proved | violation | the broker does not wait for ever. Answer `Ack` in the step that takes the message (a `Nack` counts as a try), or leave the property out |
  | A worker that sends `Ack` in a later step, and a property of the order of a job, its answers and the next job of its key, such as `for each k: after p[k]!Nack never p[k]?Note` | proved | may be a violation | the broker sent the job again before it took the `Ack`, and takes the `Ack` while the worker has the job again. Send the `Ack` in the step that takes the message |
  | `p?Job(b) precedes each p~DeadLetter(b)`, with no key | proved | may be a violation | another job with the same `b` comes in between. Say it by the key: `for each k: p[k]?Job(b) precedes each p[k]~DeadLetter(b)` |
  | `Ack` and then `Nack` for one delivery, or two `Nack`s; a property about `p~DeadLetter` | violation | proved, or a violation some steps later | they are one answer, the first that the broker takes |
  | `never p~Refused` | violation | proved, or a failure that comes later in the program, such as a `queue_full` | the broker sends only where the port has a place |
  | `for each k: p[k]?Job(b) precedes each p[k]~DeadLetter(b)`, and a worker that answers in a later step | proved | violation | the broker gives a job up, and sends the next of its key while the component still works |
  | a component that never answers, with `dead_letter 1` | deadlock, or an obligation not met | proved, or a violation some steps later | the broker still has the job to give up, and then sends the next. To have the warning back, ask for the answer: `for each k: after p[k]?Job respond p[k]!Ack or p[k]!Nack` (in a component `per` key, without the `for each`) |
  | a component of all the keys that keeps a job without an answer, with `redeliver` alone or with a delivery left; or, also with `dead_letter 1`, one that does not send a second answer that the contract has after the `Ack` | proved, or `inconclusive` | deadlock | its places of `max` stay taken, and the broker sends only where there is one, if no other port has a client that may still send. Answer each job |
  | a component `per` key that answers `Nack`, with `redeliver` alone or with a delivery left, and a client of another port that waits for an answer | proved | deadlock | the broker keeps the message, so no new one of that key comes, and it need not send the old one again. Answer the client |
  | a worker that sends `Ack` in a later step, with `redeliver` alone, on a contract in which the client has another message after the `Ack`, and a worker that waits for it and does not take the job again | proved | deadlock | the broker may never take that `Ack`: it sends the job again, the worker rejects it, and the client's next message never comes. Send the `Ack` in the step that takes the job, or let the contract and the worker take the job again there |
  | a `goal` that only a lost `Ack` reaches | `unreachable_goal` | proved | the `Ack` can be lost |
  | a `goal`, or a violation, that needs another job under the key of one that had a `Nack` | proved, or a violation | `unreachable_goal`, or proved | after a `Nack` the broker sends the same job again, with the same fields |
  | a `queue_full` that came from a redelivery past the `Ack` | violation | another result | the broker is done with the message |
  | a property that a dead letter broke, in a program that also answers outside the protocol | violation | `send_outside_protocol`, some steps later | that dead letter is gone, and the other fault shows |
  | a second answer outside the protocol, with `loss` | `send_outside_protocol` | violation of the property | both are true; the other one shows when you correct the first |
  | a message with a field of type `time`, or a contract in which the broker may send while the last answers are on their way | any result | may be `inconclusive` | the search may not end (docs/limitations.md) |
  | jobs with the keys of other jobs in their bodies, and a goal or a property that only a job which the broker does not send would reach or break | `unreachable_goal`, or proved | may be `inconclusive` | such a step is not taken for a real one, and the search that looks for a real one may not end (docs/limitations.md) |

  A program whose states ran out may now have a result, and one with many jobs that wait for an answer may run out. Of 46 broker
  programs of the examples, tests and benchmarks 30 have the same result (29 in the native mode), and of 420 random ones that
  both take 263 (264 in the native mode; section 5 of the document has the tables of both). A program without `redeliver` or `dead_letter` has the same output, byte for byte, but for one kind: a contract with
  `read`, in a program without `time`, where a read broke a property in a state that is already a deadlock, or in which a `respond` is owed. `viz check` now
  names the deadlock or the obligation, one step earlier, as `viz run` did. Correct that one, and the property is looked at again. A
  counterexample on a broker port can be longer than the shortest one. New tests: `test/f9-prime.ts`, `test/broker-ledger.ts`.

  The generated code has the broker's part too (section 9 of the document).
- **The spec's row of a partitioned log is an approximation, and says so** (docs/spec.md, "Brokers"). A consumer that starts again from its last committed
  offset gets every message after it again, of every key, acknowledged ones too. That rewind across keys is not in the model; it is planned for 0.4.
- **A step of `serveDurable` with a large message takes about two thirds of the time and of the memory.** The canonical text of a record
  that was read is the store's own, while the record is not changed, where each hash and each check made it again; and a text is written and hashed
  in pieces. For a message of 5 MB that is taken and sent on, over the engine, a step takes 1.2 s instead of 2.0 and allocates 0.8 GB instead of 1.3;
  what an instance keeps in memory is the same (`packages/vizlang/test/durable-measure.ts`), and a snapshot that a host still holds after its records were replaced holds their text too. The smallest heap in which the store's part of a step runs
  (the read, the check, the commit) is not larger than before: with a message and a state of 40 MB each, 422 MB instead of 443. A whole step also lets go what it read and wrote before it reads the instance again: with a message of 5 MB it runs in a heap of 377 MB, where it needed about 600. The bytes of the files, the hashes and what a check says do not change.
- **An `ordered` whole number of 2^53 or more in size is written as a string** (`"1000000000000000000000"`, before `1e+21`): in
  the messages a component sends, the answers of reads, the events of a delivery, and the traces of `viz check` and `viz run`. Another reader of JSON
  could round it. Both forms are read as before, by 0.1.1 too, so traces and messages of earlier versions are taken; a program that reads such a value from an output
  gets a string where it got a number.
- **The checker is faster on long searches.** The copy of a state is written with its keys in the source, and the entries of
  a map or a set with fewer than two entries are not turned into text to be ordered. A proof of 1.3 million states took
  about a fifth less time. No result changes.
- **`viz check --engine bdd` is faster and takes less memory where its integer sets are large.** The diagrams and the results of their
  operations are kept in typed arrays: seven programs of 30,000 to 1.6 million nodes took 18 to 55% of the time, and one of 1.6 million
  nodes 255 MB in place of 844. A small program takes the time it took. The sets have the same nodes and take the same steps, and
  the limits (4,000,000 nodes; 2^24 results of operations) are met at the same place. Results change in one direction only: the
  operations need less stack and memory, so a program that ended `inconclusive` because its sets were too deep (64 places of 37
  bits, for example), or that ran out of memory, can now have a verdict.
- **The runtime's interface (L0-F1, L0-F3).** `Delivery.outcome` has a new value, `deferred` (an opening at `max + 1`
  conversations, not taken: retry it later), answered over HTTP as 503 with `Retry-After: 1`. `settle(entity, port,
  id, how)` takes `how`, `"taken"` (the default) or `"lost"`: a transport that reports a lost message as lost keeps
  the runtime's view of the peer exact. docs/design/durable-l0.md restates Theorem L0 without its conditions C1 to
  C5, but a residue on ports with `loss` or `dup` budgets or a reordered queue (C4f), and `test/durable-l0.ts` is in
  `npm test` (a reduced run, `--late-settle`, and `--findings`, which now fails if a finding is present again).
- **The runtime defers a peer's message whose receipts it cannot tell (C4r, closure c2).** On a port whose queues
  are kept in order and that has no `loss` or `dup` budget, a peer's message that one explanation of what the
  runtime saw could send only after taking a message still in flight, and another without, is not taken until
  settlements tell them apart: `Delivery.outcome` `deferred` with the new `reason` `"receipt"`, no event, nothing
  recorded, its id included; over HTTP 503 with `Retry-After: 1`, `"reason": "receipt"` in the body, and not kept for
  its `Idempotency-Key`. Before, such a step could be refused as `queue_full` where no run of the model refuses it
  (CX1 of docs/design/durable-l0.md). The runtime keeps, per queue, the configurations of the explanations a run of
  the model can follow (lemma F). docs/limitations.md states how long a message can wait. `test/durable-l0.ts`
  compares the abstraction with `--late-settle` also while settlements are held back (up to the messages the
  model's peer took, `G`), has six written pairs (CX1 with `queue 1` and `queue 2`, CX2, CX1 with an opaque
  value, and a refused step made again after an external call), `--strict-g` (the proof's former choice of run, which
  fails on CX2), and three new `--findings` checks; test/brokers.ts has four new checks.
- **Breaking, the language: a negated timeline offset and three port names are refused (PO17, findings F3 and F4 of
  docs/design/po17-o7.md).** The offset of a timeline value is written as it is: `now(H) + -3` and `now(H) - -n` are
  refused with `type.timeline_offset_form` (write `now(H) - 3` and `now(H) + n`); `viz gen` refused them before, after
  the check. A port may not be named `loc`, `portByName` or `__proto__` (`type.reserved_name`): with a broker on such
  a port, the module's service data lost the port's `redeliver` and `dead_letter`, or `viz gen` refused it. No example
  or conformance case uses either form. `viz gen`'s check of the module's service data (R65) now compares every key
  of the service as the typechecker built it: it leaves out only source positions and the derived index of the
  ports, and reads a `__proto__` key as data, so a module whose service lost a broker entry is refused; the
  service data `viz gen` writes and the runtime reads keep such keys the same way.
- **Breaking, the runtime: a delivery to an instance while a step of that instance is going on is refused
  (`runtime.reentrant_delivery`).** docs/spec.md ("Routing") promises one message at a time per instance, but a
  host callback the runtime calls during a step (an external's adapter, `schedule`, `output`, …) could call
  `receive`, `fire` or `timeout` on the same entity. That nested step committed, and then the outer step committed
  the state it had computed from its own earlier snapshot, erasing the nested update: a lost update the model does
  not have. Now such a call, and `tick` or `settle` while the step's state is not final, throws a `RuntimeError` of
  the new code `runtime.reentrant_delivery` (`values`: `entity`, `entry`) before it reads or records anything: the
  instance, its seen ids and its timers are unchanged, and the outer step goes on (an adapter that lets the error
  out refuses its own step with that code). The window runs from the start of the call until the instance's state is
  final (committed, with its timers passed to `schedule`, or refused); while a committed step hands its messages to
  `output`, `receive`, `fire` and `timeout` are still refused (their messages would reach the transport out of the
  queue's order) and `settle` and `tick` are taken; `onViolation` for a refused step and `onBreach` come after it,
  and may deliver. A delivery to another entity is taken at any time, as before. A host that delivered to the same
  entity from an adapter or a callback must defer it until the call returns. `serveHttp` answers such a refused
  delivery with the 500 of a step that threw, records neither its `Message-Id` nor its `Idempotency-Key`, and the
  sender's retry is delivered. With nested deliveries to the same instance gone, the bookkeeping that #53 added for
  them (ids kept as unowned, attempts going on and the ids they hold) is removed: a refused step's id is always the
  last one recorded, and is forgotten. `test/breach.ts`: the four cases of a nested delivery to the same entity now
  check the refusal, and new cases cover each entry, the callbacks after a commit, another entity and `serveHttp`.

- **A generated module runs only in the runtime of its own version (PO17, decision Q6).** `viz gen` writes the
  version of vizlang into the module (`export const version`, also `generated.version` and the first line), and
  `new Runtime` and `serveHttp` refuse a module of another version, or one without a version (any module generated
  before), with a `RuntimeError` of code `runtime.module_version` (`values`: `module`, `runtime`). After upgrading
  vizlang, run `viz gen` again on the same sources. The handler context the generated code calls changed with the
  fixes below (`x.arg`; `x.ref` gives null for none, refused by `x.test`, `x.lineTest`, `x.start` and `x.arm`;
  the helper `dateBin`; `calendar` takes the date as evaluated), which is why an older module cannot run in it.
- A `runtime_error` now says where it happened in `viz run` and in the runtime: `where` (such as `"line 4"`), the
  line `viz check` already printed, is a new key of `viz run`'s violation (after `message`) and of the runtime's
  `Violation`. The HTTP adapter's peer still sees the kind, property and code only. No other key changes.
- The generated code runs a `for` in the collection's order, as before, and this is now the documented contract
  (PO17, decision Q2): it is one of the orders `viz check` explores; `viz run`'s `order` is the model's, not the
  generated code's (docs/spec.md, "Generating code and running it"; docs/limitations.md).

- The 0.1 search with time is about twice as fast, with less memory (docs/design/item11-timed.md): 2,010 ms instead of 4,351
  on `test/conformance/cases/frontend-keyed` (15,221 states), 1.2 to 3.5 times faster on the other programs with time measured,
  among them some with thousands of zones for one discrete part; the memory of a search of 89,265 states is 190 MB instead of 545. A program that had a
  result has the same one, with the same state count, counterexample and order of the search. A program with an
  `external pure`, with time or without, could end in the internal error "the counterexample cannot be replayed" (or "the
  replayed state … differs from the state found by the search") when the answers kept were the last place of two values, also
  when two entries of a map or a set could not be told apart, or by the clock of an instant or a timer alone; it now has its counterexample. The discrete part of a state is now a record of the compact
  store that the search without time has, with the zone beside it, instead of a text; and a step with time makes its options
  as one object, and asks for a choice without writing a stack trace. The self-check
  `VIZ_SELFCHECK_ENCODING=1` applies with time too. New test: `test/encode-timed.ts`.

- The 0.1 search without time is about 1.6 times faster per state (item 11, docs/design/item11-target.md), with the
  same results, state counts, counterexamples, order of the search and stored states. On the built checker,
  `scripts/bench-scale.ts` gives 905,237 states in 26.9 s instead of 42.8 s (33,600 states per second instead of
  21,100), peak 58 MiB instead of 70 MiB; with 8 workers (the option `workers`, unchanged and off by default), 107,800
  states per second at 905,237 states, 109,700 at 1,453,248 and 100,700 over 11,935,314, instead of 84,600, 84,100
  and 75,600. The changes: the ordered values of an expansion are listed only when a field of an ordered type asks
  for them; a message equal to an earlier one of its queue is found without writing the messages' JSON texts when
  their values are primitives, in a queue of at most 32 messages (by the texts otherwise, and above that, so that the
  work stays linear in a long queue); the encoder of a state keeps its renamings and functions from
  one state to the next instead of making them per state; the store's columns have one class per kind of typed
  array, and a field is compared with the expanded state's without reading the columns again; a step's copy reads
  and writes the known keys by name. The design note gives the argument of each (PO18) and three changes measured and
  not kept. The table of opaque names (`#k`) is bounded, so that a host's state holding a name such as
  `#1000000000` does not fill it up to that number when a counterexample is replayed. `scripts/bench-scale.ts` takes
  `--workers N`, and marks a size where the parallel search did not run or finished serially (`parallel: false` and
  the reason in the JSON, "serial fallback" in the line). `test/share.ts` checks the new comparison of messages
  against the set of texts on 22,500 random queues, both sides of the bound; `test/encode.ts` replays a
  counterexample with the name `#1000000000`.

- The checker's store of explored states takes 30% less memory: 37.5 bytes per state instead of 53.8 at 905,237
  states. On the built checker the peak of `bench-scale` there is 59 to 60 MiB instead of 71 to 80 MiB, for about 3%
  more time (37.4 s instead of 36.2 s, three alternated runs each) (docs/design/item11-sharing.md, 7.1).
  Each string's place is one 32-bit number, its length one byte, a state's count one byte and its action two
  bytes, each with an escape to a map for larger values, in columns of pages that are never copied once past the
  first. Results, state counts and the order of the search are unchanged. A search of more than about 4 GiB of
  state records now stops with an internal error.

- A step copies only what it writes into (structural sharing, item 11): the state object, the queues, the
  conversations and the other containers the semantics changes in place are new, and the messages, the records of
  `dedup` and, with the interpreter's own component, the variables are shared with the step's input (nothing writes
  into them; a timer of a map entry now clears its deadline in a copy of the variables). The copy of the whole state
  was about 16% of the search. `test/share.ts` runs the corpus with the shared parts frozen
  (`VIZ_SELFCHECK_SHARE=1`, which any test run can set) and checks that every step leaves its input unchanged; results
  are byte-identical. On the built checker, 905,237 states take 35.1 s instead of 42.0 s.

- `serveHttp` (the runtime's HTTP adapter), three changes to a refused step (500, a violation; in 0.1.4 a refused message is taken at the sender's next try too):
  - the sender of the message gets the violation's `kind`, `property` and `code` only. Its message and values, which
    can come from the component's state, go to the runtime's `onViolation` only;
  - the `Message-Id` of a message whose step is refused or throws is no longer kept: nothing was committed, so a
    retry with the same id is delivered again instead of being discarded as a copy (and a sender that keeps
    failing reaches `onLost`). A `dedup` port forgets that id the same way. A step that throws after it committed
    (a host's `schedule` or `output` callback) keeps the id. On a `provides` port, a request with an
    `Idempotency-Key` follows the same rule: the 500 of a refused step is not kept under that key, so a retry with
    the same key runs the step again;
  - a step of a timer or timeout the adapter fires that is refused goes to `onError` (a new `RefusedStep`, with the
    violation) or standard error when the runtime has no `onViolation`; before, nobody heard of it. The message of a
    `RefusedStep` has the violation's kind, property and code only, so the adapter's own line on standard error
    has no value of the state (what an `onError` throws or rejects with is written as it is);
  - an `onError` that throws while the adapter reports a timer's error, breaches or refused step is no longer called
    again from the timer's error path, where a second throw escaped the timer: the adapter writes both errors to
    standard error and goes on. The same for an `onError` that returns a promise that rejects (no unhandled
    rejection), and for a thrown value whose description itself throws.

- The explicit search passes the action to each step as it is when no `for each` or order choice is made yet,
  instead of a copy of it, and one options object to every step without time or timelines. The copy of an action
  (of many shapes) was most of the time of a step's expansion. `Semantics.step` only reads the action and the options;
  results are byte-identical. On the built checker (with each part of a state stored once), 905,237 states take 43.3 s instead of 70.5 s.
- `scripts/bench-scale.ts` and `scripts/bench-states.ts` measure the built checker (`packages/vizlang/dist`, as `viz`
  runs it) instead of the TypeScript sources through `tsx`, which ran about 1.6 times slower (tsx wraps every
  function to keep its name); they stop if the sources are newer than the build (run `npm run build` first). The
  numbers given before for item 11 were measured through `tsx`: their ratios hold, their absolute values are low by
  about that factor. On the build, `bench-scale` gives 905,237 states in 65.4 s with the byte encoding alone
  (105.6 s through `tsx`), and 69.8 s with each part of a state stored once (108 s through `tsx`).

- The 0.1 search without time keeps each part of a state once (item 11, second part, option G,
  docs/design/item11-sharing.md), with the same states, order and verdicts. Each field of a state, and each
  conversation of a keyed port, is stored once in an exact table of its own (an id is given only after every byte is
  compared, and never reused), and a state's record is its shape and the ids of its fields, with a reference in place
  of each conversation. The design note proves that two records are equal exactly when the canonical keys are. At
  905,237 states the store takes 53.8 bytes per state instead of 92.7, and on two keyed programs scaled up 124 and 127
  instead of 178 and 170; `scripts/bench-scale.ts`: peak 105 to 108 MiB instead of 141 to 144 MiB, in 108 s instead of
  103 s. `test/encode.ts` now sends the states of the corpus and 1,000 random changes per program through the store
  (ids, decode, the expanded code, `equals`), with the hash as it is and with every hash equal, and the self-check
  (`VIZ_SELFCHECK_ENCODING=1`) also compares each new state's expanded record with the code of its key. One-byte
  string tokens are now ids 0 to 127 (bytes 224 to 255 are references).
- The 0.1 search without time is about 1.55 times faster and its peak memory about 7 times smaller at 900,000
  states (item 11, second part, docs/design/item11-encoding.md), with the same states, order and verdicts. A state is
  kept as a byte code of its canonical form in an arena instead of its key text in a `Map`: a table of ids finds a
  state again by comparing its bytes in full (the hash only skips comparisons), the state to expand is decoded from
  its bytes, and the values present come from a count stored with it instead of a second canonical form. The encoder
  writes the code of the canonical key's JSON value in one walk, next to `canonical`, and the design note proves the
  two equal. `test/encode.ts` checks it on 20,000 random values and on the states of the corpus (as found and
  perturbed: -0, NaN, undefined, `__proto__`, integer-like keys), and `test/encode-corpus.ts` runs the corpus with a
  self-check (`VIZ_SELFCHECK_ENCODING=1`) that compares every decision with the text keys, also with every hash
  equal. The search with time keeps its text keys for now. `scripts/bench-scale.ts`: 905,237 states in 105.6 s
  instead of 163.8 s, peak 137 MiB instead of 1,012 MiB.
- The checker is about 1.5 times faster (item 11, first part), with the same states, order and verdicts. A state is
  copied by a direct walk instead of a JSON round trip, with the same result (`test/clone.ts` compares the two on
  20,000 random values, -0, NaN, undefined and functions included), and a state's canonical form is computed once per
  expansion instead of twice. `scripts/bench-scale.ts`: 905,237 states in 165.5 s instead of 253.1 s.

### Fixed

- **The durable runtime when a unit waits, when the store throws, and at a restart** (docs/design/durable-proof.md
  3.5, 3.6, 4.7 and 6.5; docs/design/durable-op6.md 11.5). A unit answered `runtime.recorded_not_run` is not handed
  again in that run: it was, at every `retryDelay`, each time counted and reported. One that its receiver goes on
  refusing, and that an earlier attempt may have handed, is still never settled `lost`; it is handed again after waits
  that double (up to 1,024 times `retryDelay`), and reported once per unit in a run. A count of copies committed
  before the store threw is not made twice. An error of the store after a step's or a settlement's commit no longer
  leaves the next unit waiting for the instance's next step. **At a restart**, a wall clock behind the largest instant
  the store holds is reported (`onNotice`), and each step back within a run is reported once, not at every reading;
  timers are armed before the pending breaches are reported; a read error on one instance no longer cuts the others';
  and **an entry made from the report of a breach before every instance is checked is refused**. Over HTTP, an
  instance named `.` or `..` is never handed to another path, a 403 is answered before it is reported, a 412 is
  reported with the fence it names, a leap second in `Retry-After` is read, and `peerAuth` refuses a private key in
  the other forms Node reads. In the storage engine, a header whose first bytes are zero and the rest is not is
  damage, no longer dropped as a torn append. **What an error of the store kept from the host is given later, by one
  rule** (rule O, durable-proof.md 3.9): after a read, a commit or a clock that throws once, whatever entry it cut, the
  next entry on the instance arms the timers, reports the breaches and hands the units that the committed state owes;
  the timers of that step, or the timer whose own firing was cut, were lost for the run, and its breaches never
  reported. The runtime tells the host (`onOwed`, new), and the HTTP adapter wakes the instance after `retryDelay`; it
  also serves when only the recovery of one instance failed, once every instance has passed its check. A store breach
  found on one instance after those checks quarantines it alone, and the restart goes on. An entry that meets
  several errors, of the store, the clock, the host's callbacks or its own refusal, loses none (an `onOwed` or an
  `onNotice` that throws is ignored, by design): every other goes with the one it throws
  (`hostError`, or a StepError's `hookError`), and the adapter writes each to standard error, also one of the store the
  client got as a 500. A `copies` that throws before a hand-off, and a clock of the host that went back at a timer's
  step, leave the instance owed too: the unit is handed, and the timer armed, at a later wake. While an error lasts, an
  instance is tried again at most once per `retryDelay` for each cause. **A unit whose outcome is unknown is handed
  again `retryDelay` after its last attempt**, by one wake per queue: such wakes added up with each step taken in an
  outage and with each queue, and every copy was counted and reported. For a host: `wake` on the runtime of
  `serveDurable` no longer hands such a unit before its pause ends (a step taken does), and a host with its own
  transport can ask for the same pause (`HandOff.hold(true)`). A timer whose step a throwing `outside` cuts is no longer
  fired again without a pause, the error a Q10 finding refuses a request with goes with a store breach found after it,
  and the error of a clock gone back holds no runtime that a log would write out. A clock that fails in a step on
  another instance, taken from an external, no longer marks the instance of the external as owed too, and a recovery
  whose transport answers at once runs one publisher for each queue and one for each unit settled, not one for each pair
  of queues. An error of an entry on another instance (its store's, its clock's, a store breach) that a callback lets
  through no longer cuts the entry the callback is of, and it brings every error that came with it. A `copies` that
  takes an entry on the instance no longer has a unit in flight handed again, nor the count's commit in conflict; a
  `schedule` or `unschedule` that takes one leaves the timers it started armed; an answer that comes while a settlement
  of the instance is going on is taken at its end; and neither a rejected request nor a second publisher of one step
  hands a unit in its pause. An error of the host that is frozen, or whose setter throws, is thrown as it is, and a
  notice gives those it cannot hold; a `stop()` called from a callback of a payment ends it there, and the next run
  gives the rest. The notice of a 412 is given once the answer is judged (one of a stale run of the receiver
  said the run stopped), also when the stop record cannot be written; the longer waits of a refused unit go on through a
  2xx that settles nothing, and grow from 1 ms with `retryDelay` 0; `peerAuth` refuses a private key as encoded PEM too;
  a wall clock that stepped back by less than the time since its last reading is reported (beyond 50 ms and an eighth of
  that time, more than a clock slewed at the usual rates loses); a storage engine that was closed refuses a fence. New
  gates `owes`, `owes-rate`, `nested`, `peer-waits`, `refused` (`test/durable-runtime.ts`) and `edges`
  (`test/durable-engine.ts`), and mutations in the three suites; the check of L0 compares the peer's side too, also one
  the runtime does not keep, and fails on a pair with no run; the durable suites refuse an option they do not know. The
  design documents record as open, with solutions: the operator's command for a unit that waits for ever, the monitor of
  a finite `reorder` budget, and a cut frame of an id made to hold a header's hash.
- **Hand-offs between durable services over HTTP, at the edges of what HTTP and a host carry (item 1 of 0.2, after
  milestone M4c; docs/design/durable-op6.md 11.2, 11.5).** With `peerAuth` keys, a hand-off whose message id (which
  holds the instance's name) or `Conversation-Key` has a character of U+0080 to U+00FF now verifies: the body was
  written as a string, so Node wrote the headers in UTF-8, every signature failed, and the queue stayed blocked. A
  character beyond Latin-1 still cannot be sent there; the notice now says so, and docs/spec.md too. A durable receiver
  answers a request whose id it has recorded, with no record to answer it from (past the response horizon, say), 500 with the
  new code `runtime.recorded_not_run`, and a durable sender takes that answer as an unknown outcome: it could settle
  `lost` a unit the receiver had taken; the unit now stays in flight, and the answer is reported. A `Retry-After` that
  is
  neither whole seconds nor an HTTP date (`1.5`, `-5`) is waited as `retryDelay`, where it was handed again at once
  without end; a `timeout` or `retryDelay` over 2^31 - 1 ms no longer fires at once in `serveDurable`; a deferred unit of
  several messages carries `Retry-After`. The receiver too reports a request it refuses with 403 (`onNotice`, once per
  store and cause, bounded for unknown stores). `peerAuth` refuses with a `TypeError` a private key given for a peer, a
  `Map` and a field it does not have (a misspelled `ports` bound nothing). An `onNotice` that returns a promise that
  rejects no longer ends the process. A wake of the adapter that an error of the store ends is armed again after
  `retryDelay`, where the unit waited for the instance's next step. A fence taken under `peerAuth: "none"` stays after a switch to keys, a forged one
  too: the real peer then gets 412 until it runs at a generation above that fence. The gate `peer-handoffs` of
  `test/durable-runtime.ts` (both stores) and 19 mutations. The design documents say what a port bound by learning
  only proves (Lemma AP (c)), what an absent `Viz-Store` is in the signed string, and one order of the signature's check.
- **The durable runtime's settlement and copy monitors, past one hand-off and one run** (docs/design/durable-proof.md
  3.5, the new Lemma U, and 4.7; docs/design/durable-op6.md R4, G5 and Lemma H; the new gate `settle` of
  `test/durable-runtime.ts`). A unit that an earlier run may have handed is never settled `lost`, also after that run
  stopped cleanly: its stop record lifts the unit's hold, and the first attempt answered `lost` settled a unit the peer
  had taken. **Such a unit now stays in flight until its receiver takes it**, as after a crash. What a lazy receipt
  leaves of a unit is handed again with `again` true, and counted. A store or a clock that throws once at the commit of a
  count or of a settlement, or at the check after a hand-off, no longer leaves the queue's publisher busy for the rest of
  the run: the error is thrown, a unit whose settlement did not commit is reported through `onUnknown`, and the next wake
  hands it again (a later `lost` does not settle it, unless this answer too was a `lost` already judged to settle it).
  A unit that an `onBreach` settles from the report of its count is not handed. A copy that `order none` or a
  `reorder` budget allows is no longer reported as out of place (one in another conversation than its original still
  is, and on a keyed port one whose original left the response horizon), and a copy out of place no longer counts as a
  message of its queue: each further copy of it is reported, and the client's own resend is not. A unit that a VIZ
  receiver deferred, or answered 403, before the port had taken any
  unit is not counted as a copy when handed again. The bounded check of fencing (`test/durable-op6.ts`) has the lift
  of holds by stop records (`--hold-lift`), with a mutation; R4, G5 and Lemma H of durable-op6.md state it.
- **A message field of a `duration` type in a service without `time`, keys or another form of 0.1.** `viz check` ended with
  `internal error: opaque values are always renamed` when the component could receive such a message; the values are now listed as an enum's,
  and the program gets its verdict, the same as with a clock. `--engine bdd` ended with an internal error too, and now
  refuses every program with values of a `duration` type and says why, as docs/spec.md promises for a program outside
  its subset. That includes a duration held only in a variable, which it took before. New test:
  `packages/vizlang/test/duration-fields.ts` (against the reference explorer).
- **`viz check --engine bdd` could prove a program that fails, and three programs the typechecker took by mistake
  (review of PR #18; 0.1.0 has all four).** Verdicts change for these programs, and for no other:
  - **A false proof.** Engine E4 did not check that an integer passed to an external is within the exact integers
    (2^53 - 1 in absolute value), which `viz run`, the runtime and the default engine do. A program with
    `e(a + 1)`, `a` up to 9007199254740991, was `proved` with `--engine bdd`; it is now the violation `runtime_error`
    (`runtime.beyond_exact`), as without the option. The same gap could name another failure than the default
    engine's, or stop with an internal error because the counterexample did not replay. **Check again without `--engine`,
    or with this version, any proof made with `--engine bdd` of a program that passes to an external a computed integer
    that can be beyond 2^53 - 1.** No other check of E4 had the gap: the assignments, the fields sent and
    the intermediate values are compared with the default engine at both ends of the exact integers in `test/e4.ts`
    (with seven mutations) and on random programs by `test/differential/run-e4.ts --edge`; Lemma 5 of
    docs/design/item5-proof.md is corrected.
  - **A negative fault budget** (`loss -1`, `dup -1`, with or without `on`) was accepted and never used up: any number of
    faults. It is refused, with the new code `type.negative_fault_budget`. `reorder -1` and `dead_letter -1` were
    refused already.
  - **A name given twice** to the parameters of a handler (`on p?M(x, x)`) was accepted and the last field won in
    silence. It is refused, with the new code `type.duplicate_param`, as it is in the parameters of an external; and in
    the event of a `count` or of a goal, with `type.duplicate_bind`, as in every other event.
  - **Two types written in place** (two fields `x: ordered`, or two of the same `date … in …`) could be bound to one
    name in a property, although they are two types in a handler. It is refused with `type.bind_types_differ`: declare
    `type T = ordered` and use T in both.

- **`now(D)` with no date place.** A component that read `now(D)` of a date type (or armed a timer at a date made
  from it) but had no variable, entry or message field of a date type was checked by the 0.x search, which has no
  date clock, and `viz check` reported `violation runtime_error: internal error: now(D) without its date clock`. A
  component with a date clock is now always checked by the search over the step function, which has it, and gets
  the verdict of its property (the same as with a date variable). No other program of the tests, the examples or the
  conformance cases changes verdict. Regression in `packages/vizlang/test/date-clock.ts` ("a clock with no date
  place").
- **docs/design/refusal-policy.md, row R4 (a timeline value outside its window).** It said that the rejection records
  nothing, which is true of the 0.1 runtime only. The row now says what each runtime does: the 0.1 runtime rejects
  before the step and records nothing (409, kept for the `Idempotency-Key`); the durable runtime commits the
  rejection of a single delivery, as every `rejected` delivery, with its 409 in the response index, and answers a
  retry from it with the same rejection (item9-proof.md 3.1, `ref`, and check 8), that commit also recording any
  breach the attempt found before the window check (a timeline that moved back beyond its budget, say); a unit
  with a rejected member is committed too, that member with its rejection.
- **The runtime follows the model where the proof of L0 found it does not (findings L0-F1 to L0-F7 of
  docs/design/durable-l0.md).**
  - L0-F1: a message sent by the component counted toward `queue` until the transport's settlement was processed,
    so a peer that answered before its acknowledgement arrived (a broker that redelivers before the Nack's POST is
    answered) was refused as `queue_full`. The runtime now follows each peer's protocol state and settles, before
    the step of a peer's message, the messages in flight that the message implies the peer took (a lazy receipt); a
    later `settle` of them changes nothing. Over HTTP the broker's redelivery gets the model's 200. On a queue kept
    in order, a message settled as taken settles the earlier ones of its queue first (a transport that processed B's
    settlement before A's left A counting toward `queue`). The peer's side is a log of what the component sent and the
    points every explanation may have reached, not sets of states moved at each settlement: a peer that sent M and N
    and then took A, whose settlement arrived before M, made the runtime settle a later message in flight that the
    peer had not taken (found in review).
  - L0-F2: the HTTP adapter POSTed every message at once and retried each on its own, so two messages of one queue
    could reach the peer out of order. It now sends one queue (entity, port, conversation) one message at a
    time, in order, across retries; after `close` it still starts no request and arms no timer.
  - L0-F3: an opening on a keyed port that found `max + 1` conversations (open, or closed with a message in flight)
    was taken and refused, though the model's peer cannot send it then. It is now not taken (outcome `deferred`, HTTP
    503 with `Retry-After`), and nothing of it is recorded.
  - L0-F4: the runtime kept the last 64 `dedup` records per port, also when the model kept more, so a copy of a
    conversation's last message could run its handler again. It now never drops a record the model keeps.
  - L0-F5: the memo of a pure external dropped entries whose values were only in the clients' last messages, which
    the model keeps. The runtime now keeps each queue's last taken message, and its memo every entry the model's has.
  - L0-F6: a rejection for a timeline value outside its window reported a receive event; it now has `events: []`,
    as every rejection.
  - L0-F7: the runtime kept a timeline's counter and values as the counter gives them and checked each for range,
    where the model, whose counter starts at 0, checks them less the instance's first reading: with the readings
    -(2^53 - 1) and then 2^53 - 1, both exact, the runtime took a step the model cannot take. An instance now holds
    its counters and timeline values less its first reading, as the model, and translates at the boundary (readings
    and message values arrive absolute; the events and `snapshot` give absolute values), so the step function's
    checks are the model's. A reading more than 2^53 - 1 from the first one, and a step that would store a timeline
    value beyond 2^53 - 1 as an absolute number, are refused (the step throws; over HTTP a 500). The wire format and
    `viz gen`'s output do not change.
- (In 0.1.4 too.) The HTTP adapter kept the 500 of a refused step under its `Idempotency-Key`, so a retry with the same key got the
  500 again without delivery, although the step changed nothing and the message id was forgotten. Only the
  responses of steps the runtime took are kept now; the retry is delivered.
- The parser reads `-0` as 0 (PO17, finding F2 of docs/design/po17-o7.md): in an integer range (`int[-0..3]`), a
  window, `at_most`, a `bound` or a fault budget, and the zone `-00:00`. It gave `-0`, so a variable of `int[-0..3]`
  started at `-0` in `viz check` and `viz run` but at 0 in the generated module, and `viz gen` refused these programs.
- The runtime: a host's source of `new` values (`fresh`, a function) that delivered to another entity left the step
  that called it with the other step's list of values made, so the step's next `new` could give a value the other
  step had already used. The step's own list is now restored after each call, as after an adapter's answer. With the
  model's rule (`fresh: { avoid }`), the values made and the state are the step's own, read before `avoid` runs.
- `serveHttp`: `onLost` is called in a microtask after the call that sent the message returns (a message with no
  peer URL is still settled at once, before it returns), so it may deliver a fallback to the same entity; `idle` and
  `settled` no longer wait for it, and its error goes to stderr instead of an unhandled rejection. After `close`, the
  adapter arms no timer and starts no request (a message sent then is lost). A step refused with `runtime.reentrant_delivery` is not kept for its `Idempotency-Key`, so
  the sender's retry is delivered.
- **The generated code mixed an exact value beyond 2^53 with plain numbers (PO17, finding F1 of the lemma
  document).** `viz gen` wrote `+`, `-` and `*` as plain JavaScript arithmetic when the result's bounds were safe,
  without checking the operands'. An operand beyond 2^53 is held exactly as a bigint, so `a + b - 1`, with `a + b`
  reaching 2^53, threw a TypeError in the generated code, and `(a + b) - (a + b)` gave a bigint where the checker
  gives 0. The plain form now needs safe operands too, and the conformance case `po17-f1-operand-beyond` covers it
  (it fails on the previous generator). No verdict of `viz check` changes; regenerate modules with `viz gen`.
- The runtime: a step refused (or that throws before it commits) after a host adapter delivered another message, with
  another `Message-Id`, to the same entity during the step (from an external predicate's answer) kept its own id, so
  a retry on a `requires` port was discarded as a copy (over HTTP, a 200 `discarded`) although the message was never
  handled. The id is now released whenever no committed step holds it: forgotten if it is still the last one
  numbered on its port, else kept with its number and marked unowned, so its next arrival is delivered as the
  message and a new id never takes a number a committed record may hold. It is kept only when a delivery nested in
  the step, with the same id, committed on a `dedup` port (its record holds the id's number). On a `dedup` port the
  retry already ran the handler (no record matched it), and still does. (Superseded before release: such a nested
  delivery is now refused, `runtime.reentrant_delivery`, see "Changed".)

- **The generated code now agrees with `viz check` and `viz run` in ten more places (PO17, milestone M2).** Each was
  found by running a handler through both at the same inputs, and each is now a conformance case that fails on the
  code before this fix. No verdict of `viz check` changes: the interpreter is unchanged, the generated code now
  does what it does.
  - an external's argument beyond 2^53 followed by an argument that fails: the runtime reported the later error
    (a division by zero) instead of `runtime.beyond_exact` (`po17-a-arg-order`), or called the external of the later
    argument before it refused the step, a call to the host's adapter that the model does not make
    (`po17-a2-arg-call`). Each argument is now refused as it is evaluated;
  - a calendar function or a date operation with a date that is none and another operand that fails:
    `runtime.date_none` instead of the other operand's error (`po17-b-calendar-order`, `po17-c-date-order`). Both
    operands are now evaluated first; the same for a comparison of two instants or of two timeline values whose second
    operand fails (`po17-k-instant-order`, `po17-l-timeline-order`);
  - `-n` with n = 0, and a product of 0 and a negative number, gave `-0` in variables and messages (JSON writes it
    as 0, but `Object.is` and division by it tell it apart); the generated code never makes `-0` now
    (`po17-d-negative-zero`);
  - `start T at t` and `start m[k].t at t` with t none, and a timeline value that is none in a comparison, had no
    line (`where`) in the runtime (`po17-e-start-where`, `po17-e2-entry-timer-where`, `po17-f-timeline-where`).
  - an external's answer of -0 from a host that calls the step function directly (`Semantics.step` with a function
    or a list of answers; the runtime and `viz run` already refuse an answer that is not a boolean) was kept as -0 in
    the calls, the memo of a pure external and the state by the interpreter, and turned into 0 on the generated
    path; the step function now makes it 0 before the handler sees it (`test/share.ts`).
  - The conformance suite compares more: a `runtime_error` by its message, `where`, code and values (over HTTP, its
    code), and variables strictly, so that `-0` is not taken for 0; and each call of an external predicate by its
    name, its arguments (strictly) and its position among the step's sends, in process and over HTTP, not only the
    number of calls (a call answered from a pure external's memo, and the repeat of `checkPure`, are matched as
    such; `po17-g6-call-after-send`).

- Three places where `viz gen`'s code and `viz check`/`viz run` disagreed (PO17), each now a conformance case:
  - an ordered variable assigned none: the runtime refused it; it is valid, as for opaque values and dates
    (only sending none is an error) (`ordered-none`);
  - an external's argument beyond 2^53: the runtime passed it on; it is now the runtime error
    `runtime.beyond_exact`, as in the checker (`big-arg`);
  - an enum value named like a member of `Object.prototype` (`toString`, `constructor`): the checker, E4 and
    `viz run` read it as a variable and reported a runtime error that is not there. **Verdict change**: such a
    program can now be proved (`enum-tostring`).

- A component variable or an enum value named `__proto__` is refused (`type.reserved_name`), as a map field of that
  name already was. Each is a key of a plain object in the checker, where that name sets the prototype instead of
  a value: a program with a `bool` variable `__proto__` explored 2 states where the same program with another name
  explores 5, and an enum value `__proto__` gave a runtime error. Every other kind of name (ports, messages and
  their fields, protocol states, types, timers, parameters, loop variables, properties, externals) behaves the same
  with that name, checked one by one, and stays accepted.

- A state a host's own component builds is keyed as JSON writes it: an own variable `__proto__` is part of the key
  (an assignment set the prototype and left it out, so two different states could be one), and a value JSON writes
  another way (a `Date`, a boxed value, a `toJSON`, a Proxy) is stored as canonical's key text itself, as before item 11,
  with the values present taken from it. Programs of the language are not affected.

- `viz gen` writes every literal of the generated module with `<`, `>`, U+2028 and U+2029 as escapes, so the
  module stays the same value wherever it is embedded (an HTML script, an engine before ES2019). The values are
  unchanged; a test reads 4,019 literals back and compares them.
- The release workflow: the Docker image of a version npm recorded no commit for is built from a commit given by
  hand, only if the package built there has the same files as npm's; the image's labels no longer need a branch at
  the checked-out commit, and the smoke test checks the revision label on each platform.

### Changed

- **Breaking, the checker: the cap of 12 external calls is a bound of the search (D6, PO9, docs/design/po9-proof.md).**
  A handler run that needs a 13th external result is no longer a `runtime_error`:
  - the search cuts it, lists no other run of that action at that state, and goes on; a violation found elsewhere
    is reported as before, and otherwise the result is `inconclusive` (exit code 3) with `cut`, the first such run.
    A cut state is never a deadlock or an obligation, and neither a proof nor an unreachable goal is claimed past
    a cut. The same holds in the 0.1 search and in `--engine bdd`;
  - `viz run` and the runtime answer every call where the handler makes it, so a step runs its handler once,
    whatever its number of calls (an adapter's error, or a refused answer, ends the step as before);
  - `viz check` reports `external_call_bound`: for each handler that calls an external predicate, the most calls
    one run of it can make (exact; a decimal string above 2^53 - 1).
  - A counterexample whose trace needs more runs past a cut than the state budget to be rebuilt is `inconclusive`,
    and its reason names the violation found.
  - An adapter may deliver to another entity of the same runtime while it answers a call: the enclosing step keeps
    its own clock, order choices and fresh values.

  No program of the corpus met the cap: the whole suite gives the same verdict, field by field, at every check call.
- **The work of a step is linear in what its handler executes (PO9, Q2).** While a handler runs, each map and set is an
  insertion-ordered map instead of a list scanned at every operation, a `for` in the collection's order walks it
  forward, and the memo of the pure externals is indexed. The state, the verdicts and the traces are the same: the
  list form comes back at the end of the run, in the same order. A module generated by this version says so
  (`collections: "map"`) and uses the new helpers `collHas`, `collSize` and `entryIf`; one generated by an earlier
  version still runs, on lists. `scripts/bench-linear.ts` times a step at 1,000 and 10,000 entries.
- **Breaking, the runtime: every breach exactly once (PO11, docs/design/po11-proof.md).** A breach of a monitored
  assumption reaches the host exactly once, whatever found it:
  - `tick` calls `onBreach`, whose third argument (the delivery) is now optional: `tick` and a step that threw
    have none.
  - `Delivery.breach` and `tick`'s `breach` list only what that call reports for the first time: a deadline passed
    beyond the lag once per arming (before, again on every later step and tick), the date ranges once per stretch
    outside them.
  - Leaving the date ranges is also a breach in a step (before, only in `tick`), and a pure external answering two
    ways under `checkPure` is also a breach (before, only a `runtime_error`); both steps are still refused.
  - A step that throws after it found breaches throws a `StepError` (new export) with the list and the thrown value
    as `cause`; before, those breaches were lost. With no breach, the thrown value leaves unchanged.
  - `tick` describes a late deadline as a step does (how far past it is).
  - The HTTP adapter puts the list of a step that threw in its response (`breach`), and passes on the breaches of
    the timers it fires itself: to `onBreach`, or else to `onError` (a `StepError` with no `cause`), or else to
    standard error; a timer's error still goes to `onError` or standard error.

