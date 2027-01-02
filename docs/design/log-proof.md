# The native log: the proof

The proof document of the log of [0.4-log.md](0.4-log.md), which has the reasons for each rule, what was tried in its
place, and the searches. This one has the statements and their proofs, in the words of [spec.md](../spec.md) and of
the code, and can be read without the other. **Status: the statements of the form of 0.2.0 are proved here, each under
the premises that it names, but for one: the claim on logs of others (9.1) is argued and searched. Section 11 has what
is closed and what is open.** The code that follows them is tested, and not proved. Section 1 is the base of the rules
in the code (`src/runtime/log/rules.ts`).

## 1. The state of a log, and the rules as functions

### 1.1 How it is cut

The rules are functions of a state. They call no store, read no clock, and keep nothing. Three parts have to fit:

| Part | What it does |
|---|---|
| the rules, `src/runtime/log/rules.ts` | from the state of a log and a question to a list of *changes*, or to a refusal. Nothing else decides what leaves, what is marked and what is next |
| the store, `src/runtime/store` | it has the state, and applies a list of changes in one frame, whole or not at all (SA1). It gives an append its offset. It knows none of the rules |
| the reader in the runtime | it asks for `next`, makes the step, asks for the log's part of the commit, and commits |

**The moment.** A rule is asked on the state as it is at the linearization point of the commit that carries its
changes. So the runtime asks it in the turn in which it commits, after the step has run, and not with what it read
before the step. A log counts the frames that changed it (`seen`), and a commit names the count on which its changes
were computed. With another count the store applies nothing and answers `conflict`; then the runtime asks the rule
again, and does not make the step again. So that nothing came in between is checked, and not assumed. And that the
step ends what is still its own to end is asked by the rule itself, each time (point 1 of `step`, 1.4).

### 1.2 The state

As `src/runtime/store/types.ts` has it, without what only the store needs:

```ts
/** 128 random bits in hex. */
type Id = string;
/** The canonical text of the value of a key. Two keys are the same when their texts are. */
type Key = string;
/** Where a record is: the life of the log, the layout, the piece, the offset. */
type Position = readonly [life: number, layout: number, piece: number, offset: number];

interface Log {
  name: string;
  /** The identity of the present life: another one is drawn when the log is made, made again, or restored. */
  id: Id;
  /** How often a log of this name was made again in this store. */
  life: number;
  /** In order; only the last takes appends. 0.2.0 has one layout, of one piece. */
  layouts: readonly { pieces: number; type: Json }[];
  pieces: readonly Piece[];
  limits: Limits;
  groups: readonly Group[];
  /** The sets of instances whose group was removed: none of them is registered here again. */
  past: readonly Id[];
  /** How many frames have changed this log. */
  seen: number;
}

interface Piece {
  layout: number; piece: number;
  /** The offset that the next record gets. */
  end: number;
  /** 1 + the largest offset that left by age or for room; 0 if none did. On the wire a reader without a
   *  group starts here. */
  start: number;
  /** In the order of their offsets. There can be holes. The bodies are not here: the store has them by position. */
  records: Records;
}
interface Records extends Iterable<Entry> {
  readonly count: number; readonly bytes: number;
  get(offset: number): Entry | undefined;
  /** those at this offset and after it */
  from(offset: number): Iterable<Entry>;
  of(key: Key): Iterable<Entry>;
}
interface Entry {
  at: Position; key: Key;
  /** Of the key, the body and the frame, in bytes, as the store counts them before it writes. */
  size: number;
  /** Of its append, by the clock of the store, which never goes back. */
  time: number;
  /** The number of the append in the log, over all pieces: two records of two pieces can have one time, and only this
   *  says which came first. Absent where it is the offset, so in every log of one piece. */
  no?: number;
}

interface Limits {
  /** In ms. */
  age?: number;
  /** `bytes` counts records; the bodies that are kept aside have a count of their own. */
  room?: { bytes: number; policy: "refuse" | "oldest" };
  /** The largest size of one record. */
  largest: number;
}

interface Group {
  name: string; id: Id;
  /** The component, and the identity of its set of instances: drawn when it is first served on the store, and again
   *  when it begins with new instances. */
  component: string; set: Id;
  by: "key";
  /** Whether the contract of its port has `Truncated`. */
  tells: boolean;
  /** What the registration said: where it began, for each piece, and how many records had left by then. */
  began: { place: "end" | "left" | "beginning"; from: number[]; gone: number };
  /** One for each piece: what is in the log below it is done. As it is on record. */
  floors: number[];
  rows: ReadonlyMap<Key, Row>;
}

/** What a group has on one key. A row with no member is no row. */
interface Row {
  /** The cursor c(k): a position up to which all of the key is done. It need not be that of a record of the key. */
  c?: Position;
  /** h(k): the message, or the marker, that the component has had, and not ended with an `Ack`. */
  h?: Held;
  /** The marker μ(k): what left up to here, and is not done, the group will not get. */
  m?: Position;
  /** The body of h is kept aside, since its record left. */
  kept?: { at: Position; size: number };
}
interface Held {
  at: Position;
  /** The instance that has had it. Only a step of this one ends it, and it is handed over to this one again. */
  by: string;
  /** It is a marker (`Truncated`), and not a record. */
  mark?: true;
  /** Absent: the component still works on it. Else its part of the conversation is over without an `Ack`, and it is
   *  handed over again from this time on. */
  again?: number;
}

/** What is on record of the time: now, and until when the next one will be (1.4, `opened`). `shut`, in a commit: the
 *  store was not open from then until now, as the run itself has found. */
interface Clock { now: number; next: number; shut?: number }
/** A time in which the store was not open. */
interface Closing { shut: number; open: number }
```

**The order.** `before(p, q)` compares life, then layout, then offset. It is used for two records of one key only,
and they are in one piece whenever they are in one layout. Positions of two keys are never compared.

**Where it is stored.** Each of these is a record of the log: an entry, a row, a kept body, a group with its floors,
a piece with its end and start. What is left of `Log` is one record more, which each frame on the log writes. An index
in memory is made from them at each opening. *A row is a record of the log for every component, `per` key or not.* The
state of an instance and its row are one commit because they are in one frame, and not because they are in one record.
So a step writes one row or two, whatever their number. 1.7 has how a part that is lost is noticed.

What the reader has in memory (the step that runs, the index of the keys that wait) is not in the state, and no rule
asks for it.

### 1.3 The changes

A frame has a list of them for each log that it changes, and the store applies them in their order. `apply(log,
changes)` on the plain state is the meaning of a frame: the tests have it as a function, and the store is compared
with it.

| Change | What it does |
|---|---|
| `make { id, layouts, limits }` | a log of a name that the store does not have: life 0, no record, no group |
| `append { key, size, time, body }` | a record at the end of the piece of its key in the last layout. The store gives the position |
| `leave { at, why }` | the record goes, by `age` or for `room`. `start` of its piece becomes 1 + its offset, if that is larger |
| `row { group, key, row? }` | c, h and m of the row become these; with none, the row goes. `kept` is not touched |
| `keep { group, key, at, size, body? }` | the body of the record at `at` is kept aside for the row. `body` is given when that record left in a frame before this one; else it is still in the log, and the store takes it from there |
| `unkeep { group, key }` | that body goes |
| `floor { group, piece, to }` | the floor |
| `register { group }` | a group without rows |
| `remove { group }` | the group goes, with all its rows and kept bodies, and its `set` is in `past`. It is one small record, whatever goes with it |
| `limits { limits }`, `type { type }`, `identity { id }` | other limits; the type of the last layout grows; the identity after a restore |

### 1.4 The rules

```ts
/** Lemma 2 (b): whether a record that is in the log is done for the group. */
function done(group: Group, e: Entry): boolean;
/** What the group is to be given next of this key, or nothing. Asked only while no step on the key runs. `by`: for what
 *  is held, the instance that it goes to again. */
function next(log: Log, group: Group, key: Key, now: number):
  { at: Position; mark?: true; held?: true; by?: string } | undefined;
/** The log's part of the commit of a step. `rows`: for each port with `log` of the component on which the step took a
 *  message, or ended one that was held. `appends`: what it sent to ports with `log`, in order. An append from outside
 *  is a step without rows. */
function step(logs: ReadonlyMap<string, Log>, s: {
  rows: { log: string; group: Id; set: Id; key: Key; by: string;
          read: { at: Position; mark?: true; size?: number; body?: Json };
          end: { as: "ack" } | { as: "again"; from: number } | { as: "open" } }[];
  appends: { log: string; key: Key; size: number; time: number; body: Json }[];
}): { changes: Map<string, Change[]> } | { full: Full[] } | { large: { log: string; asked: number; most: number }[] }
  | { stale: { log: string; group: Id; key: Key; at: Position; mark?: true }[] };
/** A log that has no room for the step. */
interface Full { log: string; asked: number; free: number; group?: string; key?: Key }
/** What is over by age at `now`, at most `most` records for one frame. */
function retain(log: Log, now: number, closings: readonly Closing[], most: number): Change[];
/** The floor, without a step. */
function floor(log: Log, group: Group, piece: number): Change[];
/** The next record of this key has a value whose window is over for good: a marker takes its place. */
function pass(log: Log, group: Group, key: Key): Change[];

function make(ask: { id: Id; limits: Limits; type: Json }): { changes: Change[] } | { refused: string };
function limits(log: Log, to: Limits, steps: readonly number[]):
  { changes: Change[]; over: number } | { refused: string };
function register(log: Log, ask: {
  name: string; id: Id; component: string; set: Id; tells: boolean; place: "end" | "left" | "beginning";
}): { changes: Change[] } | { refused: string };
function remove(log: Log, group: Id): Change[];

/** For a reader without a group: what the piece has from `offset` on, whole records, one at least and up to `most`
 *  bytes, and where it goes on: after the last of them, or at the end if there is no more. An offset before that
 *  place without a record has left, and the reader is told so. Or the end, if `offset` is past it. */
function read(log: Log, piece: number, offset: number, most: number):
  { records: Entry[]; to: number } | { end: number };
/** Records and bytes, the kept bodies apart, start and end; and for each group what it has not done (records, bytes,
 *  the first one with its key and time), its markers, what it has in hand, and `began`. */
function report(log: Log): Report;

/** When a wait that began at `from` and has the length `length` is over. */
function due(from: number, length: number, closings: readonly Closing[]): number;
/** The closings on record after an opening at `open`. */
function opened(closings: readonly Closing[], clock: Clock, open: number): Closing[];
/** How often the clock has to be put on record, for the lengths of the waits that are open. */
function beat(waits: readonly number[]): number;
```

