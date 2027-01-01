// The control logic of a log as VIZ programs, and the components that a log has on its two sides (docs/design/0.4-log.md, 10.1). Each is proved, and each of its
// mutants, one edit of the program, is not: `viz check` gives a run that breaks it. A program of the control logic is a model of the rules, and not the code of the
// runtime (src/runtime/log), which is tested against the same rules by test/log-rules.ts and test/log-reader.ts.
//   partition   a piece of a log: offsets, room, a read from a place, what leaves, and which writer is the present one. 3 appends, 2 records at a time, 2 writers, any bodies
//   cursor      a group: what it has on record for each key, the floor, and what its reader gives by it, as it stops and begins again at any time. 3 messages, 2 keys
//   consumer    a state for each key, made of its messages; where some are missing it says so before it goes on
//   windowed    a message that is right for a time only
//   later       the same, and the component tries again by itself until the time is over
//   aside       the same, and what fails is appended to a log of its own
//   ctp         consume, transform, append, in one step
// In the first two, the logic chooses an answer, one place sends it, and the watch judges what was sent, by counts and copies of its own: so a wrong logic cannot hide itself.
//   npx tsx test/log-programs.ts [--program NAME]
import { check } from "../src/check/oracle.js";

const at = process.argv.indexOf("--program"), only = at >= 0 ? process.argv[at + 1] : undefined;
let failures = 0;
const say = (ok: boolean, text: string): void => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); };
/** one edit of the program, which is in this file: `text`, which it has once, and what it has `instead` */
interface Mutant { what: string; text: string; instead: string }
/** `reached`: a property that the program breaks, which shows that its search comes there. (A goal says the same, and is a part of each state: five of them make the search of `partition` more than three times as long) */
interface Program { service: string; component: string; goals: number; reached?: string[]; mutants: Mutant[] }

const WATCH = "contract Watch { message Wrong  queue 1  protocol { initial Open  Open ? Wrong -> Open } }";