**`done(G, e)`:** the row of `e.key` has a c, and `e.at` is at or before it; or the offset of e is below the floor of
its piece.

**`next`:** h, if there is one: nothing while `again` is absent or later than now. Else m, as a marker. Else the first
record of the key that is not done.

**`step`, in this order** (each on the state that the one before it leaves):

1. *Whether it is the step's own to end.* For each of `rows`. If the log has no such group, and `set` is in `past`,
   the row is dropped, and the rest of the step goes on: the group was removed, and nobody asks any more what its
   instances have done. Else, if the message is done by now, or another instance than `by` holds something of the key,
   the answer is `stale`, and no part of anything is done. Of what is in the log `done` says whether it is done. What
   is not in it, while there is no h, is *not* done if and only if there is an m, and it is at or before m, and after
   c if there is a c ((c) of 1.5). A step that was `stale` is not made again with what it has read. (What nothing that
   comes in between can lead to is no answer, but an error: a group that is not there and was not removed, a position
   that the log never had for the key, or a record that is not the first one that is not done.)
2. *The answers.* For each of `rows` that is left. With `ack`: c becomes `read.at`, h goes, the body kept for the row
   goes, and m goes if it is at or before `read.at`. With `again` or `open`: h becomes `read` with `by` and `again`,
   and nothing else changes. `read.at` is the position *that was read before the step*: retention can have moved m
   since, and what it stands for now was not all told.
3. *The appends* to each log: their sizes, all together. If one is larger than `largest`, or all together than
   `room.bytes`, the answer is `large`, and no part of anything is done. No room would ever be enough for it. (The
   binding sees to it that this does not come.)
4. *What has to leave for them.* While the records that stay, with the appends, are more than `room.bytes`:
   - `oldest`: the first record of the log leaves;
   - `refuse`: the first record leaves that *every* group of the log has done, if the log has a group at all. It may
     be anywhere in its piece. If there is none, the answer is `full`, and no part of anything is done.
5. *For each record that leaves,* one after the other in the order of the log, and for each group that has not done
   it: if it is the record that the row holds, its body is kept aside. Else m of its row becomes its position, if that
   is later than m. *The first marker of a row:* if the row had no m, and has no c and no h, it also gets a c, just
   before the marker: the offset of m less 1, and none where m is at 0. All of the key that is the group's and before
   m is done then. (Of two records that leave in one frame the first one sets c, and the second one moves m alone.)
6. *The body of what is held.* If h of a row in `rows` is a record that is no longer in the log, and its body is not
   kept yet, it is kept. That is the case when retention took the record while the step ran, and then the body is
   the one that was read.
7. *The floor, and the cursors that are free.* As below.

An append of this step is never one that leaves for this step, since all of them fit into an empty log. With
`oldest`, a component may append to the log that it reads, and the record that leaves can be the one in its hand.
That is why 6 comes after 4.

`full` names the log, the bytes that were asked for, and how many there would be if all had left that may:
`room.bytes` less what may not leave, 0 at least. It names the key of the first record that may not leave, and the
first group that has not done it. A log without a group names nobody.

**The floor, and the cursors that are free.** The floor of a group goes up to the first record of the piece that is
not done, or to `end`. But in one frame it passes at most 256 records that are in the log. A row with c alone is
*free* when the log has no record of its key that is at or before c and at or above the floor: then c says nothing
that the floor does not say. Each frame takes away every row that it makes free. It looks for them at

- the keys of `rows`, in their groups;
- the keys of the records that leave in this frame, in *every* group;
- where a floor goes from f to f', the keys of the records between the two.

**Lemma 0.** In every state no row is free. *Proof.* By induction on the frames. A group that is registered has no
rows. Take a row that is free after a frame, and was not before. If the frame changed the row, its key is one of the
first kind (or it has an m, and is not free). If not, it had c alone before too, and the log had a record e of its key
with e at or before c and at or above f. After the frame there is none, so e left, and its key is of the second kind;
or the floor went past it, and its key is of the third. The frame looks at the row in each case, and takes it away. ∎

(The floor goes in portions, and not the cursors. If it went all the way, and the cursors in portions, those that were
left over would be looked at by nobody again. Both halves are controls of the search: portions of cursors, and a
frame that looks at one group alone.)

*How many rows there are.* A row with c alone has a record of its key in the log above the floor. So there are no more
of them than such records, also where one key is stuck and the floor stays for ever. The other rows are those of a
message in hand, and of a marker that the component has still to be told. So the work of a step does not grow with the
number of keys: each record is passed by each floor once.

**Who asks for `floor`.** A floor that is behind holds nothing. Room and retention ask `done`, and a record above the
floor that is done has its cursor, since that row is not free. What it costs is rows that could go, and records to
pass over after a restart. So the reader asks for `floor` after an opening, and after a frame in which the floor did
not get as far as it could, in turns of its own between the steps, until the rule gives no change. That ends: each
frame passes 256 records, or comes to the first one that is not done.

**`retain`.** A record is over by age when `due(time, age, closings) <= now`. From the start of the piece the first
record leaves as long as it is over. Point 5 holds for it as it stands, and the cursors that are free go.

**`due`.** Begin with d = `from` + `length`. For each closing with `shut >= from`, in order: if d > `shut`, then d
becomes the larger of d and `open` + min(d - `shut`, 15 minutes). A closing from before the wait began changes
nothing. That has to be asked: without the test, a record that is appended after an opening would get more time than
its age.

**`opened` and `beat`.** The store puts its clock on record at each opening, with each commit, and else while
something waits, every `beat`: a quarter of the shortest wait that is open, what this very commit appends among them,
and at most a minute. With each it says until when the next one will be there (`next`; at an orderly stop, the time of
the stop). After a crash the store takes itself to have been open until `next`, and no longer than until the opening:
that is `shut`. (Control: nothing waits, a record with an age of 20 seconds is appended, and the run is killed. Where
the clock in the frame of the record does not count it, `next` is a minute ahead, the time without a run counts as
open, and the record is gone at the opening, 30 seconds later.) A closing goes when the store was open for 15 minutes
after it, by its own count: the sum, over the later closings, of `shut` less the `open` before it.

**The time of a run.** A run reads the wall clock when it opens the store. Its time begins there, or at the last one
on record if that is later. From then on it goes by the clock that a process has for durations, which nobody sets.
Where the wall clock is more than a minute ahead of it, it goes to the wall clock. Where the wall clock is behind, it
goes on as before: so no wait stands still because a clock was set back.

**A closing that the run finds itself.** Let the time on record be t, with its `next`, and let the run put t' there.
The store was open from t on for as long as the clock for durations says, and until `next` at most: until u. If t' is
after u, then `shut` is u, and the store keeps the closing from u to t' as it keeps the one of an opening (`opened`).
So it is when somebody has put the wall clock on, when the machine slept, and when the process stood still. The run
puts its clock on record at half of each `beat`, so one that comes a little late is no closing. While nothing waits
there is nothing to put off, and no closing. The host is told of each one (`log_clock`): from when until when, and how
much of it the clock for durations has seen. (One that falls into the start, or that the stop finds, is on record as the
others are. The start tells only of a clock that was put on.)

*A clock that the disk had no room for.* A frame that is refused puts nothing on record, and the run was there all the
same: it asked. So it remembers until when that frame would have said that the store is open, its `next`, and two
seconds at the least, since it asks a full disk once in a second. Until then the store was open, and u is that time if it
is the later one. A run that is not back by then stood still, and has its closing from there on. And where the frame
that was refused had a closing in it, the closing keeps its `shut`, until a frame stands. On record it ends there, so a
wait has more left for it, never less; the host is told when it was found, which is before that. Only the run knows
this. After a crash the store goes by its record alone: then the time in which nothing could be written counts as
closed, and again a wait has more left, never less.

What this is good for is Lemma 3a, and it needs one duty more of the reader:

- **RD7.** A run asks for what leaves by age with the time and with each closing that it knows of, and no record leaves
  by age before these are on record: also the closing before its opening, which the store puts down with the first frame
  of the run. So the clock goes first, in a frame of its own. Where the disk has no room for that one, it goes into the
  frame in which the records leave, and `retain` is asked with the closings as they are once that frame stands. Then
  what had time left at `shut` is not among them. (Two controls. An age of one hour with 30 minutes left, closed for ten
  hours: where the first frame of a run asks `retain` with the closings of before, the record is gone in the first turn.
  The same on a full disk, for a clock that was put on by ten hours.)

*So room is made in this order:* the clock, with its closing; what is over by age; the rows and the floors; and then the
store writes its files anew. The first does not keep the second from being done, since it can be in the same frame.
On a full disk the run tries the first three again each second, counted from its own last try. What others ask of the disk
in vain, an append from outside or a step, does not count: else a program that sends again more often than that would
keep everything from leaving for as long as it goes on, and the disk would stay full.

**`pass`.** `next` is a record, and not h and not m: m of the row becomes its position, and a row without a c gets one
just before it, as in point 5. The record stays in the log, and it is done when the marker is. Only for a group with
`tells`.

**`make`** is refused without a `largest` above 0, with `room.bytes` below `largest`, and with an age that is not
above 0.

**`register`.** `end`: the floor is the `end` of the piece. `left` and `beginning`: it is 0. `beginning` is refused
when a record has left. `began.gone` is `end` less the number of records: what had left before is told to a late group
there, once and as a number, and no `Truncated` comes for it. Refused is a `set` that is in `past`, or has a group at
this log; and a group without `tells` at a log that has an age or `oldest`, since what it has not done
would leave in silence.

**`limits`** is refused when `to` can remove a record that a group has not done (an age, or `oldest`) and a group of
the log does not have `tells`; when a number of `steps` is more than `to.room.bytes` (`steps`: for each append port
that is bound to the log, the most bytes that one step of its component appends); and when `to.largest` is smaller
than `largest`, since a body that was taken before can still wait in a state. A room that is smaller than what the log
has is taken: the change removes nothing, the next append makes the room, and `over` says by how many bytes the log is
over. That a policy `refuse` makes no circle is asked by the binding, which knows the other components.

**More than one piece or layout.** Each rule throws in 0.2.0. It does not answer for the first piece alone.

### 1.5 What holds in every state

`seq(k)` is every record of k that was ever appended, in the order of the appends, and `seq_G(k)` the part of it from
the registration of the group on: what was there then (not with `end`), and what came later. A message of it is *done*
when a step with `ack` was committed on it, or on a marker at or after it that stood for it. This is a fact about the
past, and not a member of the state. A test keeps it beside the state. Then for each group and key, in every state:

- (a) the done messages are the first ones of seq_G(k);
- (b) a record of seq_G(k) in the log is done if and only if `done` says so; and `done` is true of a record from
  before the registration;
- (c) if one of seq_G(k) is not in the log, not done and not h, then there is an m, and it is at or before m; the
  message at m is not done; and each one in the log that is not done is after m, but for one that `pass` has put m on,
  which is at it. Where there is no h, one of seq_G(k) that is not in the log is not done *if and only if* there is an
  m, and it is at or before m, and after c if there is a c;
- (d) h, if it is a record, is in the log or its body is kept; and a body is kept only for an h;
- (e) a record leaves only if everything of its key in the log that is before it has left;
- (f) after each frame with an append the records are together at most `room.bytes`;
- (g) no row is free (Lemma 0).

(a), (b) and (c) are Lemma 2, and the base of everything after it. (d) is that a held message is never lost.

### 1.6 What is not in 0.2.0

The state has the place for it, so that a folder of 0.2.0 stays readable. Each is a rule more, and no rule above
changes:

| Later | What it adds |
|---|---|
| more layouts and pieces | `next` and `retain` go over several pieces; the order of 1.2 is made for it |
| by piece | `by: "piece"`, a row for each piece, and a layout is read when each older one is done, whole |
| a limit of lag, and a drop | a member of `Group`; `refuse` then asks the other groups only |
| a share for each key | a member of `Limits` |
| compaction | `why: "compaction"`, which does not move `start`; what was looked at, for each piece |
| a log that is made again | every record leaves with its markers, `life` + 1, a new `id`, floors at 0 |
| an append of another store, or of a client with numbers | the sender, its incarnation and its number, at the record (`from` in the store's types) |

### 1.7 A part of a frame that is lost

The engine writes a frame whole and before it answers (SA1). The check is there for a store that does not. Its faults
are those of [durable-p5.md](durable-p5.md), section 1, FM1 to FM4: each operation of each commit that was ever
submitted can be applied at any time after it, also after an answer and after a restart, in any order, more than once,
or never; and any answer can come back. What the store does not do is to make up a content, or to take away what no
commit takes away (FM3, SA3). For the instances this is P5. Here it is for the logs, and for an instance and its logs
together.

**What is on record for it.** Beside the records, rows, kept bodies, groups and pieces, a log has

- a row for each of its *last two frames*, with the count and the commit id in its **name**;
- for each *instance* that ever changed it, a row with the last frame of it: count and commit id;
- its *sum*: the sum, modulo 2^256, of SHA-256 over the name and the content of everything above. The one who commits
  computes it (`partOf`), and not the store.

And the state record of an instance names, for each log that it ever changed, its last frame there: count and commit
id. It has them again in each commit, also in those that change no log.

**What is asked.** A *pass* of a log: what is there has the sum that is on record. In a run, its count and its commit
id are also those that the run expects, which are those of its own last frame on the log, or those of its opening. A
pass of an instance is that of P5. A pass of an instance *and* a log: both, and the two name the same last frame of
this instance in this log, or neither names one. An opening asks it of every instance and every log. A step asks it,
before its commit and again before it answers, of its instance and of each log that it changes. An append from outside
asks it of its log before it is computed, and so does every other change of a log. (In the code: `doubts` and
`Logs.open` of `log/reader.ts`. The host asks at the opening before it changes a log.)

**SH (the assumption).** Two contents of a log that are not the same do not have the same sum. It rests on this: a
fault does not depend on the hashes. Then a content that is not the right one has the right sum with a probability of
2^-256, at each check. PO2 had no assumption of this kind until now: it compares keys, and no hash collision is an
assumption of it (5.6 of [durable-proof.md](durable-proof.md)). It is not a defence against somebody who writes to the
folder on purpose. There is none (SA3), and for a sum, other than for a single hash, such contents can be computed.

**Two rules on what one commit may change.** A commit without an instance changes *one* log. A commit with an instance
changes this one and any logs.

**Lemma S.** Under FM1 to FM4, NU and SH, for any number of faulty commits and of crashes:

- (a) a log that passes has the content that a chain of correct commits leaves: each computed from the one before it;
- (b) the chain of a later pass goes on from that of an earlier one: nothing that a pass has seen is lost afterwards;
- (c) when an instance and a log pass together, a commit that changed both is in the chain of both, or of neither.

*Proof.* Write r(π) for the commit whose content a log has at a pass π, and p(c) for the one that c was computed from.
It is a tree, and a ⪯ b says that a is b or before it.

(a) The sum on record was written by some commit c, which computed it from a content that had passed, with its own
changes. By SH what is there is the content that c meant. By induction on the submissions, that is what correct
commits leave. The row of c's frame is in this content, with c in its name, so there is one such c: r(π) is well
defined.

(b) For passes π before κ, by induction on the time of κ, and for one κ from the latest π to the earliest. Let a =
r(π). At π the row of a's frame is there, and only a writes one of this name. Who takes it away? A commit d with
p(p(d)) = a, since each commit keeps the row of the one before it. Let b = p(d). d was computed from a pass ρ with
r(ρ) = b.

- If the row is there at κ, it is in the content of r(κ). So r(κ) is a, or one with p(r(κ)) = a.
- If it is not, such a d took it away between π and κ. The pass ρ is before κ. It is not before π: then, by the
  induction on the later pass, b ⪯ a, and b is after a. So ρ is between π and κ, and b ⪯ r(κ) by the second
  induction. With a ⪯ b that is a ⪯ r(κ).

(c) Let x and L pass together at κ. x's state names the last commit in its chain that changed L, by the induction of
(a); L's row for x names the last commit in the chain of L that came from x. They are one commit b, or there is none.
If there is none, no commit that changed both is in either chain. Otherwise b was computed from a pass of x and L
together, which was before κ. By induction on the submissions, the commits of x on L are the same ones in the chain of
p(b) in x and in that of p(b) in L. With b they still are. After b there is none in either chain. ∎

**What follows.** A commit whose answer went out had passed first, as the last one of its instance and of its logs. By
(b) and by P5 (b) it is in the chain of each at every later pass. By (c) a step is never in a state and not in its
log, at a pass. So a store that did only a part of a frame is told, at the latest by the next opening, or it has
completed the frame by then.

**Why each part is there.** The search of `sum.mjs` has one instance and one log, with every order of up to 5 commits
in 3 runs, and 4 in 5 runs (40,365 states that pass). `sum2.mjs` has one instance and two logs, and two instances and
one log, with up to 4 commits in 3 runs (40,066 and 39,718), and two of each with 3 commits (2,758). Nothing was
found. Each of these finds its case:

| Without it | What passes |
|---|---|
| the row of the instance has its version and not the commit id | run 1 submits a step on x and L, and is killed with nothing applied; run 2 the same on the same state; then the store applies x's part of one and L's part of the other |
| the log's row is compared with x's commit *records*, and its state names nothing | the same, when L's part of an old step comes after x has made two commits of its own: its record is gone by then |
| the row of a frame has the count alone in its name | a late frame of the same count writes over the row that gives it away: an append from outside that was answered is lost |
| the run expects the count alone | its answered append is another one |
| one frame has a row, and not two | an older frame comes over a newer one that had passed (as without D1 in P5) |
| only the first log is named in the state | of (x, L1, L2), x and L1 without L2 |
| a commit from outside may change two logs | one of them without the other: no state names them |

**What it costs.** Three small rows more in each frame, and a SHA-256 for each thing that the frame writes or takes
away. The rows for the instances are as many as the store has instances that ever changed the log. And a breach names
the log, not the group or the key.

**What it does not say.** Nothing of a store that goes back to an older state of its own, whole: no check within the
store can see that (5.7 there). That is what the identity that the host keeps outside is for (section 7 of
0.4-log.md). The clock on record is outside the sums. If it is an older one, a wait gets up to 15 minutes more, and
never less. But the store then has to begin with the largest time that it finds, in the clock *and* in the records, or
the times in a log would go back.

## 2. What is taken as given

| Name | What it says | Where |
|---|---|---|
| SA1 | a commit that is answered `ok` applied its whole frame, and one that is answered `conflict` applied nothing | 2.4 of [durable-proof.md](durable-proof.md); for VIZ's engine, 6.7 there |
| SA2 | a commit applies only on the version of the instance that it names, *and, new here, only on the count `seen` that it names of each log* | 2.4 there |
| SA2g | after a newer run took the store, no commit of an older one applies | [durable-op6.md](durable-op6.md), 3.2 |
| SA3, SA4 | what was accepted is there unchanged, also after a crash; a read is a snapshot, of a log too | 2.4 of durable-proof.md |
| NU | no two runs have the same nonce | 5.6 there |
| SH | the hash of a wrong content is not the right one | 1.7 |
| OI, one instance for a key | for each group there is one function from keys to instances, the same as long as the group is there, and a message of k is given to the instance of k alone | see below |
| the clock | the store takes no commit whose time is before the last one on record. The clock for durations never goes back, and goes as the real time does while the machine is awake | `src/runtime/store/logs.ts`; the operating system |
| PO1 | Theorem 1 of durable-proof.md, 4.3, with its environment, *for the ports that have no log* | 4 there |

SA1 and SA2 are not only assumed: a log or an instance for which they did not hold is found at its next check (1.7).

*Who sees to OI.* The runtime, and no host: the rows of a group are not those of one instance, so this has to be said.
A component that is `per` key has each port that it provides keyed by the type of its instances, or it does not pass
the typechecker; so the key of a message is the name of its instance, and two instances have two keys: the runtime
makes no step of an instance whose key is another's. Any other component reads a log as *one* instance, with a name
that the runtime gives: it is no option of the host, and the same in each run. (Without a log, a component that is not
`per` key can be run under several names. The others read no log then.) A group goes with one set of instances
(`set`), so new instances begin with a group of their own. Lemma 2 does not rest on OI: there the rule asks. Theorems
1 and 3 do.

*The model* is the step function that `viz check` explores (`Semantics.step`). A *durable state* is what the store has
after some of its frames; a crash leaves one. Whatever is done between two frames is in no durable state.

## 3. The order of a key, and what is done

**Lemma 1 (the order of a key).** The records of a key are in the order of their appends, and no two have the same
position. *Proof.* The store gives an append the `end` of its piece and puts it one up, in the same frame, and no
change puts `end` down. So in a piece the offsets are 0, 1, 2, ... in the order of the frames, and in one frame in the
order of its changes. A key is in one piece. ∎ (With more layouts: in one layout a key stays in its piece. In two, the
later record has the larger layout, since the older one takes no appends once the newer one is there.)

**Lemma 2 (a row is enough).** Call a message of seq_G(k) *open* if it is not done. In every durable state (a), (b)
and (c) of 1.5 hold, and

- (i) where there is a c, one of seq_G(k) is done if and only if it is at or before c. Where there is an m, and
  neither a c nor an h, none of them is done;
- (h) if h is a record, it is the first open message. If h is a marker, there is an m, and h is open and at or before
  m.

*Proof.* By induction on the frames. The last sentence of (c), for a message s that is not in the log, where there is
no h, follows from (i) and the rest of (c). If s is open, there is an m, at it or after it, and s is not at or before
c. If there is an m, and s is after c, or there is no c, then s is open by (i).

*What was read is still so at the commit.* A step of the instance x on k reads `next`. Let its commit come some frames
later, and let it apply. By SA2 and SA2g no other step of x was committed in between. By point 1 of `step`, what it
ends is not done, and no other instance holds anything of k. By 1.3 and 1.4 only a step makes a message done, changes
h, or takes an m away, and what is done stays so. New messages came at the end only. Therefore, at the commit: *If the
step was given h,* it is still h: only x ends what it holds, or changes it. *If it was given a record r,* all before r
was done and is, and r is not; so r is still the first open message. There is no h: none of another instance, and none
of x, which had none. So point 1 could tell by (b) and (c), also if r is not in the log any more. If r left, there is
an m at it or after it: it got one then, and only an `Ack` at or after m takes that away, with which r would be done.
*If it was given a marker at r,* there is an m at r or after it, for the same reason, and each open message up to r is
not in the log, but for one that `pass` has put the marker on.

*So two steps never end one message,* whoever made them: the second one is `stale`. Without point 1 it would put c
where it is, and be committed: one message, two steps, each with its appends (control). The same comes of a first
marker without its c. Give k0 to x and y, let x commit its `Ack`, and let k0 leave: the cursor is free and goes. Then
k1 is sent, and leaves before anyone is given it. With m alone the row is the one that it would be if k0 had left
while it was open, and the `Ack` of y on k0 is committed too (control). And an `Ack` of y would be taken for what x
holds by then, so that the state of x says for ever that the broker keeps a message which no row has (control). With
OI there are no two instances that are given k, and no `stale` comes. So the runtime takes one for what it is, a
premise that does not hold, as it takes a version of an instance that is not the one that it left there: the step is
not committed, the instance makes none any more in this run, and the host is told (a breach). Nothing was changed: a
client or a publisher gets the answer that it gets from an instance that stands still and asks again, a timer stays
due, and the record is done or is held by the other one.

*A step with `ack`,* on a message at r. Done are now, besides what was, the message; or, for a marker, each open
message up to r. So (a) holds. c is at r. What is up to r is done by the lines above, and what is after r was not done
and is not: (i), and with it (b). If m is at or before r it goes, and every open message that is not in the log was at
or before m, so there is none left. If m is after r it stays, and the message at it is open: (c). h is gone.

*A step with `again` or `open`.* Nothing becomes done. h is what was read, so (h) holds by the lines above, and (c)
leaves h out. (With an h no c is needed: until the `Ack` of h every step of another instance is `stale`, and that
`Ack` sets c.) If the record of h left in the meantime, m may be at it, which (c) allows. It stands for h alone then,
and goes with the `Ack` of h: nothing that the component has had is told as missing.

*A record e leaves.* By 1.5 (e), which is Lemma 3 (a), everything of its key that was before it in the log has left.
For a group that has done e nothing changes. For one that holds it as a record, its body is kept; (c) leaves it out.
Else e is open, and m goes to it. It stands then for all up to e that are open and not in the log. What the log still
has of k is after e (Lemma 1), so what is open there is after m. For (i): nothing becomes done, so it stays true of a
row that had a c, and of one that had an m and nothing else; and of one with an h and no c it says nothing. A row that
had neither m nor c nor h gets a c. By (c) every open message of k was in the log, and e was the first one of k there.
So all before e is done, and by (a) none from e on: a c just before e says that. With e at 0 there is nothing before
it, and none is done.

*An append* is at the end of its key (Lemma 1), and not done. c and m are before it, and so is every floor, since none
is above `end`. *A floor* is raised to the first record in the log that is not done, by (b), or less far: all that is
below it in the log is done. *A cursor that goes* was free: no record of k in the log is at or before it and not below
the floor. So (b) says the same of each record without it. And (i) says nothing of a row that is gone; one with an m
is not free, and keeps its c.

*A registration.* No row, and nothing is done. With `end` the floor is above all that is there, and seq_G(k) has
nothing of it. Else the floor is 0, and all that is there is open and in the log. *`pass`* puts m on the first open
message, when there is no h and no m. By (c) every open message is in the log then, and the others are after it. As
for a record that leaves, all before that one is done and none from it on, so (i) holds with the new c. *A removed
group* has no claims. *Other limits, another type, another identity, a crash* change no row, no record and no floor. ∎

**What follows.** As long as the group is there, `next` names the first open message of k, or what stands for it, and
nothing if there is none. So no message comes as a new one after its `Ack`, none is passed over in silence, and no
marker comes for messages that are all done. A run that begins after a crash reads the same rows and floors, so it
names the same. A floor never passes a message in the log that is not done, and never goes back (L3 of 0.4-log.md,
3.1).

## 4. What leaves

**Lemma 3.** (a) A record leaves only if everything of its key that was before it in the log has left. (b) For each
group and key, the component is given the held message, then the marker, then the first record that is left: never a
later message of the key before the marker, and never a marker for a message that it is given too. (c) What it holds
does not get lost.

*Proof.* (a) Age, and room with `oldest`, take the first record of the piece. Room with `refuse` takes the first
record that every group has done. Let e be that one, with the key k, and let e' be before it in the log, with the same
key. A group has e done. If e is from before its registration, so is e', and it is done by (b) of Lemma 2. Else e' is
from before the registration, or it is a message of seq_G(k) before e, and done by (a) of Lemma 2. So every group has
e' done, and e was not the first. In one frame this holds for each record that leaves, one after the other. (b) is
`next` with (c) of Lemma 2. A marker stands for messages that are not in the log, and for the one that `pass` put it
on, which is done when the marker is. (c) The body is kept in the frame in which the record leaves, or in that of the
step that holds it (points 5 and 6 of 1.4). A kept body goes only with the `Ack`. ∎

So room with `refuse` takes nothing that somebody still has to read; and with no group on the log it takes nothing.

*How these are found.* Not by a walk through the whole log, but the answer is that of such a walk (point 4 of 1.4). Let
G be the group with the lowest floor f. Below f every group has done every record, by (b) of Lemma 2: each one there
can leave, and none is in the way. At f or after it, what every group has done is done by G, so its key has a cursor in
G, on record or from this step. From any offset on, what every group has done of a key is the first of what is there,
by (a) of Lemma 2: the first one that somebody has not done ends the key. So the walk may end anywhere at or after f
and go on by these keys, in the order of the offsets. What leaves changes no row, since every group has done it; so the
first record that is in the way is found from f on, before or after.

**Lemma 3a (an age is not cut short).** Let the reader keep RD7. Call the store *open* at a moment if the `next` of the
last time on record is not past, or if a later clock, for which the disk had no room, would still say so (1.4). Then (a)
the time of a store never goes back. (b) A closing never makes `due` less, and makes it more by its own length at most;
and of two waits of one length the earlier one is over first. (c) When a wait is over, the store was open all the time
since it began, for its whole length; or, after the last closing that began before the wait was over, the store was open
for as long as the wait had left at that closing, or for 15 minutes.

*Proof.* (a) Within a run it is the larger of two clocks, of which one never goes back; a run begins at or after the
last time on record; and the store takes none that is before that. (b) A closing takes d to f(d): d itself up to
`shut`, and after it the larger of d and `open` + min(d - `shut`, 15 minutes). So f(d) >= d, and f(d) <= d + `open` -
`shut`. And f does not go down, since up to `shut` it is at most `shut`, and after it above `shut`. One that begins
after a closing is not put off by it: its d is above `open`, and that of an earlier one of the same length, d0, goes
to d0 or to at most `open` plus what it had left, which is no more than the length. (c) Let C be the last closing with
`shut` at or after the begin of the wait and before its d. If there is none, no closing begins between its begin and
its end. So at each moment between the two the store was open, since otherwise the run, or the next one, has a closing
there. If there is C, the wait ends at or after `open` + min(d - `shut`, 15 minutes), and the same holds from `open`
on. (One that the store has forgotten puts off nothing that is still to come: 0.4-log.md, 4.4.) ∎

So a clock that is put on, and a machine that slept, are for a wait what a closed store is. Lemma 3 does not change:
it holds for any `due`, since `retain` takes the first record of the piece as long as that one is over, and stops at
the first one that is not. *What this leaves open:* a store that was closed for ten days has lost that time, and a
clock that was put on by mistake has not. But the rule cannot tell one from the other, so a record that had five days
left has 15 minutes after either (OL-20 of 0.4-log.md). It is told twice: by `log_clock`, before anything leaves, and
by the markers. And "open" is the store's own word: at each stop it can be wrong by one `beat`, which is a quarter of
the shortest wait at most.

## 5. Theorem 1: the native log is the broker of the model

### 5.1 What the reader in the runtime does for it

The port p reads a log, its contract is *closed* (the client sends at the start alone, the component never sends
there, and each `Ack` leads to the start or to an end: [f9-redelivery-proof.md](f9-redelivery-proof.md), 4.3), and it
keeps G1 to G6 of 0.4-log.md, 2.1.

- **RD1.** It hands over `next(k)` to the instance of k, and only if p has a place for it (`max`), no step on k runs,
  and each value with a window is in it now.
- **RD2.** The step is the step function's own: what is held is sent with `redeliver`, anything else with `env_send`,
  and then delivered.
- **RD3.** After *any* step of the component, and before its commit, each answer that it sent on p is taken from the
  queue with `env_receive`, in order. The state that is committed is the one after that. So an answer to a log is
  never an entry of the outbox.
- **RD4.** `end` is read from that state, and not from the contract a second time: no message is kept any more: `ack`.
  The component is in the conversation: `open`. Else `again`, from now plus the wait of the binding. The commit has a
  row for the key that the step was given, and for each other one whose `end` is not what it was. Each row names the
  instance, and the set that it belongs to.

### 5.2 The statement

**Theorem 1.** Take a finite execution of the durable runtime with its logs in the same store, under section 2, with
crashes and takeovers at any point, and with any appends, records that leave, floors, registrations, groups that are
removed, and limits. Up to the first breach, what is observed of an instance is what a run of the model shows. On p
that run has no `loss`, `dup` or `reorder`, and the time of no delivery ends in it (rules 9 to 11 of
f9-redelivery-proof.md, section 1). So no step violates what `viz check` has proved.

### 5.3 The proof

It is that of durable-proof.md, 4.6, with more cases. To its model state α(K) the ports with a log add this. On p
nothing is on its way, in either direction. For each key k:

| The row | What the broker of the model keeps | The component |
|---|---|---|
| no h | nothing | is not in the conversation k |
| h without `again` | the message of h | is in it |
| h with `again` | the message of h | is not in it |

On a port that appends nothing is on its way either (W1; 8.1). At the start there is no h, and no conversation. By OI
each row of k speaks of one instance, and h names it. *The table is asked as long as the group is there.* What the
broker of the model keeps is what the state of the instance says, with a row or without.

**A step that is given `next(k)`.** If it is *held*: the broker keeps it, nothing is on its way, p has a place (RD1),
and there is no `dead_letter` (G3). So rule 2 allows `redeliver`, at no cost. It is the same message: a record does
not change, and a body that is kept is that of its record. And it has no value with a window, since a contract with
such a value has no end without an `Ack` (G6). If it is *a record*: the broker keeps nothing, and the client is at the
start (Lemma P there). Every message of the log's type is one that the contract takes at the start, with each of its
values: the binding has asked that, and each append was compared with the type. A value with a window is in it (RD1),
and the window counts from the delivery. So rule 1 allows the send. If it is *a marker*: `Truncated` has no fields,
and is allowed at the start (G5).

The component is not in the conversation, so it is at the start of the contract, and takes the message. It is not
refused for want of a place. If it has no handler, or the step breaks a property, that is the same violation in the
model.

**What any step sent on p,** for k or for another conversation that it is in, is then on its way in the model. The run
takes it at once, in order, with no time in between, as RD3 does: an `Ack` by rule 4, a `Nack` by rule 5, and any
other answer moves the client's place only. After an `Ack` the component has nothing more to send in that conversation
in this step, since it is at the start or at an end. So nothing is left on its way, and nothing is stale. RD4 reads
the row of the table off this state, and it is in the frame that has the state.

**A contract timeout** of the component ends its part of the conversation. The broker is not told, and keeps the
message: `again`.

**A group is removed.** Its rows go, and with them the table for p. The state of each of its instances stays as it is,
with the messages that the broker of the model keeps, and the run has no action for the removal. From then on that
broker sends nothing: it may send a kept message again, and a client may send a new one, and neither has to. What an
instance still does on p is a step of the model as above: a step that was given a message before the removal and is
committed after it, or a timer whose handler sends the `Ack` of a message that is open since then. RD3 takes the
answer. The row of RD4 has no group any more, and is dropped (point 1 of `step`), and the rest of the step is
committed. So a removal ends what is given, and no step of an instance. (Without that, such a step could never be
committed, and its timer would be due for ever: control.)

**Every other frame** (an append from outside or of another instance, what leaves, a floor, a marker, a registration,
limits) changes neither the state of the instance, nor an h (1.3, 1.4), nor the message that h stands for. So the
state of the model is the same, and the run has no action for it. **A crash** or a takeover leaves a durable state,
and what was computed for a commit that did not apply is in none. **A commit that is not applied** (`conflict`,
`full`, `stale`) changes nothing. After `conflict` the rule is asked again, and not the component.

The rest is durable-proof.md, 4.6. Of its environment nothing is needed for p: there is no network, no peer and no
copy on it. And the sentence there which says that the step of the broker's ledger is argued and tested, and not
proved, does not touch p: what it speaks of is an answer that is on its way. ∎

**Why the late `Ack` does not come up.** In the model, and before a broker of somebody else, an `Ack` of a later step
can be overtaken: the time of the delivery ends, the message is sent again, and the `Ack` is taken after all, or is
not. Each of these runs has a moment in which the `Ack` is on its way and the message is still kept. Here the `Ack`,
and what it does to the row, are in one frame with the step that sends it. So no durable state has such a moment, and
no other step sees one. Nothing else is used: not that answers come in time (A11), not rule R3 of section 9, and
nothing of what f9-redelivery-proof.md says of a `Nack`.

### 5.4 Nothing is missing, and nothing comes twice

**Theorem 1, second half.** In the same run, look at what the broker sends as *new* under k, and at the position at
which each was read, as long as the group is there.

- (a) The positions go up. So each record is new once at most, and never after its `Ack`.
- (b) Each message of seq_G(k) up to the last one that is done was given to the component and had its `Ack`; or it
  left, or its window was over for good, before the component had it, and a `Truncated` that stands for it had its
  `Ack`, before any later message of k was given.

*Proof.* (a) After an `Ack` at r, c is at r. What is new next is a record that is not done, so after r by (b) of Lemma
2; or a marker, and one that is still there after that `Ack` is after r. (b) By (a) of Lemma 2 the done ones are the
first ones. Each became done by its own `Ack`, or by that of a marker at or after it; and by (c) and Lemma 3 a marker
stands for what had left, or for the one of `pass`. That it comes first is Lemma 3 (b). ∎

Two things that this does not say. A handler can run more than once for one message: after a `Nack`, and after a crash
before the commit. And two `Truncated` can come with nothing in between, each with its `Ack`: the marker moved on while
the component had the first one. They stand for different messages: the second one for those after the place of the
first. So no message is told in two of them.

### 5.5 What was run

`port.mts` runs the rules of the code beside the step function, with the most general component, which in each step
sends any messages that its protocol allows. It has 2,104 small contracts, with up to three transitions (timeouts of
either side among them) and some with four, and runs the 240 of them that are closed. Each step of the run has to be
an action that the model allows at no cost, and after each the table of 5.3 is compared. Between the read and the
commit a client may append, and a record leave. With 3 records, and 2 keys on one place: 223,368 steps, nothing found.
Controls: the answers wait in the queue; a timeout is no end; any end is an `Ack`.

That program has a reader of its own. `test/log-reader.ts`, in its part `port`, asks the same of the reader and the
runtime as they are, with the same 240 contracts. Each of these was run to its end, and nothing found: 3 records of
one key (22,041 steps), 3 records over 2 keys on one place (224,876), and on two places (312,732; `--size 3,2,2`, 17
minutes). The tests run a smaller size. What a run with more keys, other ports, time and crashes does is asked in
runs, and not for every one: each step of the two executors is beside the model in `viz run`, and the other way round.

## 6. Theorem 2: it goes on

Theorem 1 holds of a reader that does nothing. What is asked of this one:

- **RD5.** Each key for which `next` names something, and p has a place, gets its turn after a finite number of
  others. A time after which something is to be done (`again`, the begin or the end of a window) is asked for again
  when it has come. And where `next` names something else by then, that has its turn at once: the marker that stands for
  a message waits neither for the window of that message, nor for the room that the step on it needed.
- **RD6.** A step ends; and one that found no room is made again when its logs have it (8.2). Meanwhile it holds back
  two kinds of steps and no other. One that appends to a log for which it waits goes behind it. And one that would
  *keep* a place of p, since the component goes on working on what it was given, waits while fewer places would be left
  than there are steps of p that wait for room since before it. Each of those needs a place when its turn comes. Those
  that the *disk* had no room for wait in the same line, and have their tries in the order that is given below.
  *Who has a step that is refused when its turn comes?* The one who would have it without the wait. A message of the log
  is the reader's: nothing of its step was kept, so `next` names it again, after the pause of its port. A request was
  answered `deferred`, and its sender has it. The step of a timer, or of a contract's timeout, was fired by a host that
  holds it no more. Where that host would fire it again he is given it again (rule O, durable-proof.md 3.9), as a timer
  that is due: after an error of the store or of the clock, and after a value of `fresh` that the instance holds
  (`runtime.new_not_fresh`). After any other refusal he is told, and the next start gives it, as without the wait
  (B24 of f9-redelivery-proof.md, 9.12). And a turn that an error cuts before the step was made leaves it in the line.

**Theorem 2.** (a) If the component ends with an `Ack` whatever it is given of k, then each message of seq_G(k) is
done at last. (b) Nothing of another key can prevent that: it costs a turn, a place of `max`, or room in a log. (c)
When nothing is left to do until a client sends something new, the state of the instance is one that `viz check` has
judged as such a state: with its open obligations, and as a deadlock if it is one.

*Proof.* (a) Suppose not, and let s be the first message that stays open. By Lemma 2 `next` names h, or a marker, or
s. h is s, or a marker at or after s. A marker m is at or after s: if s is not in the log, by (c); and if it is, then
only the one of `pass` is there, which is at the first open message. In each case what is named is given (RD5, RD6),
and its `Ack` makes s done. (b) `next` reads the row of k, the floor, and the records of k: nothing else. Let the step
of another key wait for room. If the step of k appends to none of its logs and ends what it was given, it is made. If it
appends there, it is behind a finite number of steps (8.2). If it would keep a place, it waits for one, as where the
other key had it. Each place that such a step is held back for is one that an older one will need, so these are a finite
number too. And a step whose turn has come at its logs finds its place: those that came after it left it there. Only
older ones can have taken it, and then k waits for a place as the first of all that come from then on. (c) Nothing
is left to do on p, so there is no h with `again`, and no key has something for which there is a place. In the model
nothing is on its way. What can still happen there is a client's new message, a fault, or that the broker sends a kept
message again, which it may do and need not. That is what the model calls a state at rest. ∎

*The floor.* Nothing above waits for it, and a floor that is behind holds no room, since room asks `done`. After an
opening, and after a frame in which it did not come as far as it could, the reader asks for `floor` in turns of its
own between the steps. That ends: each frame passes 256 records, or comes to the first one that is not done.

*The steps that wait for a full disk.* A log says when it has room again. The disk does not: somebody has to try. All
of these steps wait for the same disk, so the reader does it for all of them together, and not each of them for itself.

- *Who is in this line:* each step that the disk had no room for, where it stood in the line of RD6. And each step on a
  message of a log that comes to its commit while others wait here, also one that waited for room in a log until then.
  The disk is not asked for that one. But its handler has run, so what it asks for is known as of the others. A timer
  tries at once when it is due, and is in the line only if there was no room. A step on a message of another port is
  never in it: it tries at once, and whoever sent the message is told.
- *And what a hand-over to a peer has to write,* which is no step: that the peer has answered, or that a copy goes out
  (durable-proof.md 3.9, "A full disk"). It tries at once as the answer comes, and then waits here, with one place for
  each queue of an instance. Each component of the folder has this one line, also one that has no log of its own.
- *Who tries:* they do so in rounds. First the smallest, if it asks for less than each one that is older, and as long
  as it finds room the next such one at once. Then the oldest, and as long as it finds room the next one at once. Where
  the oldest finds none, the next round begins a second later. Once a round has lasted a second, nobody goes before the
  oldest any more. A step is as large as what its commit writes, in blocks of 4 KB.

(a) *The disk is asked in vain at most twice in a second,* however many wait. In a round that is once for the smallest,
since none goes first after that, and once for the oldest, with which the round ends. (Timers that become due, messages
of other ports and the answers of peers ask once each, as they come.) (b) *No step on a message goes before an older
one that asks for no more.* Who has a turn is the oldest, or asks for less than each that is older; and who comes later
goes into the line. (c) *Each has its try, and no pause comes between two that find room.* The oldest has one in each
round, a second after its begin at the latest, however many smaller ones come. So once there is room for all, the last
one is made after a second and the time that the steps themselves take. Where the disk is full again at the third of
them, that one is the oldest by then: the next round begins a second later, and with it, or with a smaller one. (d)
*None waits for room that it does not need:* in each round a small one comes before the large one that is older,
whatever that asks for. It does, since a write that finds no room uses up what there is: what was written of it stays
until the store writes its files anew.

*What a step asks for is an estimate,* since its handler is run anew at each try, and can ask for something else then.
Nothing but the order of the tries rests on it. (b) and (d) speak of what each asked for the last time. (a) and (c) hold
whatever the sizes are: where the smallest finds no room, the oldest still tries.

*No step of a component makes room on the disk.* What brings no body and has a record leave is written while nothing
else is. But by a step a record leaves only to make room for what it appends there (3. and 4. of `step`), and that is a
body. So none of these steps could find room where the others find none, unless it is smaller. What makes room are turns
of the reader (1.4), which wait for no step. Should a rule ever let a record leave by a step that appends nothing there,
that step needs a try of its own; the tests ask it of every commit that they see.

*An answer of a peer has no rule of its own.* While it is not written the next message of its queue waits, so it is
tempting to let each of them go first. But then a stream of answers would keep the oldest step from its try; and if the
steps went first, they would keep the answers. In the one line each has its bound, (c). And by (d) an answer goes first
where that costs nobody: it brings no body, so mostly it is the smallest.

*The marker for a message whose window is over* (`pass`) is a frame without a step. Each of many keys can need one. So
where the disk has no room for one of them, none is asked for in the next second.

*With (c) read with care:* "ends whatever it is given" is more than `respond` proves. See 8.2.

## 7. Theorem 3: consume, transform and produce in one commit

**Theorem 3.** Let an instance x read the log A with p, and append to logs B1, ..., Bn, of which A may be one; all in
one store. In every durable state, with crashes and takeovers at any point:

1. the state of x is one that a run of the model reaches, in which the messages of p with the key k are the first part
   of seq_G(k), in order, where a `Truncated` may stand for a part. Each but at most the last has its `Ack`, in
   exactly one committed step;
2. for each log B and key j, the records of j that x ever appended to B are exactly the sends with the key j, on ports
   bound to B, of the committed steps of x: in the order of the commits, within one in that of the sends, each once;
3. nobody is given a record of a step that is not durable.

*Proof.* By induction on the frames. *A step of x.* One frame has its new state, its commit record, its outbox, the
rows and the appends. By SA1 all of it is there or nothing. By SA2 and SA2g it applies only on the version that it
read, and from the present run; so each version of x has one next step. The appends and the rows were computed on the
state of the logs on which they apply, since each log is compared by its count. With another count nothing applies,
and the rule is asked again with the same step: what the component did stays the same. So 1 is Theorem 1 with its
second half: by OI each message of k is given to x, and "in exactly one" is Lemma 2, by which a message that is done
has no second step that ends it. For 2: the appends of the frame are the sends of the step, in order; they come after
all earlier ones of their piece (Lemma 1); and no other frame has them. *Any other frame* changes neither the state of
x nor what x appended, but for records that leave; "ever appended" counts those too. *A crash* leaves the state after
some frame. If a commit that had no answer is in it, its row says that the message is done. If not, neither the state
nor an append of it is there, and `next` names the same message. A commit that is answered `fenced` is one or the
other, and the old run does not know which: it stops. *3.* What readers see is the index, and it changes when the
frame is durable (6.4 of durable-proof.md). ∎

*What it does not say.* A call of an external in a step that did not commit was made, and is made again. A step with a
`Nack` is a committed step too: what it appended is in the log, and is there again after the next try.

*Three things come later, and need a word here then.* With several commits under one `fdatasync` (S9 of 0.4-log.md),
point 3 is a rule for the readers, and 1.7 needs more rows. With a log in another store, point 2 is Lemma 7. With a
commit of two instances, "the version of x" is that of each.

## 8. What a component appends, and room

### 8.1 Lemma W: an append is taken in the step that sends it

W1 (0.4-log.md, 2.1) is a rule of the model: on a port q with `log` that the component requires, a message that it
sends is in no queue, and a conversation that is back at the start, or at an end, is over in the send itself. This
says what it leaves out. Let N be the program with today's port for q, with three changes: its queue has no limit; an
end of the contract is its start; and `max` counts the conversations of q that are in neither.

**Lemma W.** For each run of N there is a run with W1 with the same steps of the component, the same events and the
same violation at its end, and the other way round. And each state at rest of the one is one of the other.

*Proof.* From a state s of N make φ(s): what is on its way on q is taken out, the peer's place is put where the
component's is, and a conversation that is over goes. *A step of the component* does the same in s and in φ(s), and
leads to states that φ takes to each other. A handler reads variables and the time, and no queue and no conversation.
What is asked of a send is the component's place in the conversation, where none is the start, as over is; and the
number for `max`. Both are the same. *The peer takes a message:* φ(s) stays, and there is no event. It can do nothing
else. Its contract has no message of its own, no timeout and no clause, and `loss`, `dup` and `reorder` leave q out
(W2). *Any other action* does not touch q. So each run of N is one with W1. The other way round, let the peer take
each message right after the step that sends it. *At rest:* N is not at rest while a message is on its way on q; once
all are taken, s is φ(s). ∎

(A value that only a message on its way had, or a conversation that is over, is forgotten earlier with W1. Nothing in
the state could tell it from a new one.)

*So W1 hides three failures of today's port, and nothing else:* `queue_full` on q; `too_many_conversations` for those
that are over and wait to be taken, or are back at the start; and `send_outside_protocol` for a message that begins
the next conversation of a key in the step in which the last one came to an end. Sent in two steps, the third is right
today. So a program that is `proved` with W1 has on today's port no failure but these.

What the log then *has* is not said here. In the same store it is Theorem 3, in another one Lemma 7, and with a log of
somebody else what its adapter does (`append_taken`). The gate is `test/log-port.ts`: each of its programs on today's
port and with W1, the whole graph.

### 8.2 Lemma 5: nobody waits for ever for room

Draw an edge from each component to each log with `refuse` that it appends to; from each such log to each component
that reads it; and from each component to the peer of each of its `requires` ports that it asks.

**Lemma 5.** Let this hold:

- (a) the graph has no circle, and has every component that reads such a log, or answers such a request;
- (b) every group on record at such a log is served;
- (c) each component ends what it is given, as long as its own waits end: each message of a log with an `Ack`,
  `Truncated` too, and each request with an answer;
- (d) of the steps and appends that wait for a log, the one that has waited longest goes first at *every* log that it
  waits for, and nothing else is appended there before it;
- (e) each step fits into its logs when they are empty;
- (f) each message that comes to a component by a port, and not from a log, is taken at one of its tries: a request,
  and an answer just as well, also that of a service outside the host.

Then every wait for room, and for an answer, ends.

*Proof.* Without a circle the components have an order in which each edge, and each path, goes down. Go through it from
below. Let C wait, and let every wait of those below it end. *For an answer* of C': it takes the request (f). It is
below C, so by (c) it answers then. And C takes the answer (f). *For room* in some logs: everybody who reads one is
below C. Take the step that has waited longest. By (d) nothing more comes into its logs. What they have is given to
their groups (Theorem 2 (a), with (b) and (c)), and done at last; what is done stays so, and may leave. So from some
time on all of it may leave, and by (e) the step fits, however often its handler asked for more than the time before.
Then the next one has waited longest. Those that were before the step of C are a finite number. An append from outside
that waits in the same row is a step too. ∎

*Who sees to it.* (a) and (e): the binding refuses. A peer that it does not know is not in the graph, and for an
address that is put there after the start (a) is told (`log_circle`) and not enforced. (d): the reader, for each step
and append that waits in it. These are the steps on a message of a log, those of a timer or of a timeout, and an append
from outside that says that it waits. *(f) holds by itself only where no step on such a message appends to such a log:*
then none is turned away for want of room. Where some step does, (f) is an assumption, and nobody sees to it: see
below. (The other reasons to turn such a message away, those of 6.7 in durable-l0.md among them, have nothing to do
with the room of a log.) *(b) and (c) are duties of the one who runs the store, and nobody enforces them.* When they
are not kept a notice says so, and no more than that: `log_unserved` names a group that nobody serves, at the start,
since a log with `refuse` keeps for it what it has not done; `log_stalled` and `log_lag` name a message that is not
ended, or that waits long for a place of `max`, and a group that falls behind.

*A message that comes by a port does not wait here, whoever sent it.* Where the append of a client finds no room, or
the step on a request or on an answer, whoever sent it is told at once, and may send it again. It has no place in the
row meanwhile, so (d) does not speak of it: another one can take the room each time. That is so for a client, and just
as well between two components of one host. Their messages are sent again until they are taken, but each try is as the
first one, and a third component that appends often enough can take the room before each of them. So it goes for a
request whose step appends. And so it goes for an answer, where the one that asked appends on it, though the peer
itself appends to nothing. In both cases the one that asked does not go on, and what it was given waits with it: that
is what (f) leaves out. (Seen in two runs of 20 seconds each. In one 912 messages of a third component went into the
log, and the request was still not taken; in the other 1,007, and the answer was not.) Among those that send such
messages nobody is promised a turn. What is promised is that they do not go before a step that waits, and that there is
room again. OL-21 of 0.4-log.md has how they get a place; in 0.2.0 they have none, and `log_full` tells of it.

*(c) is more than `respond`.* `after p?M respond p!Ack` is asked in a state at rest. So it says: a component that
comes to rest has sent its `Ack`. One that never does passes: it asks its peer again at each answer, or starts its
timer again each time, and is `proved`. Two small programs show that. `respond p!Ack within D` finds both. Without a
time, whoever binds the component has to know that it comes to rest. This is open (OL-19 of 0.4-log.md); in 0.2.0 the
guide asks for the time.

## 9. A log of somebody else

Here the program between the log and the port is not VIZ's. The word `log on p` is the same, and so is the model. What
it has to do is in `assumes`, in two rows, since two different things rest on it.

### 9.1 `log_in_order`: the verdict rests on it

- **R1.** It gives the next message of a key only after it took the `Ack` of the one before. A message that the
  component has had is kept until then, also when the log has it no more, and comes again with nothing of its key in
  between. So the reader knows over a *restart*, its own or that of the reader before it, which message the component has
  had, and it has the body of it: by then the log may have removed it. Each message fits the contract.
- **R2.** One request of a key at a time, also when another reader takes over (`one_request_per_key`).
- **R3.** An answer counts only for the last delivery of its message that the component has had; one that was rejected or
  deferred is none. Once the component has had the message again, an answer that names an earlier delivery changes
  nothing, and is settled as `lost`. (The runtime rejects each delivery that comes while the component works on the
  message, or after the window of a value in it. A reader that counts those takes each `Ack` of a later step for an
  earlier delivery's, sends the message again, and can do so for ever.)

  VIZ's own reader needs no number for it. While the component has the message, h has no `again`, and `next` (1.4) gives
  nothing of the key, however long it takes and whatever window has ended: no delivery can be behind an answer that is
  still to come. And a hand-over of which nothing is kept, since the step was refused, changes no row: h names what the
  component had, as before. The story "R3" of `test/log-reader-turns.ts` has both.

With them go the other rows that `redeliver` has (section 6 of f9-redelivery-proof.md), `answer_in_time` among them.

*The claim:* each run of a component before such a reader is one of the model with its rules 1 to 11. *The argument.*
A new message comes with nothing kept (R1): rule 1. When a message is sent again, look at what was answered and not
yet taken. By A11 there is no `Ack` among it that was sent in the step of a delivery. For an `Ack` of a later step let
the time of its delivery end (rule 9). Let the broker take the rest in order. Then nothing is on its way, and rule 2
allows the send. By R3 none of these answers does anything later, so nothing more is to be explained. An answer that
names the last delivery is taken by rule 4 or 5. *Where it stands: searched, and not proved.* What the durable runtime
makes of a delivery before such a reader is itself argued and tested (f9-redelivery-proof.md, 9.4), and the argument
here stands on it.

`test/broker-log-reader.ts` has one key, and a component that answers in its step, later, or never. In small logs, up to
189,609 states, each run is one of the model. A reader with one of these rules left out has a run that is not: without R1,
without the message that is kept (the log removes it, and after a restart the next one of its key comes, or `Truncated`),
without A11, and without R3:

```
job 0, and in a later step an Ack for it. The reader's time was over: job 0 again, answered with a Nack.
Job 0 a third time, and in a later step a Nack. Now the reader takes the Ack of the first one: job 1.
```

In the model the `Nack` that came behind that `Ack` says that the `Ack` is not coming any more (rule 11). The same test
drives the runtime in process with that reader, on a log that removes its records, by chance, and looks for the gaps of
9.2 with partitions and several keys.

### 9.2 `log_gap_told`: nothing missing, twice, or stuck

No verdict rests on these. Without them the component is right, and the whole is not.

| | The duty | Without it |
|---|---|---|
| **O1** | the messages of a key in the order of the log, and none passed over; behind one that could not be handed over, nothing later of its key | messages are lost in silence |
| **O2** | after a message that could not be handed over, a `Nack`, a restart, *and a time without an `Ack`*, it goes back to the first one of the key that has none | a job that was not answered never comes again |
| **O3** | it commits an offset only when every message before it has its `Ack` | after a restart a message is skipped |
| **O5** | a key that waits holds back no other key, but for a place of `max` and for room in a log (RD6) | one message stops its whole partition |
| **K** | what had its `Ack` is known, as long as the log can give it again | it comes as a new one, and runs again |
| **the gap** | where messages of a key are missing, `Truncated` is given in their place, once the component has what was before them: one for all that are missing by then, no message in two of them (5.4), and only for messages that it has not had | the component goes on as if nothing were missing |

(An earlier text had an O4: to report a message that left the log while the component had it. A report does not make
that run one of the model. R1 says to keep the message.)

VIZ's own reader has all of these by Lemmas 2 and 3 and Theorem 2; the table in section 5 of 0.4-log.md goes through
them.

## 10. For later

These belong to parts that 0.2.0 refuses (0.4-log.md, 9.2). They are here so that the form of today can be seen to
allow them. Each was searched with the rules of its part (10.2 there), and nothing of it is built.

**Lemma 4 (compaction).** A record is removed, and a later one counts, only below the floor of every registered group.
Let H be the place up to which that was looked at. Then (a) a group is given exactly what it would be given without
any compaction since its registration. (b) A group that begins at the beginning of a log from which only compaction
ever took a record has, at each place at or after the H of its registration, the same last value of each key as with
the whole log. *Proof.* (a) It reads from its floors on, and nothing at or above them was removed. (b) For each key
the last record below H decides. It is there, unless it is a deletion with nothing older left; then the key is absent
in both. What is removed later does not touch what the group has to read, by (a). ∎

**Lemma 6 (a type that grows).** A message is added to the type of the last layout in one frame, if the contract of
every group takes it already. After that the log is one that was opened with the larger type. *Proof.* Each record was
checked against the smaller type, so it is of the larger one, and its message keeps its fields. Each append port has
messages of the smaller type only. Each group takes the larger one: that was asked in the same frame. Nothing else
depends on the type. ∎

**Lemma 7 (an append to another store).** Each run of the store that gives numbers has its own incarnation (by NU),
and an entry of the outbox has one name for ever: that incarnation, and the next number of it for this log. The
entries for one log are sent in the order of the outbox, each request once the last is answered, and the log ends a
request at the first entry that it does not take. It keeps, for each incarnation, the last number that it took; it
appends the next number only, calls one at or below it a copy, and anything else a gap. Each request names the
identity of the log.

Let the log not have been put back. Then, for the sends H of the history that the store has now: each was appended
once, or is in the outbox and was appended at most once; and those that were appended are in the order of H. *Proof.*
*A name is of one message:* only the run between two openings gives numbers of its incarnation, in its commits. A
store that is put back from a copy has old names, and gives new ones under a new incarnation. *For each incarnation
the log took the messages of the numbers up to its last, each once,* since it takes the next number only, and does not
forget which that is. An entry left the outbox when its number was at or below the last one, so it was appended. That
is true of a copy of the store too, which has only what was so when it was made. *The order.* Let u be before v in H,
and v in the log. In one incarnation u has the smaller number, and was taken first. Else u is of an older one. Each
run that has v in its history has u before it, and the run whose request brought v sent it after u had left the
outbox, or behind u in the same request, which ends at u if u is not taken. So u was taken first. A request that comes
late or twice brings copies. ∎

A log that was put back has another identity, and takes nothing that names the old one.

## 11. What is closed, and what is open

| | Stands | By |
|---|---|---|
| Lemma 0, no cursor is free | closed | proof; the search of the rules, where each half left out is a control |
| Lemma 1, the order of a key | closed | proof, from SA1 |
| Lemma 2, a row is enough | closed | proof; each claim asked in every state of the search |
| Lemma 3, what leaves | closed | proof; the same search |
| Lemma 3a, an age is not cut short | closed, for the time that the store was open; a clock that was put on by mistake: **open**, OL-20 | proof; `time.mts`, 384,935 waits with the rules of the code: nothing found, and each of two controls finds a case; `test/log-rules.ts`, every history of 3 closings out of a list |
| OI, one instance for a key | closed: the runtime gives the instance, and no host; a row that is not the step's own is `stale` | section 2; `stale.mts`: without point 1 of `step`, one message has two steps, and an `Ack` ends what another instance holds |
| Lemma S, a part that is lost | closed, under SH | proof; `sum.mjs`, `sum2.mjs` |
| Theorem 1, both halves | closed, given OI, PO1 for the other ports, and RD1 to RD4 | proof; `port.mts`, with the rules of the code and the step function; `test/log-reader.ts`, with the reader and the runtime as they are: to its end for 3 records over two keys |
| Theorem 2, it goes on | closed, given RD5 and RD6 | proof |
| Theorem 3, one commit | closed, given section 2 | proof; a run that is killed at each of its points, on the reference store (`test/log-reader.ts`, `test/log-durable.ts`) and as a process on a folder (`test/log-durable-folder.ts`), comes to the same logs, states and answers; its three controls find a case each |
| Lemma W, an append in its step | closed | proof; `test/log-port.ts` |
| Lemma 5, room | closed for its premises; (b) and (c) are duties that a notice tells of and nobody enforces: **open**, OL-19; (f), a message that comes by a port, request or answer, and whose step appends to a log that refuses: **open**, OL-21 | proof; 1,396 small systems (3.4 of 0.4-log.md) |
| the claim of 9.1, a log of somebody else | **open:** argued and searched | `test/broker-log-reader.ts`, one key |
| Lemmas 4, 6, 7 | closed on paper, not built | proof; the searches of 10.2 |
| that the code is the rules | tested, not proved | the rules against a full record of what happened, in each state, with mutations |
| that the reader has RD1 to RD7 | tested, not proved | for both executors: each run beside the model in `viz run`, both ways; every crash point; every commit without room; calls of the store, the clock and the host that throw; and for each duty mutations that are found |
| any number of messages in `std/log.viz` | **open**, OL-1 | the lemmas here have no bound; the programs are checked at small sizes |

A proof here is a text that people read. Its search finds a wrong rule in a small case, and does not replace it.