const PARTITION: Program = {
  service: `type Piece = opaque
type Body = opaque
contract Write {
  key a: Piece
  message Begin
  message Writer(w: int[1..2])
  message Append(w: int[1..2], b: Body)
  message At(o: int[0..2])
  message Full
  message Old
  message Over
  queue 1
  protocol {
    initial Idle
    Idle ? Begin -> Asked   Asked ! Writer -> Idle  Asked ! Over -> Idle
    Idle ? Append -> Waits  Waits ! At -> Idle  Waits ! Full -> Idle  Waits ! Old -> Idle
  }
}
contract Read {
  key a: Piece
  message From(o: int[0..3])
  message Record(o: int[0..2], b: Body)
  message Gone(start: int[0..3])
  message End
  queue 1
  protocol { initial Idle  Idle ? From -> Asked  Asked ! Record -> Idle  Asked ! Gone -> Idle  Asked ! End -> Idle }
}
contract Keep { key a: Piece  message Remove  message Left(n: int[0..1])  queue 1  protocol { initial Idle  Idle ? Remove -> Asked  Asked ! Left -> Idle } }
${WATCH}
service Pieces {
  provides w: Write
  provides r: Read
  provides k: Keep
  requires bad: Watch
  property right: never bad!Wrong
}`,
  component: `component Partition for Pieces per a: Piece {
  // the logic, which is on record
  var start: int[0..3] = 0
  var end: int[0..3] = 0
  var recs: map int[0..2] -> { b: Body } max 2
  var writer: int[0..2] = 0
  // the answer, chosen and sent in one step
  var say: enum { None, At, Full, Old, Record, Gone, End } = None
  var place: int[0..3] = 0
  var body: Body
  // the watch: how many came, how many left, which writer began last, and each body by its number
  var came: int[0..3] = 0
  var left: int[0..3] = 0
  var last: int[0..2] = 0
  var b0: Body
  var b1: Body
  var b2: Body

  on w?Begin {
    if writer < 2 { writer = writer + 1  last = last + 1  send w!Writer(last)  if writer != last { send bad!Wrong } } else { send w!Over }
  }
  on w?Append(e, b) {
    if e != writer { say = Old }
    else if size(recs) == 2 or end == 3 { say = Full }
    else { recs[end] = { b: b }  say = At  place = end  end = end + 1 }

    if say == Old { send w!Old  if e == last { send bad!Wrong } }
    else if say == Full { send w!Full  if e != last or (came - left < 2 and came < 3) { send bad!Wrong } }
    else {
      send w!At(place)
      if e != last or place != came or came - left >= 2 { send bad!Wrong }
      else { if came == 0 { b0 = b } else if came == 1 { b1 = b } else { b2 = b }  came = came + 1 }
    }
    say = None  place = 0
  }
  on r?From(o) {
    if o < start { say = Gone  place = start }
    else if o < end { say = Record  place = o  body = recs[o].b }
    else { say = End }

    if say == Gone { send r!Gone(place)  if o >= left or place != left { send bad!Wrong } }
    else if say == Record {
      send r!Record(place, body)
      if place != o or o < left or o >= came { send bad!Wrong }
      else if (o == 0 and body != b0) or (o == 1 and body != b1) or (o == 2 and body != b2) { send bad!Wrong }
    }
    else { send r!End  if o < came { send bad!Wrong } }
    say = None  place = 0  body = none
  }
  on k?Remove {
    if start < end { remove recs[start]  start = start + 1  send k!Left(1) } else { send k!Left(0) }

    if left < came { left = left + 1 }
    if start != left or size(recs) != came - left { send bad!Wrong }
  }
}`,
  goals: 0,
  reached: ["never w!At", "never w!Full", "never w!Old", "never w!Over", "never r!Record", "never r!End", "never k!Left", "after r!Gone never r!Record", "after w!Full never w!At"],
  mutants: [
    { what: "no new offset", text: "place = end  end = end + 1", instead: "place = end" },
    { what: "an old record is written over", text: "recs[end] = { b: b }", instead: "recs[start] = { b: b }" },
    { what: "a read below the start gives the first record", text: "if o < start { say = Gone  place = start }", instead: "if o < start and start < end { say = Record  place = start  body = recs[start].b }" },
    { what: "a read gives the body of the first record", text: "body = recs[o].b", instead: "body = recs[start].b" },
    { what: "a read gives the first record, with its own offset", text: "say = Record  place = o  body = recs[o].b", instead: "say = Record  place = start  body = recs[start].b" },
    { what: "the newest record leaves", text: "remove recs[start]  start = start + 1", instead: "remove recs[end - 1]  start = start + 1" },
    { what: "a gap is told with a place too far", text: "say = Gone  place = start }", instead: "say = Gone  place = end }" },
    { what: "a gap is told where nothing is missing", text: "if o < start { say = Gone", instead: "if o <= start { say = Gone" },
    { what: "a read never finds a record", text: "else if o < end { say = Record", instead: "else if o < start { say = Record" },
    { what: "two records leave at once", text: "start = start + 1  send k!Left(1)", instead: "start = start + 1  if start < end { remove recs[start]  start = start + 1 }  send k!Left(1)" },
    { what: "none leaves, and the start goes on", text: "remove recs[start]  start = start + 1", instead: "start = start + 1" },
    { what: "Full while there is room", text: "if size(recs) == 2 or end == 3", instead: "if size(recs) == 1 or end == 3" },
    { what: "a new writer that finds the log full is not on record", text: "if writer < 2 { writer = writer + 1  last", instead: "if writer < 2 { if size(recs) < 2 { writer = writer + 1 }  last" },
    { what: "an old writer is taken", text: "if e != writer { say = Old }", instead: "if e > writer { say = Old }" },
  ],
};

/** the same line for each offset, since the language has no functions */
const each = (f: (o: number) => string): string => [0, 1, 2].map(f).join("\n");
const CLEAN = (k: string) => `if not (exists o in recs: recs[o].k == ${k} and o >= floor and o < rows[${k}].c) { rows[${k}].c = 0 }`;
const CURSOR: Program = {
  service: `type Key = enum { A, B }
contract Log { message Put(k: Key)  message Drop  message Restart  queue 1  protocol { initial Idle  Idle ? Put -> Idle  Idle ? Drop -> Idle  Idle ? Restart -> Idle } }
contract Hand {
  message Ready(k: Key)
  message Give(o: int[0..2])
  message Gap
  message Nothing
  message Ack(k: Key)
  message Nack(k: Key)
  queue 1
  protocol { initial Idle  Idle ? Ready -> Asked  Asked ! Give -> Idle  Asked ! Gap -> Idle  Asked ! Nothing -> Idle  Idle ? Ack -> Idle  Idle ? Nack -> Idle }
}
${WATCH}
service Group {
  provides log: Log
  provides c: Hand
  requires bad: Watch
  property right: never bad!Wrong
}`,
  component: `component Reader for Group {
  // on record: the piece; for each key its cursor (what is before it is done), the held message (3: none) and the marker (0: none; else it stands for what left before this place); and the floor
  var start: int[0..3] = 0
  var end: int[0..3] = 0
  var floor: int[0..3] = 0
  var recs: map int[0..2] -> { k: Key } max 3
  var rows: map Key -> { c: int[0..3], h: int[0..3], m: int[0..3] } max 2
  // in memory alone: what is out (3: a marker), and what the marker stood for when it was given
  var out: map Key -> { o: int[0..3], m: int[0..3] } max 2
  // the answer, chosen and sent in one step
  var say: enum { Nothing, Give, Gap } = Nothing
  var what: int[0..2] = 0
  // the watch: the key of each message, how many left, which are done and which the component has had, and what is out
  var was: map int[0..2] -> { k: Key } max 3
  var left: int[0..3] = 0
  var did: set int[0..2] max 3
  var had: set int[0..2] max 3
  var gave: map Key -> { o: int[0..3], m: int[0..3] } max 2

  on log?Put(k) {
    if end < 3 {
      recs[end] = { k: k }
      was[end] = { k: k }
      if not (k in rows) { rows[k] = { c: 0, h: 3, m: 0 } }
      end = end + 1
    }
  }
  // the first message leaves, done or not
  on log?Drop {
    if start < end {
      if start >= floor and start >= rows[recs[start].k].c and rows[recs[start].k].h != start { rows[recs[start].k].m = start + 1 }
      remove recs[start]
      start = start + 1
      left = left + 1
      if floor < start { floor = start }
      for k in rows { ${CLEAN("k")} }
    }
  }
  // the reader stops, and begins again with what is on record
  on log?Restart {
    for k in out { remove out[k] }
    for k in gave { remove gave[k] }
  }
  on c?Ready(k) {
    if k in out or not (k in rows) { say = Nothing }
    else if rows[k].h < 3 { say = Give  what = rows[k].h }
    else if rows[k].m > 0 { say = Gap }
${each((o) => `    else if ${o} < end and ${o} >= floor and ${o} >= rows[k].c and (exists x in recs: x == ${o} and recs[x].k == k) { say = Give  what = ${o} }`)}

    if say == Give {
      rows[k].h = what
      out[k] = { o: what, m: 0 }
      send c!Give(what)
      if k in gave or not (what in was) or what in did { send bad!Wrong }
      else if was[what].k != k or (exists x in was: was[x].k == k and not (x in did) and (x < what or (x in had and x != what))) { send bad!Wrong }
      gave[k] = { o: what, m: 0 }
      add what to had
    }
    else if say == Gap {
      out[k] = { o: 3, m: rows[k].m }
      send c!Gap
      if k in gave or (exists o in was: was[o].k == k and o in had and not (o in did)) or not (exists o in was: was[o].k == k and o < left and not (o in did)) { send bad!Wrong }
      gave[k] = { o: 3, m: left }
    }
    else { send c!Nothing  if not (k in gave) and (exists o in was: was[o].k == k and not (o in did)) { send bad!Wrong } }
    say = Nothing  what = 0
  }
  on c?Ack(k) {
    if k in out {
      if out[k].o < 3 { rows[k].c = out[k].o + 1  rows[k].h = 3 }
      else { if rows[k].c < out[k].m { rows[k].c = out[k].m }  if rows[k].m <= out[k].m { rows[k].m = 0 } }
      remove out[k]
${each(() => "      if floor < end { if floor < rows[recs[floor].k].c { floor = floor + 1 } }")}
      for x in rows { ${CLEAN("x")} }
    }

    if k in gave {
      for o in was { if was[o].k == k and not (o in did) and (o == gave[k].o or (gave[k].o == 3 and o < gave[k].m)) { add o to did } }
      remove gave[k]
    }
    if exists o in was: o < floor and o >= left and not (o in did) { send bad!Wrong }
  }
  on c?Nack(k) {
    if k in out { remove out[k] }
    if k in gave { remove gave[k] }
  }
}`,
  goals: 0,
  reached: ["never c!Nothing", "after c?Nack never c!Give", "after c!Gap never c!Give", "after log?Restart never c!Gap", "at_most 2 c!Give"],
  mutants: [
    { what: "the second message of a key goes first", text: "    else if 0 < end and 0 >= floor and 0 >= rows[k].c and (exists x in recs: x == 0", instead: "    else if 1 < end and 1 >= floor and 1 >= rows[k].c and (exists x in recs: x == 1 and recs[x].k == k) { say = Give  what = 1 }\n    else if 0 < end and 0 >= floor and 0 >= rows[k].c and (exists x in recs: x == 0" },
    { what: "a message is given past an earlier one of its key that is out", text: "if k in out or not (k in rows) { say = Nothing }", instead: "if not (k in rows) { say = Nothing }\n    else if k in out and 2 < end and (exists x in recs: x == 2 and recs[x].k == k) { say = Give  what = 2 }\n    else if k in out { say = Nothing }" },
    { what: "a key waits while another one is out", text: "if k in out or not (k in rows) { say = Nothing }", instead: "if size(out) > 0 or not (k in rows) { say = Nothing }" },
    { what: "the cursor is not kept over a restart", text: "    for k in out { remove out[k] }\n", instead: "    for k in out { remove out[k] }\n    for k in rows { rows[k].c = 0 }\n" },
    { what: "the held message is not kept over a restart", text: "    for k in out { remove out[k] }\n", instead: "    for k in out { remove out[k] }\n    for k in rows { rows[k].h = 3 }\n" },
    { what: "the marker is not kept over a restart", text: "    for k in out { remove out[k] }\n", instead: "    for k in out { remove out[k] }\n    for k in rows { rows[k].m = 0 }\n" },
    { what: "the floor goes to the newest Ack", text: "      remove out[k]\n      if floor", instead: "      if out[k].o < 3 and floor <= out[k].o { floor = out[k].o + 1 }\n      remove out[k]\n      if floor" },
    { what: "the floor goes past a message that is out", text: "      remove out[k]\n      if floor", instead: "      remove out[k]\n      if floor < end { if recs[floor].k in out { floor = floor + 1 } }\n      if floor" },
    { what: "a cursor leaves early", text: "      for x in rows { if not (exists o in recs: recs[o].k == x and o >= floor and o < rows[x].c) { rows[x].c = 0 } }", instead: "      for x in rows { rows[x].c = 0 }" },
    { what: "a marker stands for the held message too", text: " and rows[recs[start].k].h != start { rows", instead: " { rows" },
    { what: "the marker goes before the held message", text: "    else if rows[k].h < 3 { say = Give  what = rows[k].h }\n    else if rows[k].m > 0 { say = Gap }", instead: "    else if rows[k].m > 0 { say = Gap }\n    else if rows[k].h < 3 { say = Give  what = rows[k].h }" },
    { what: "what left is told to nobody", text: "{ rows[recs[start].k].m = start + 1 }", instead: "{ rows[recs[start].k].m = 0 }" },
    { what: "an Ack ends what the marker stands for since it was given", text: "if rows[k].m <= out[k].m { rows[k].m = 0 }", instead: "rows[k].m = 0" },
  ],
};

// ---------------------------------------------------------------- the components at a log

const ENTRIES = `type MsgKey = opaque
type Body = opaque
contract Entries {
  key m: MsgKey
  message Entry(b: Body)
  message Truncated
  message Ack
  message Nack
  queue 1
  protocol { initial Ready  Ready ? Entry -> Working  Ready ? Truncated -> Working  Working ! Ack -> Done  Working ! Nack -> Ready }
}`;
const TIMED = `type MsgKey = opaque
type Body = opaque
contract TimedEntries {
  key m: MsgKey
  message Entry(b: Body, by: time[0s..1h])
  message Truncated
  message Ack
  queue 1
  protocol { initial Ready  Ready ? Entry -> Working  Ready ? Truncated -> Working  Working ! Ack -> Done }
}`;
const APPEND = (more = "") => `contract Append { key m: MsgKey  message Entry(b: Body)${more ? "  message Restart" : ""}  queue 1  protocol { initial Open  Open ? Entry -> Open${more} } }`;
const RESTART = "  Open ? Restart -> Open";

const PROGRAMS: Record<string, Program> = {
  partition: PARTITION,
  cursor: CURSOR,
  consumer: {
    service: `${ENTRIES}
${APPEND(RESTART)}
service Follow {
  provides jobs: Entries
  requires out: Append
  faults { log on jobs, log on out }
  property each: jobs?Entry(b) precedes each out!Entry(b)
  property gap: after jobs?Truncated until out!Restart: never out!Entry
  property done: after jobs?Entry or jobs?Truncated respond jobs!Ack
  goal goes: reach out!Entry
  goal begins: reach out!Restart
}`,
    component: `component State for Follow per m: MsgKey {
  on jobs?Entry(b) { send out[m]!Entry(b)  send jobs!Ack }
  on jobs?Truncated { send out[m]!Restart  send jobs!Ack }
}`,
    goals: 2,
    mutants: [
      { what: "Truncated has no answer", text: "send out[m]!Restart  send jobs!Ack", instead: "send out[m]!Restart" },
      { what: "it goes on as if nothing were missing", text: "on jobs?Truncated { send out[m]!Restart  send jobs!Ack }", instead: "on jobs?Truncated { send jobs!Ack }" },
    ],
  },
  windowed: {
    service: `${TIMED}
${APPEND()}
service Timely {
  provides jobs: TimedEntries
  requires out: Append
  time { timer lag 1s }
  faults { log on jobs, log on out }
  property each: jobs?Entry(b, _) precedes each out!Entry(b)
  property done: after jobs?Entry or jobs?Truncated respond jobs!Ack within 1min
  goal goes: reach out!Entry
}`,
    component: `component InTime for Timely per m: MsgKey {
  on jobs?Entry(b, by) { if now < by { send out[m]!Entry(b) }  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}`,
    goals: 1,
    mutants: [{ what: "what is late has no Ack", text: "if now < by { send out[m]!Entry(b) }  send jobs!Ack }", instead: "if now < by { send out[m]!Entry(b)  send jobs!Ack } }" }],
  },
  later: {
    service: `${TIMED}
${APPEND()}
service Patient {
  provides jobs: TimedEntries
  requires out: Append
  external ready(b: Body): bool
  time { timer lag 1s }
  faults { log on jobs, log on out }
  property each: jobs?Entry(b, _) precedes each out!Entry(b)
  property done: after jobs?Entry or jobs?Truncated respond jobs!Ack within 2h
  goal goes: reach out!Entry
}`,
    component: `component Again for Patient per m: MsgKey {
  var body: Body
  var until: time
  timer again
  on jobs?Entry(b, by) { if ready(b) { send out[m]!Entry(b)  send jobs!Ack } else { body = b  until = by  start again after 10min } }
  on jobs?Truncated { send jobs!Ack }
  on again { if now >= until { body = none  send jobs!Ack } else if ready(body) { send out[m]!Entry(body)  body = none  send jobs!Ack } else { start again after 10min } }
}`,
    goals: 1,
    mutants: [
      { what: "it stops trying, and says nothing", text: "if now >= until { body = none  send jobs!Ack }", instead: "if now >= until { body = none }" },
      { what: "it tries once", text: "send jobs!Ack } else { start again after 10min } }\n}", instead: "send jobs!Ack } }\n}" },
      { what: "it keeps no message", text: "else { body = b  until = by", instead: "else { until = by" },
    ],
  },
  aside: {
    service: `${TIMED}
${APPEND()}
service Sorted {
  provides jobs: TimedEntries
  requires failed: Append
  external run(b: Body): bool
  time { timer lag 1s }
  faults { log on jobs, log on failed }
  property kept: after run(_) is false respond failed!Entry
  property each: jobs?Entry(b, _) precedes each failed!Entry(b)
  property done: after jobs?Entry or jobs?Truncated respond jobs!Ack within 1min
  goal goes: reach failed!Entry
}`,
    component: `component Aside for Sorted per m: MsgKey {
  on jobs?Entry(b, by) { if now < by { if not run(b) { send failed[m]!Entry(b) } }  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}`,
    goals: 1,
    mutants: [
      { what: "an append that is not of the input", text: "{\n  on jobs?Entry(b, by) { if now < by { if not run(b) { send failed[m]!Entry(b) } }  send jobs!Ack }", instead: "{\n  var first: Body\n  on jobs?Entry(b, by) { if first == none { first = b }  if now < by { if not run(b) { send failed[m]!Entry(first) } }  send jobs!Ack }" },
      { what: "what fails is lost", text: "{ if not run(b) { send failed[m]!Entry(b) } }", instead: "{ if run(b) { send failed[m]!Entry(b) } }" },
    ],
  },
  ctp: {
    service: `${ENTRIES}
${APPEND()}
service Copy {
  provides jobs: Entries
  requires out: Append
  faults { log on jobs, log on out }
  property each: jobs?Entry(b) precedes each out!Entry(b)
  property once: jobs?Entry(_) precedes each out!Entry(_)
  property done: after out!Entry respond jobs!Ack
  property kept: after out!Entry until jobs!Ack: never jobs!Nack
  goal goes: reach out!Entry
}`,
    component: `component Map for Copy per m: MsgKey {
  on jobs?Entry(b) { send out[m]!Entry(b)  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}`,
    goals: 1,
    mutants: [
      { what: "an append that is not of the input", text: "{\n  on jobs?Entry(b) { send out[m]!Entry(b)", instead: "{\n  var first: Body\n  on jobs?Entry(b) { if first == none { first = b }  send out[m]!Entry(first)" },
      { what: "a Nack after the append", text: "send out[m]!Entry(b)  send jobs!Ack", instead: "send out[m]!Entry(b)  send jobs!Nack" },
      { what: "two appends of one message", text: "send out[m]!Entry(b)  send jobs!Ack", instead: "send out[m]!Entry(b)  send out[m]!Entry(b)  send jobs!Ack" },
    ],
  },
};

const t0 = Date.now();
if (only !== undefined && !PROGRAMS[only]) throw new Error(`there is no program ${only}: one is ${Object.keys(PROGRAMS).join(", ")}`);
for (const [name, p] of Object.entries(PROGRAMS)) {
  if (only !== undefined && name !== only) continue;
  const t = Date.now(), v = check(p.service, p.component, { maxStates: 1_000_000 });
  say(v.result === "proved" && v.goals.length === p.goals, `${name}: ${v.result}${v.result === "proved" ? `, ${v.states} states, ${v.goals.length} goals` : ` ${JSON.stringify(v).slice(0, 700)}`} (${Date.now() - t} ms)`);
  if (v.result !== "proved") continue;
  for (const x of p.reached ?? []) {
    const w = check(p.service.replace("  property right: ", () => `  property reached: ${x}\n  property right: `), p.component, { maxStates: 1_000_000 });
    if (w.result !== "violation" || w.property !== "reached") say(false, `${name}: no run breaks '${x}': ${w.result} ${JSON.stringify(w).slice(0, 300)}`);
  }
  const u = Date.now();
  let found = 0;
  for (const m of p.mutants) {
    const n = p.component.split(m.text).length - 1;
    if (n !== 1) { say(false, `${name}, ${m.what}: the text to replace occurs ${n} times`); continue; }
    const w = check(p.service, p.component.replace(m.text, () => m.instead), { maxStates: 1_000_000 });
    // (a program that is no program, or a search that came to its limit, is no mutant that was found)
    if (w.result === "violation" && w.kind !== "unreachable_goal") { found++; if (only !== undefined) console.log(`     ${m.what}: ${w.kind}${w.property ? ` ${w.property}` : ""}${w.kind === "runtime_error" ? ` ${w.detail}` : ""}, ${w.steps.length - 1} steps`); }
    else say(false, `${name}, ${m.what}: ${w.result} ${JSON.stringify(w).slice(0, 400)}`);
  }
  say(found === p.mutants.length, `${name}: ${found} of ${p.mutants.length} mutants are found (${Date.now() - u} ms)`);
}
console.log(`${failures ? `${failures} failures` : "all as they should"}, ${Date.now() - t0} ms`);
process.exit(failures ? 1 : 0);
