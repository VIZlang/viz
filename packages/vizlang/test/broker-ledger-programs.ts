// The programs of the proof of the broker's ledger (docs/design/f9-redelivery-proof.md, "What the search forgets"), each with its result:
// what the search forgets of the messages that wait at a broker, what gives them back, when it takes an answer first, the bound of the
// conversations, and the ends of messages that nobody sees. test/broker-ledger.ts runs them; each mutation there fails one of them.

/** `want`: the results that are right, of either mode; "limit": the states run out. `second`: whether the search may run a second time, which
 *  forgets nothing (the first one found what no run gives). */
export interface LedgerProgram { name: string; svc: string; comp: string; want: ("proved" | "property" | "obligation" | "deadlock" | "unreachable_goal" | "queue_full" | "too_many_conversations" | "limit")[]; second?: true }

export const TYPES = "type K = opaque\ntype Body = opaque\n";
const KEYS = "type K = opaque\n";
/** The contract `Deliver` with other fields, states after `Ack` and `Nack`, queue, and more messages and transitions. */
export const deliver = ({ body = "", ack = "Done", nack = "Ready", queue = 1, messages = "", more = "", none = false } = {}): string => `contract Deliver {
  key m: K
  message Job${body && `(${body})`}  message Ack  message Nack${messages && `  ${messages}`}
  queue ${queue}${none ? "\n  order none" : ""}
  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> ${ack}  Working ! Nack -> ${nack}${more && `  ${more}`} }
}
`;
export const BELL = "contract Bell { message Gone  queue 1  protocol { initial I  I ! Gone -> E } }\n";
const KEYED_BELL = "contract Bell { key k: K  message Gone  queue 1  protocol { initial I  I ! Gone -> E } }\n";
const ADM = "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> E } }\n";
export const CLOCK = "contract Clk { message Tick(t: time[0s .. 5s])  queue 1  protocol { initial I  I ? Tick -> I } }\n";
/** `rule`: a property or a goal */
export const service = (faults: string, rule: string, { ports = "", max = 1, time = "", dedup = false } = {}): string =>
  `service W { provides jobs: Deliver max ${max}${dedup ? " dedup" : ""}  ${ports}  faults { ${faults} }  ${time}  ${rule} }`;
const RD = "redeliver on jobs", DL = (n: number) => `${RD}, dead_letter ${n} on jobs`, RING = "provides bell: Bell", LAG = "time { timer lag 50ms }";
export const component = (vars: string, job: string, rest = "", head = "on jobs[m]?Job"): string => `component C for W { ${vars}  ${head} { ${job} }  ${rest} }`;
const ACK = "send jobs[m]!Ack", NACK = "send jobs[m]!Nack";

/** Refuses `n` jobs, whatever they are: the counts of the waiting messages alone tell them apart. */
const first = (n: number) => component(`var g: int[0..${n}] = 0`, `if g < ${n} { g = g + 1  ${NACK} } else { ${ACK} }`);
/** Refuses `n` jobs, then rings the bell once. */
const thenBell = (n: number) => component(`var g: int[0..${n + 1}] = 0`, `if g < ${n} { g = g + 1  ${NACK} } else if g == ${n} { g = ${n + 1}  send bell!Gone  ${ACK} } else { ${ACK} }`);
const ONCE = component("var g: bool = false", `if g { ${ACK} } else { g = true  ${NACK} }`), ALWAYS = component("", NACK), FINE = component("", ACK);
const plain = KEYS + deliver(), bell = plain + BELL;

// the key that another port names after the message was forgotten
const named = `${plain}contract Adm { message Ask  message Go(k: K)  queue 1  protocol { initial I  I ! Ask -> W  W ? Go -> E } }\n${BELL}`;
const namedPorts = { ports: "provides adm: Adm provides bell: Bell" };
const nameLater = (go: string) => component("var g: int[0..4] = 0  var h: set K max 1  var s: set K max 1",
  `if g == 0 { g = 1  ${NACK} } else if g == 1 { g = 2  add m to h  ${ACK}  send adm!Ask } else if g == 3 and m in s { g = 4  send bell!Gone  ${NACK} } else { ${ACK} }`, `on adm?Go(k) { if g == 2 { g = 3  ${go} } }`);
const OWN = "for x in h { remove x from h  add x to s }"; // (the key that the port named is not used)
const ALIEN = "goal p: reach bell!Gone, jobs~DeadLetter";

const newBody = (more = "", ports = "", vars = "", other = ""): Pick<LedgerProgram, "svc" | "comp"> => ({ svc: KEYS + deliver({ body: "b: bool" }) + BELL + more + service(DL(2), "property p: never bell!Gone", { ports: RING + ports }),
  comp: component(`var g: int[0..3] = 0  var s: set K max 1${vars}`, `if g == 0 { g = 1  ${NACK} } else if g == 1 and b { g = 2  add m to s  ${NACK} } else if g == 2 { if m in s and not b { send bell!Gone }  g = 3  ${ACK} } else { g = 3  ${ACK} }`, other, "on jobs[m]?Job(b)") });
const forgets: LedgerProgram[] = [
  { name: "a new body after a dead letter that nobody saw", ...newBody(), want: ["property"] },
  // (a search that misses the first violation goes on to the second)
  { name: "the same, and a queue that is full after more steps", want: ["property"], ...newBody("contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\ncontract Ring { message R  queue 1  protocol { initial I  I ! R -> I } }\n",
    " provides adm: Adm provides ring: Ring", "  var w: int[0..4] = 0", "on adm?Go { if w < 4 { w = w + 1 } else { send ring!R  send ring!R } }") },
  { name: "the key named after it was forgotten", svc: named + service(DL(2), "property p: after bell!Gone never jobs~DeadLetter", namedPorts), comp: nameLater("add k to s  for x in h { remove x from h }"), want: ["property"], second: true },
  { name: "a goal that only a wrong name reaches", svc: named + service(DL(2), ALIEN, namedPorts), comp: nameLater(OWN), want: ["unreachable_goal"], second: true },
  { name: "the same with time", svc: named + service(DL(2), ALIEN, { ...namedPorts, time: "time { timer lag 1ms }" }), comp: nameLater(OWN), want: ["unreachable_goal"], second: true },
  { name: "a violation that only a wrong name gives: the second search proves", svc: named + service(DL(2), "property p: after bell!Gone never jobs~DeadLetter", namedPorts), comp: nameLater(OWN), want: ["proved"], second: true },
  { name: "two sets of refused jobs, max 2", svc: plain + service(DL(2), "property p: at_most 1 jobs~DeadLetter"), want: ["property"],
    comp: component("var bad: bool = false  var one: set K max 2  var two: set K max 2", `if bad or m in two { ${ACK} } else if size(one) + size(two) < 2 { if m in one { bad = true  for x in one { remove x from one }  for x in two { remove x from two }  ${ACK} } else { add m to one  ${NACK} } } else if m in one { remove m from one  add m to two  ${NACK} } else { ${ACK} }`) },
  ...[1, 2, 3, 4].map((n): LedgerProgram => ({ name: `${n + 1} jobs refused, at most ${n} dead letters`, svc: plain + service(DL(1), `property p: at_most ${n} jobs~DeadLetter`), comp: first(n + 1), want: ["property"] })),
  ...[2, 3, 4].map((n): LedgerProgram => ({ name: `${n} lost answers, at most ${n - 1} dead letters`, svc: plain + service(`${DL(1)}, loss ${n} on jobs`, `property p: at_most ${n - 1} jobs~DeadLetter`), comp: FINE, want: ["property"] })),
  { name: "one lost Ack, at most one dead letter", svc: plain + service(`${DL(1)}, loss 1 on jobs`, "property p: at_most 1 jobs~DeadLetter"), comp: FINE, want: ["proved"] },
  { name: "a key in the state is not forgotten", svc: plain + service(DL(2), "property p: never jobs~DeadLetter"), comp: component("var s: set K max 1", `if size(s) == 0 { add m to s  ${NACK} } else { ${ACK} }`), want: ["proved"] },
  { name: "the count of the waiting messages, two refusals of three", svc: plain + service(DL(3), "property p: never jobs~DeadLetter"), comp: first(2), want: ["proved"] },
  { name: "the count of the waiting messages, one refusal more", svc: plain + service(DL(3), "property p: never jobs~DeadLetter"), comp: first(3), want: ["property"] },
  { name: "dedup: a copy answered from the record", svc: plain + service(`${DL(2)}, dup 1 on jobs`, "property p: never jobs~DeadLetter", { dedup: true }), comp: ONCE, want: ["property"] },
  { name: "dedup: a redelivery answered from the record, with a body", svc: KEYS + deliver({ body: "b: bool" }) + service(DL(2), "property p: at_most 1 jobs~DeadLetter", { dedup: true }), comp: component("var g: int[0..2] = 0", `if g < 2 { g = g + 1  ${NACK} } else { ${ACK} }`, "", "on jobs[m]?Job(b)"), want: ["property"] },
  { name: "dedup: each refusal once", svc: plain + service(DL(2), "property p: for each k: at_most 1 jobs[k]!Nack", { dedup: true }), comp: ALWAYS, want: ["property"] },
  { name: "without dedup, each refusal once", svc: plain + service(DL(2), "property p: for each k: at_most 1 jobs[k]!Nack"), comp: ALWAYS, want: ["property"] },
  { name: "a watched key is never a forgotten one", svc: bell + service(DL(2), "property p: for each k: at_most 2 jobs[k]!Nack"), comp: ALWAYS, want: ["property"] },
  { name: "a watched key is not the key of a forgotten one", svc: plain + service(`${DL(2)}, loss 1 on jobs`, "property p: for each k: jobs[k]!Nack precedes each jobs[k]~DeadLetter  goal r: reach jobs~DeadLetter"), comp: ONCE, want: ["proved"] },
  { name: "a bool comes back as it was, refused twice", svc: KEYS + deliver({ body: "b: bool" }) + service(DL(2), "property p: never jobs~DeadLetter"), comp: component("var g: bool = false", `if b and not g { g = true  ${NACK} } else if g and not b { ${NACK} } else { ${ACK} }`, "", "on jobs[m]?Job(b)"), want: ["property"] },
  { name: "a bool comes back as it was, refused once", svc: KEYS + deliver({ body: "b: bool" }) + service(DL(2), "property p: never jobs~DeadLetter"), comp: component("var g: int[0..2] = 0", `if b and g == 0 { g = 1  ${NACK} } else if g == 1 and not b { g = 2  ${NACK} } else { ${ACK} }`, "", "on jobs[m]?Job(b)"), want: ["proved"] },
  { name: "four messages alike wait at once", svc: bell + service(DL(2), `goal p: reach bell!Gone, ${Array(4).fill("jobs~DeadLetter").join(", ")}`, { ports: RING }), want: ["proved"], second: true,
    comp: component("var g: int[0..6] = 0  var s: set K max 4", `if g == 0 { if m in s { g = 6  ${ACK} } else if size(s) < 4 { add m to s  ${NACK} } else { g = 1  for x in s { remove x from s }  send bell!Gone  ${ACK} } } else if g < 5 { g = g + 1  ${NACK} } else { ${ACK} }`) },
  { name: "a violation that the first search meets and cannot show", svc: TYPES + deliver({ body: "b: Body" }) + service(DL(3), "property p: jobs?Job(b) precedes each jobs~DeadLetter(b)"), comp: component("", NACK, "", "on jobs[m]?Job(b)"), want: ["property"], second: true },
  { name: "the first search finds no run, and the second does", svc: TYPES + deliver({ body: "b: Body" }) + service(`${DL(2)}, loss 1 on jobs`, "property p: jobs?Job(b) precedes each jobs~DeadLetter(b)", { dedup: true }), comp: component("", NACK, "", "on jobs[m]?Job(b)"), want: ["property"], second: true },
  { name: "a kept message is sent again", svc: KEYS + deliver({ queue: 2 }) + BELL + service(`${DL(2)}, dup 3 on jobs`, "property p: after bell!Gone until jobs~Refused: at_most 1 jobs~DeadLetter", { ports: RING }), comp: component("var g: int[0..2] = 0", `if g < 1 { g = g + 1  ${NACK} } else if g == 1 { g = 2  send bell!Gone  ${NACK} } else { ${NACK} }`), want: ["property"] },
];

const crossing: LedgerProgram[] = [
  // the broker sends the next message of a key that it gave up on while the component still works: it is rejected, and given up too
  { name: "a dead letter of a job that was never received", svc: `${KEYS}type Body = opaque\n${deliver({ body: "b: Body" })}${ADM}${service(DL(1), "property p: for each k: jobs[k]?Job(b) precedes each jobs[k]~DeadLetter(b)", { ports: "provides adm: Adm" })}`, comp: component("var h: set K max 1", `if size(h) == 0 { add m to h } else { ${ACK} }`, "on adm?Go { for x in h { remove x from h  send jobs[x]!Ack } }", "on jobs[m]?Job(b)"), want: ["property"] },
  { name: "the end of a job with no answer is still to come: its dead letter is owed", svc: plain + service(DL(1), "property p: for each k: after jobs[k]?Job respond jobs[k]~DeadLetter"), comp: component("", ""), want: ["proved"] },
  { name: "the same, and an Ack is owed", svc: plain + service(DL(1), "property p: for each k: after jobs[k]?Job respond jobs[k]!Ack"), comp: component("", ""), want: ["obligation"] },
  { name: "with a delivery left, the broker may never send again", svc: plain + service(DL(2), "property p: after jobs?Job respond jobs~DeadLetter"), comp: component("", ""), want: ["obligation"] },
  // a read is an action with an event, and none of the things that are to come: the run has ended where the state is a deadlock
  { name: "a read in a state that is a deadlock", svc: `${KEYS}${deliver().replace("queue 1", "read N: int[0..1]\n  queue 1")}${service(DL(2), "property p: after jobs?Job never jobs@N")}`, comp: component("var n: int[0..1] = 0  read N = n", "n = 1"), want: ["deadlock"] },
  { name: "a read in a state where an answer is owed", svc: `${KEYS}${deliver().replace("queue 1", "read N: int[0..1]\n  queue 1")}${service(RD, "property q: after jobs?Job respond jobs!Ack  property p: after jobs?Job never jobs@N")}`, comp: component("var n: int[0..1] = 0  read N = n", "n = 1"), want: ["obligation"] },
  { name: "the same with no broker", svc: `${KEYS}${deliver().replace("queue 1", "read N: int[0..1]\n  queue 1")}service W { provides jobs: Deliver max 1  property q: after jobs?Job respond jobs!Ack  property p: after jobs?Job never jobs@N }`, comp: component("var n: int[0..1] = 0  read N = n", "n = 1"), want: ["obligation"] },
  // a component `per` key: the broker keeps its message after the Nack and need not send it again, so nothing of that port is to come, and a client of the other port waits
  { name: "a client that waits, and a broker that need not send again", svc: `${plain}contract Ask { key m: K  message Q  message A  queue 1  protocol { initial I  I ? Q -> X  X ! A -> E } }
service W { provides jobs: Deliver  provides cli: Ask  faults { ${RD} } }`, comp: "component C for W per m: K { on jobs?Job { send jobs!Nack }  on cli?Q { } }", want: ["deadlock"] },
  { name: "a silent component of all the keys: its place is taken, so nothing comes", svc: plain + service(DL(2), ""), comp: component("", ""), want: ["deadlock"] },
  { name: "the same with two places: the second job comes, and then nothing", svc: plain + service(DL(2), "", { max: 2 }), comp: component("", ""), want: ["deadlock"] },
  { name: "the give-up overtakes the job", svc: plain + service(`${DL(1)}, dup 1 on jobs`, "property p: jobs?Job precedes each jobs~DeadLetter"), comp: FINE, want: ["property"] },
  { name: "the redelivery overtakes the job", svc: plain + service(`${DL(2)}, dup 2 on jobs`, "property p: jobs?Job precedes each jobs~DeadLetter"), comp: FINE, want: ["property"] },
  { name: "one dup is one overtaking", svc: plain + service(`${DL(2)}, dup 1 on jobs`, "property p: jobs?Job precedes each jobs~DeadLetter"), comp: FINE, want: ["proved"] },
  { name: "without a dup the job comes before its dead letter", svc: plain + service(DL(2), "property p: jobs?Job precedes each jobs~DeadLetter"), comp: ONCE, want: ["proved"] },
  { name: "a lost Ack", svc: plain + service(`${DL(1)}, loss 1 on jobs`, "property p: never jobs~DeadLetter"), comp: FINE, want: ["property"] },
  { name: "the dead letter comes after the answer to another job", svc: plain + service(DL(1), "goal p: reach jobs!Nack, jobs!Ack, jobs~DeadLetter"), comp: ONCE, want: ["proved"] },
  { name: "the end of a message needs no place", svc: plain + service(DL(1), "goal p: reach jobs!Nack, jobs?Job, jobs~DeadLetter"), comp: component("var g: bool = false", `if not g { g = true  ${NACK} }`), want: ["proved"] },
  { name: "the end is still to come: an obligation", svc: plain + service(DL(1), "property p: for each k: after jobs[k]!Nack respond jobs[k]~DeadLetter"), comp: ALWAYS, want: ["proved"] },
  { name: "an Ack after the last Nack says nothing", svc: KEYS + deliver({ queue: 2, nack: "W2", more: "W2 ! Ack -> Done" }) + service(DL(1), "property p: for each k: after jobs[k]!Nack until jobs[k]~DeadLetter: never jobs[k]?Job"), comp: component("", `${NACK}  ${ACK}`), want: ["proved"] },
  { name: "a late copy of a message whose last Nack was taken", svc: plain + service(`${DL(1)}, dup 1 on jobs`, "property p: for each k: after jobs[k]!Ack never jobs[k]~DeadLetter"), comp: component("var s: set K max 1", `if m in s { ${ACK} } else if size(s) == 0 { add m to s  ${NACK} } else { ${ACK} }`), want: ["property"] },
  { name: "a lost Ack after a refusal", svc: plain + service(`${DL(2)}, loss 1 on jobs`, "property p: for each k: after jobs[k]!Ack until jobs[k]?Job: never jobs[k]~DeadLetter"), comp: ONCE, want: ["property"] },
];

const bound: LedgerProgram[] = [
  ...[[1, 2], [1, 3], [2, 3]].map(([max, n]): LedgerProgram => ({ name: `max ${max}: ${n} refusals, then the bell`, svc: bell + service(DL(1), "property p: jobs~DeadLetter precedes bell!Gone", { ports: RING, max }), comp: thenBell(n), want: ["property"] })),
  { name: "three dead letters after the bell", svc: bell + service(DL(1), "property p: after bell!Gone until jobs~Refused: at_most 2 jobs~DeadLetter", { ports: RING }), comp: thenBell(3), want: ["property"] },
  // (the bell has the key of the job that was answered: the job that keeps the place is given up as well, any number of times)
  { name: "an answered job given up at the cost of a dup, while another has the place", svc: KEYS + deliver() + KEYED_BELL + service(`${DL(1)}, dup 1 on jobs`, "property p: for each k: after bell[k]!Gone never jobs[k]~DeadLetter", { ports: "provides bell: Bell max 1" }),
    comp: component("var g: bool = false  var h: set K max 1", `if size(h) == 0 { add m to h  ${ACK} } else if g or m in h { ${ACK} } else { g = true  for x in h { send bell[x]!Gone } }`), want: ["property"] },
  ...[1, 2].map((max): LedgerProgram => ({ name: `max ${max}: two dead letters after a third job`, svc: bell + service(DL(1), "goal p: reach bell!Gone, jobs~DeadLetter, jobs~DeadLetter", { ports: RING, max }), comp: thenBell(2), want: ["proved"] })),
  { name: "the broker sends in the middle of a conversation: no bound", want: ["property", "limit"],
    svc: KEYS + deliver({ ack: "A2", messages: "message Ping", more: "A2 ? Ping -> W3  W3 ! Ack -> Done  W3 ! Nack -> Ready" }) + BELL + service(RD, "property p: after bell!Gone until jobs~Refused: at_most 2 jobs!Nack", { ports: RING }),
    comp: component("var g: int[0..4] = 0", `if g < 3 { g = g + 1 } else if g == 3 { g = 4  send bell!Gone }  ${ACK}`, `on jobs[m]?Ping { if g == 4 { ${NACK} } else { ${ACK} } }`) },
];

// messages whose dead letter nobody sees: a state is quiet only after their ends, which `viz run` adds to the counterexample
const calls = plain + BELL + ADM, desk = "provides bell: Bell provides adm: Adm", OWED = "property p: after adm?Go respond bell!Gone";
const refuseAll = component("var g: bool = false", `g = true  ${NACK}`, "on adm?Go { if not g { send bell!Gone } }");
/** a second broker port, `work` */
const twoPorts = (n: number, rule: string, time = "", more = "") => `${more}${calls}${service(`redeliver on jobs, redeliver on work, dead_letter 1 on jobs, dead_letter ${n} on work`, rule, { ports: `${desk} provides work: Deliver max 1${more && " provides clk: Clk"}`, time })}`;
const RET = "property p: after work~DeadLetter respond bell!Gone", tick = "on clk?Tick(t) { }";
const back = (more = "") => component("var g: bool = false", `g = true  ${NACK}`, `on work[m]?Job { if g { send work[m]!Nack } else { send work[m]!Ack } }  on adm?Go { }  ${more}`);
const line = (s: string) => `type Height = timeline\ncontract Tl { message Open(by: Height[1..2])  queue 1  protocol { initial I  I ? Open -> E } }\n${s.replace("faults {", "provides tl: Tl  faults {")}`;
const lined = (c: string) => c.replace("{ var", "{ var dl: Height = none  var").replace(/\}$/, " on tl?Open(by) { dl = by } }");
const ends: LedgerProgram[] = ([
  ["one message", calls + service(DL(1), OWED, { ports: desk }), refuseAll],
  ["with a loss", calls + service(`${DL(2)}, loss 1 on jobs`, OWED, { ports: desk }), refuseAll],
  ["with a dup", calls + service(`${DL(1)}, dup 1 on jobs`, OWED, { ports: desk }), refuseAll],
  ["with time", calls + CLOCK + service(DL(1), OWED, { ports: `${desk} provides clk: Clk`, time: LAG }), refuseAll.replace(/\}$/, `${tick} }`)],
  ["two ports", twoPorts(1, OWED), component("var g: bool = false  var h: bool = false", `g = true  ${NACK}`, "on work[m]?Job { if g { h = true }  send work[m]!Nack }  on adm?Go { if not h { send bell!Gone } }")],
  ["two messages", calls + service(DL(1), OWED, { ports: desk }), component("var g: bool = false  var h: bool = false", `if g { h = true }  g = true  ${NACK}`, "on adm?Go { if not h { send bell!Gone } }")],
  ["a goal sees the dead letter", calls + service(DL(1), `${OWED}  goal d: reach jobs~DeadLetter`, { ports: desk }), refuseAll],
  ["after a message of another port came back", twoPorts(2, RET), back()],
  ["after a message of another port came back, with time", twoPorts(2, RET, LAG, CLOCK), back(tick)],
  ["with a timeline", line(calls + service(DL(1), OWED, { ports: desk })), lined(refuseAll)],
  ["with a timeline, after a message of another port came back", line(twoPorts(2, RET)), lined(back())],
] as const).map(([name, svc, comp]) => ({ name: `the ends of unseen messages: ${name}`, svc, comp, want: ["obligation"] }));
// the same for a deadlock: the first job is refused each time, and a later one keeps the only place for good
const holds = component("var n: int[0..2] = 0  var first: K", `if n == 0 { n = 1  first = m  ${NACK} } else if n == 1 { if first == m { n = 2  first = none }  ${NACK} }`);
const stuck: LedgerProgram[] = ([
  ["one message", plain + service(DL(2), "property p: never jobs!Ack"), holds],
  ["with a loss", plain + service(`${DL(2)}, loss 1 on jobs`, "property p: never jobs!Ack"), holds],
  // (one instant and no more: else a message of the clock is always to come)
  ["with time", plain + CLOCK.replace("? Tick -> I", "? Tick -> E") + service(DL(2), "property p: never jobs!Ack", { ports: "provides clk: Clk", time: LAG }), holds.replace(/\}$/, `${tick} }`)],
  ["with a timeline", line(plain + service(DL(2), "property p: never jobs!Ack")), lined(holds)],
] as const).map(([name, svc, comp]) => ({ name: `a deadlock after the ends of unseen messages: ${name}`, svc, comp, want: ["deadlock"] }));

// a message that comes back has a date or an ordered value, which the counterexample writes as `viz run` reads it: the body of the program
// "a new body after a dead letter that nobody saw", in each of the builders that write one
const again = component("var g: int[0..3] = 0  var s: set K max 1", `if g == 0 { g = 1  ${NACK} } else if g == 1 and b { g = 2  add m to s  ${NACK} } else if g == 2 { if m in s and not b { send bell!Gone }  g = 3  ${ACK} } else { g = 3  ${ACK} }`, "", "on jobs[m]?Job(b, d)");
const bodies = (d: string, o: { ports?: string; time?: string } = {}, more = "") => `${KEYS}${more}${deliver({ body: `b: bool, d: ${d}` })}${BELL}${service(DL(2), "property p: never bell!Gone", { ...o, ports: `${RING} ${o.ports ?? ""}` })}`;
const written: LedgerProgram[] = ([
  ["a date", bodies("Day[0..1]", {}, "type Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00\n"), again],
  ["an ordered value, with time", bodies("ordered", { ports: "provides clk: Clk", time: LAG }, CLOCK), again.replace(/\}$/, `${tick} }`)],
  ["an ordered value, with a timeline", line(bodies("ordered")), lined(again)],
  ["an ordered value", bodies("ordered"), again],
] as const).map(([name, svc, comp]) => ({ name: `a message that comes back has ${name}`, svc, comp, want: ["property"] }));

// an instant or a value of a timeline has no value while its message waits (R0): any number of such messages wait, and the search ends
const TL = "type H = timeline\n", WHEN = "t: time[0s .. 5s]", AT = "t: H[0..5]", HEAD = "on jobs[m]?Job(t)", timed = (job: string, vars = "") => component(vars, job, "", HEAD);
const waits: LedgerProgram[] = ([
  ["an instant, always Ack", KEYS + deliver({ body: WHEN }) + service(RD, "property p: never jobs!Nack", { time: LAG }), timed(ACK), "proved"],
  ["an instant, always Nack, given up unseen", KEYS + deliver({ body: WHEN }) + service(DL(2), "property p: never jobs!Ack", { time: LAG }), timed(NACK), "proved"],
  ["an instant, late at its one delivery", KEYS + deliver({ body: WHEN }) + service(DL(1), "property p: never jobs~DeadLetter", { time: LAG }), timed(ACK), "property"],
  ["an instant, the dead letter seen", KEYS + deliver({ body: WHEN }) + service(DL(1), "property p: after jobs!Nack never jobs~DeadLetter", { time: LAG }), timed(ACK), "proved"],
  ["a timeline value, always Ack", TL + KEYS + deliver({ body: AT }) + service(RD, "property p: never jobs!Nack"), timed(ACK), "proved"],
  ["a timeline value, outside its window at its one delivery", TL + KEYS + deliver({ body: AT }) + service(DL(1), "property p: never jobs~DeadLetter"), timed(ACK), "property"],
  ["a timeline value, always Nack", TL + KEYS + deliver({ body: AT }) + service(DL(2), "property p: never jobs!Ack"), timed(NACK), "proved"],
  ["a timeline value and a body, read after the message was forgotten", TL + KEYS + deliver({ body: `b: bool, ${AT}` }) + BELL + service(DL(2), "property p: never bell!Gone", { ports: RING }),
    component("var g: int[0..3] = 0  var s: set K max 1", `if g == 0 { g = 1  ${NACK} } else if g == 1 and b { g = 2  add m to s  ${NACK} } else if g == 2 { if m in s and not b { send bell!Gone }  g = 3  ${ACK} } else { g = 3  ${ACK} }`, "", "on jobs[m]?Job(b, t)"), "property"],
] as const).map(([name, svc, comp, want]) => ({ name: `R0: ${name}`, svc, comp, want: [want] }));

const DEAD_EACH = "property p: for each k:";
const respond: LedgerProgram[] = [
  { name: "an answer owed after the dead letter", svc: plain + service(DL(1), `${DEAD_EACH} after jobs[k]~DeadLetter respond jobs[k]!Ack`), comp: ALWAYS, want: ["obligation"] },
  { name: "a dead letter seen by its key", svc: plain + service(DL(1), `${DEAD_EACH} never jobs[k]~DeadLetter`), comp: ALWAYS, want: ["property"] },
  { name: "an Ack owed after a Nack", svc: plain + service(DL(2), `${DEAD_EACH} after jobs[k]!Nack respond jobs[k]!Ack`), comp: ALWAYS, want: ["obligation"] },
  { name: "a dead letter seen by its key beside another obligation", svc: calls + service(DL(1), `${OWED}  property r: for each k: after jobs[k]~DeadLetter never jobs[k]!Ack`, { ports: desk }), comp: refuseAll, want: ["obligation"] },
  { name: "the dead letter owed after the first Nack of two: the broker may never deliver again", svc: plain + service(DL(2), `${DEAD_EACH} after jobs[k]!Nack respond jobs[k]~DeadLetter`), comp: ALWAYS, want: ["obligation"] },
  { name: "nothing says how soon the broker gives up", svc: plain + CLOCK + service(DL(1), "property p: after jobs!Nack respond jobs~DeadLetter within 5s", { ports: "provides clk: Clk", time: LAG }), comp: component("", NACK, tick), want: ["property"] },
  { name: "the same of a worker that never says Nack", svc: plain + CLOCK + service(DL(1), "property p: after jobs!Nack respond jobs~DeadLetter within 5s", { ports: "provides clk: Clk", time: LAG }), comp: component("", ACK, tick), want: ["proved"] },
];

/** The job k1 is refused and nothing names it but the body of k2, which is kept; the component learns the key from that body later (`x`), and answers `Ack` to a job of it
 *  for which `test` holds. */
const learned = (test: string): string => component("var st: int[0..3] = 0  var last: K  var b1: K  var x: K", `if st == 0 and m != b { last = m  b1 = b  st = 1  ${NACK} }
    else { if st == 1 and m != last and b == last and m != b1 and b1 != last { last = m  st = 2  ${NACK} }
    else { if st == 2 and m == last { x = b  st = 3  last = none  ${NACK} }
    else { if st == 3 and m == x${test} { ${ACK} } else { ${NACK} } } } }`, "", "on jobs[m]?Job(b)");
const inBody = `type K = opaque\n${deliver({ body: "b: K" })}`, NEVER = "property p: never jobs!Ack", REACH = "goal g: reach jobs!Ack";
const MORE = "contract More { key m: K  message Go(b: K)  message Ack  message Nack  queue 1  protocol { initial R  R ? Go -> W  W ! Ack -> D  W ! Nack -> R } }\n";
const keyAlone: LedgerProgram[] = [
  // the broker never sends a job of k1 with another body: no run has it, and the search that forgets nothing has no end
  { name: "a key that only a body names: another job of it is no run", svc: inBody + service(RD, REACH), comp: learned(" and b != b1"), want: ["limit"], second: true },
  { name: "the same, as a property", svc: inBody + service(RD, NEVER), comp: learned(" and b != b1"), want: ["limit"], second: true },
  { name: "a key that only a body names: its own job comes back", svc: inBody + service(RD, REACH), comp: learned(" and b == b1"), want: ["proved"] },
  { name: "the same, as a property that it breaks", svc: inBody + service(RD, NEVER), comp: learned(" and b == b1"), want: ["property"] },
  { name: "the same, with dead_letter", svc: inBody + service(DL(2), NEVER), comp: learned(" and b == b1"), want: ["property"] },
  // the broker has given k1 up, which nobody sees, and a new job of it comes
  { name: "a new job of a key that only a body names, after a give-up that nobody saw", svc: `${plain}${MORE}${service(`${DL(1)}, redeliver on more`, NEVER, { ports: "provides more: More max 1" })}`,
    comp: component("var st: int[0..3] = 0  var last: K  var x: K", `if st == 3 and m == x { ${ACK} } else { if st == 0 { last = m  st = 1 }  ${NACK} }`,
      "on more[m]?Go(b) { if st == 1 and b == last and m != b { last = m  st = 2 } else { if st == 2 and m == last { x = b  st = 3  last = none } }  send more[m]!Nack }"), want: ["property"] },
  // k2 waits with the key k1 in its body, k1 is refused and nothing else names it; k1 comes back while k2 still waits, and k2 then tells that it was k1
  { name: "a key that the body of a waiting message names comes back before that message", svc: inBody + service(RD, NEVER), want: ["property"],
    comp: component("var st: int[0..3] = 0  var last: K  var y: K", `if st == 0 and m != b { last = m  y = b  st = 1  ${NACK} }
    else { if st == 1 and m == y { y = none  st = 2  ${NACK} }
    else { if st == 2 and m != last { y = m  st = 3  ${NACK} }
    else { if st == 3 and m == last and b == y { ${ACK} } else { ${NACK} } } } }`, "", "on jobs[m]?Job(b)") },
  // a late copy of a refused job comes while another job, on its way, has the only place
  { name: "a late copy needs no place", svc: plain + service(`${RD}, dup 1 on jobs`, NEVER), comp: ALWAYS, want: ["proved"] },
  // the component speaks first, to k1 while the broker keeps a job of it: that ends no wait of the job, and the broker still sends no other
  { name: "a component that speaks first to a key that the broker keeps", svc: `type K = opaque\n${deliver({ body: "b: K", queue: 3, messages: "message Hello", more: "Ready ! Hello -> Said  Said ! Ack -> Done  Said ! Nack -> Ready" })}contract More { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> X  X ! Ok -> E } }
${service(RD, REACH, { ports: "provides more: More" })}`, comp: component("var st: int[0..4] = 0  var last: K  var b1: K  var x: K", `if st == 0 and m != b { last = m  b1 = b  st = 1  ${NACK} }
    else { if st == 1 and m != last and b == last and m != b1 and b1 != last { last = m  st = 2  ${NACK} }
    else { if st == 2 and m == last { x = b  st = 3  last = none  ${NACK} }
    else { if st == 4 and m == x and b != b1 { ${ACK} } else { ${NACK} } } } }`, "on more?Go { if st == 3 { st = 4  send jobs[x]!Hello  send jobs[x]!Nack }  send more!Ok }", "on jobs[m]?Job(b)"), want: ["limit"] },
  // two opaque types share the names of the search: a body with the name of a waiting key says nothing of that key
  { name: "a key and a body with one name", svc: `${KEYS}type Body = opaque\n${deliver({ body: "b: Body" })}${service(DL(3), "property a: at_most 2 jobs?Job")}`, comp: component("var last: K", `last = m  ${NACK}`, "", "on jobs[m]?Job(b)"), want: ["property"] },
];

// The key of a forgotten job has its name in one place alone (step.ts, hasKey), and the job comes back. Without that return each of these is "proved".
// k1 is refused, then k2 whose body is k1; `Ask` lets the client say `Go` from then on, when k1 is forgotten, and `x` is k1. k2 comes again with x, and the
// component forgets both. Now only what a copy of `Go` is made of names k1: the next job is k1 if the copy says so, and its `Ok` finds no place, since the client
// has not taken the first one (it would have, before another `Go`). Any other job on the way ends it.
const kept = (n: number): string => `if st == 0 and m != b { last = m  st = 1  ${NACK} }
    else { if st == 1 and m != last and b == last { last = m  st = 2  ${NACK}  send adm!Ask }
    else { if st == ${n} and m == last and b == x { last = none  x = none  st = ${n + 1}  ${NACK} }
    else { if st == ${n + 1} { x = m  st = ${n + 2} } else { st = 7  last = none  x = none }  ${NACK} } } }`;
const copied = (contract: string, n: number, rest: string): Omit<LedgerProgram, "name" | "want"> => ({ svc: KEYS + deliver({ body: "b: K" }) + contract + service(`${RD}, dup 1 on adm`, "", { ports: "provides adm: Adm" }),
  comp: component("var st: int[0..7] = 0  var last: K  var x: K", kept(n), rest, "on jobs[m]?Job(b)") });
const oneName: LedgerProgram[] = [
  { name: "a key that only the last message of another port names", want: ["queue_full"],
    ...copied("contract Adm { message Ask  message Go(k: K)  message Ok  queue 1  protocol { initial S  S ! Ask -> I  I ? Go -> W  W ! Ok -> I } }\n", 3,
      "on adm?Go(k) { if st == 2 { x = k  st = 3  send adm!Ok } else { if st == 5 and k == x { st = 6  send adm!Ok } } }") },
  // `Ping` overtakes the copy and is the last message now. (Two `Ok`, and a queue of 3: a copy of `Ask` that overtakes it leaves the `Ask` on its way)
  { name: "a key that only a message on its way to another port names", want: ["queue_full"],
    ...copied("contract Adm { message Ask  message Go(k: K)  message Ping  message Ok  queue 3  order none  protocol { initial S  S ! Ask -> I  I ? Go -> W  W ? Ping -> X  X ! Ok -> V  W ! Ok -> V  V ! Ok -> I } }\n", 4,
      "on adm?Go(k) { if st == 2 { x = k  st = 3 } else { if st == 6 and k == x { st = 7  send adm!Ok  send adm!Ok } } }  on adm?Ping { if st == 3 { st = 4  send adm!Ok  send adm!Ok } }") },
  // k1 is learned from the body of `more`, and a set has it. Then a message of `more` that names itself has that port, and another job that of `jobs`, before k1 comes back
  { name: "a key that only a set names", want: ["property"], svc: KEYS + deliver() + MORE + service(`${RD}, redeliver on more`, "property p: never jobs!Ack", { ports: "provides more: More max 1" }),
    comp: component("var st: int[0..6] = 0  var last: K  var x: set K max 1", `if st == 5 and m in x { ${ACK} } else { if st == 0 { last = m  st = 1 } else { if st == 4 and not (m in x) { st = 5 } else { st = 6 } }  ${NACK} }`,
      `on more[m]?Go(b) { if st == 3 and b == m and not (m in x) { st = 4 } else {
      if st == 1 and b == last and m != b { last = m  st = 2 } else { if st == 2 and m == last { add b to x  st = 3  last = none } else { if st == 3 { st = 6 } } }  send more[m]!Nack } }`) },
  // the conversation of `desk` has the name of k1, and its key is of another type: that says nothing of k1
  { name: "a forgotten key and the key of another port with one name", want: ["property"], svc: `${KEYS}type D = opaque\n${deliver({ body: "d: D" })}contract Desk { key d: D  message Hello  message Bye  queue 1  protocol { initial I  I ? Hello -> O  O ! Bye -> E } }
${service(RD, "property p: at_most 3 jobs?Job", { ports: "provides desk: Desk max 1" })}`, comp: component("var last: K", `last = m  ${NACK}`, "on desk[d]?Hello { }", "on jobs[m]?Job(d)") },
];

// the component says Ack, then Nack: the broker takes the Nack first, and gives the job up, only where an answer may overtake another
const overtaking = (faults: string, most: string, none = false): Pick<LedgerProgram, "svc" | "comp"> => ({ svc: KEYS + deliver({ ack: "After", more: "After ! Nack -> Done", queue: 2, none }) + service(`${DL(1)}${faults}`, `property p: ${most} jobs~DeadLetter`), comp: component("", `${ACK}  ${NACK}`) });
const orders: LedgerProgram[] = [
  { name: "an answer after another, in order", ...overtaking("", "never"), want: ["proved"] },
  { name: "an answer overtakes another: reorder", ...overtaking(", reorder 1 on jobs", "never"), want: ["property"] },
  { name: "an answer overtakes another: order none", ...overtaking("", "never", true), want: ["property"] },
  { name: "one reorder is one overtaking", ...overtaking(", reorder 1 on jobs", "at_most 1"), want: ["proved"] },
  { name: "two reorders are two", ...overtaking(", reorder 2 on jobs", "at_most 1"), want: ["property"] },
];

// the queue of k1 is full of what is left of its first answers, while k2 has the only place: the one conversation more of Lemma C. The broker takes the first Nack and
// gives the job up, so the second Nack is of no message, and stays on its way until k1 is answered again. Without `+ 1` each search says "proved"
const stale = (says: string, last: string) => `if n == 0 { n = 1  first = m  ${says} } else if n == 1 and m != first { n = 2  ${last} } else if n == 2 and m == first { n = 3  ${says} } else { ${last} }`;
const SECOND = "Second ! Nack -> Ready", STALE = "var n: int[0..3] = 0  var first: K", TWICE = `${NACK}  ${NACK}`;
const leftovers: LedgerProgram[] = ([
  ["two refusals", { nack: "Second", more: SECOND }, component(STALE, stale(TWICE, ACK))],
  // (contracts with more than those of Deliver: other answers, another first message, more after the Ack)
  ["and a note before them", { queue: 2, messages: "message Note", more: `Working ! Note -> Noted  Noted ! Nack -> Second  ${SECOND}` }, component(STALE, stale(`send jobs[m]!Note  ${TWICE}`, ACK))],
  ["the answer to another message", { messages: "message Alt", more: `Ready ? Alt -> Other  Other ! Ack -> Done  Other ! Nack -> Second  ${SECOND}` }, component(STALE, ACK, `on jobs[m]?Alt { ${stale(TWICE, ACK)} }`)],
] as const).map(([name, contract, comp]) => ({ name: `a queue full of what is left: ${name}`, svc: KEYS + deliver(contract) + service(DL(1), ""), comp, want: ["queue_full"] }));
leftovers.push({ name: "a queue full of what is left: a new job after the Ack", svc: KEYS + deliver({ ack: "After", more: "After ! Nack -> Done  After ? Job -> Working" }) + service(DL(1), ""), comp: component("", `${ACK}  ${NACK}`), want: ["queue_full"] });

// what a run of `viz run` tells and no result here does: a key that another event of a rule has named without `for each`, and a job whose copy is left when it is given up
const GO = "contract Adm { message Go(k: K)  queue 1  protocol { initial I  I ? Go -> I } }\n";
const told: LedgerProgram[] = [
  { name: "a body that names the key of a later job, in a rule without for each", svc: KEYS + deliver({ body: "b: K" }) + GO + service(`${DL(2)}, dup 1 on jobs`, "property p: jobs?Job(b) precedes each adm?Go(b)", { ports: "provides adm: Adm" }), comp: component("", NACK, "on adm?Go(k) { }", "on jobs[m]?Job(b)"), want: ["property"] },
  { name: "a copy of a job that is given up, whose key comes back", svc: KEYS + deliver() + GO + service(`${DL(2)}, dup 1 on jobs`, "property p: for each k: after jobs[k]~DeadLetter never jobs[k]!Ack", { ports: "provides adm: Adm" }), comp: component("var b: bool = false", `if b { ${ACK} } else { b = true  ${NACK} }`, "on adm?Go(k) { }"), want: ["property"] },
];

// the rules of a broker hold for its ports only: `work` has the messages of `Deliver`, and no broker
const beside = (work: string, faults: string, rule: string, rest: string, job = ACK): Omit<LedgerProgram, "name" | "want"> =>
  ({ svc: KEYS + deliver() + `contract Work { key w: K  message Job  message Ack  message Nack${/More/.test(work) ? "  message More" : ""}  queue 1  protocol { initial Ready  Ready ? Job -> Working  ${work} } }\n` + service(`${DL(1)}${faults}`, rule, { ports: "provides work: Work max 1" }), comp: component("", job, rest) });
const others: LedgerProgram[] = [
  { name: "an answer after the Ack finds no place", svc: KEYS + deliver({ ack: "After", messages: "message Note", more: "After ! Note -> Done" }) + service(DL(1), ""), comp: component("", `${ACK}  send jobs[m]!Note`), want: ["queue_full"] },
  { name: "no broker: the last answer needs a place too", ...beside("Working ! Nack -> Late  Late ! Ack -> Done", "", "", "on work[m]?Job { send work[m]!Nack  send work[m]!Ack }"), want: ["queue_full"] },
  { name: "no broker: what comes after an Ack is of the same conversation", ...beside("Working ! Ack -> After  After ? More -> Late  Late ! Nack -> Ready", "", "property p: for each k: at_most 1 work[k]!Nack", "on work[m]?Job { send work[m]!Ack }  on work[m]?More { send work[m]!Nack }"), want: ["property"] },
  { name: "no broker: a dup copies a message that was sent", ...beside("Working ! Ack -> Done  Working ! Nack -> Ready", ", dup 1 on work", "property p: for each k: work[k]?Job precedes each work[k]!Ack", "on work[m]?Job { send work[m]!Ack }"), want: ["queue_full"] },
  { name: "an answered job with an instant, whose Ack is lost", svc: KEYS + CLOCK + deliver({ body: "at: time[0s .. 5s]" }) + service(`${DL(2)}, loss 1 on jobs`, "property p: for each k: after jobs[k]!Ack never jobs[k]~DeadLetter", { ports: "provides clk: Clk", time: LAG, dedup: true }), comp: component("", ACK, tick, "on jobs[m]?Job(at)"), want: ["property"] },
];

// A port with no broker beside the jobs: the order of its messages, and the place of a copy that overtakes its message
const two = (messages: string, queue: number, protocol: string): string => `${KEYS}${deliver()}contract Two { message Go  message ${messages}  queue ${queue}  order none  protocol { ${protocol} } }\n`;
const unordered: LedgerProgram[] = [
  { name: "a message of a port with no broker overtakes another, is rejected, and the answer to it never comes", svc: two("Next  message End", 2, "initial I  I ! Go -> J  J ! Next -> X  X ? End -> E") + service(RD, "property p: after two?Go respond two!End", { ports: "requires two: Two" }), comp: component("", ACK, "on two?Go { }  on two?Next { send two!End }"), want: ["obligation"] },
  { name: "a copy of a request overtakes it and is taken for it: the request left on its way takes no place", svc: two("Ask", 1, "initial I  I ? Ask -> W  W ! Go -> X  X ? Ask -> Y  Y ! Go -> E") + service(`${RD}, dup 1 on two`, "", { ports: "requires two: Two" }), comp: component("var n: int[0..2] = 0", `if n == 0 { n = 1  send two!Ask }  ${ACK}`, "on two?Go { if n == 1 { n = 2  send two!Ask } }"), want: ["proved"] },
  { name: "a copy that overtakes its message is the message: the peer that drops copies takes the request", svc: `contract Start { message Now  queue 1  protocol { initial I  I ? Now -> E } }
contract Call { message Ask  message Go  queue 1  idempotent Ask  order none  protocol { initial I  I ? Ask -> W  W ! Go -> E } }
service S { provides start: Start  requires call: Call  faults { dup 1 on call }  property p: after call!Ask respond call?Go }`, comp: "component C for S { on start?Now { send call!Ask }  on call?Go { } }", want: ["proved"] },
];

// What a component says first, and what comes back of a message kept beside others like it
const HELLO = { queue: 3, messages: "message Hello", more: "Ready ! Hello -> Said  Said ! Ack -> Done  Said ! Nack -> Ready" };
const later: LedgerProgram[] = [
  { name: "an Ack that the component says of itself does not settle the refused job: its next refusal is the last", svc: KEYS + deliver(HELLO) + BELL + ADM + service(DL(2), "property p: bell!Gone precedes each jobs~DeadLetter", { ports: `${RING}  provides adm: Adm` }), comp: component("var st: int[0..4] = 0  var x: K", `if st == 0 { st = 1  x = m  ${NACK} } else if st == 2 and m == x { st = 3  ${NACK} } else if st == 3 and m == x { st = 4  send bell!Gone  ${NACK} } else { ${ACK} }`, "on adm?Go { if st == 1 { st = 2  send jobs[x]!Hello  send jobs[x]!Ack } }"), want: ["property"] },
  { name: "the component speaks first to a job while another one takes the place", svc: KEYS + deliver(HELLO) + BELL + service(RD, "", { ports: RING }), comp: component("var x: K", `if x == none { x = m  ${NACK} } else if x != m { send jobs[x]!Hello  ${ACK} } else { ${ACK} }`), want: ["too_many_conversations"] },
  { name: "dedup: four refused jobs are given up after the last refusal, each from its own record", svc: plain + ADM + service(DL(2), "goal p: reach adm?Go, jobs~DeadLetter, jobs~DeadLetter, jobs~DeadLetter, jobs~DeadLetter", { ports: "provides adm: Adm", dedup: true }), comp: component("var g: int[0..4] = 0", `if g < 4 { g = g + 1  ${NACK} } else { ${ACK} }`, "on adm?Go { g = 4 }"), want: ["proved"], second: true },
  { name: "dedup: three refused jobs are given up, and no more", svc: plain + service(DL(2), "property p: at_most 3 jobs~DeadLetter", { dedup: true }), comp: first(3), want: ["proved"], second: true },
];

// Rule 9: the Ack of a delivery, when a later step sends it than the one that took the delivery. No verdict of a plain `never p~DeadLetter` needs the rule (where
// such a worker may be late, the broker may give the job up before that step too), and one that asks what came before the dead letter does (`lateOrders`, below): the runs
// of ANSWERS in test/broker-gates.ts hold the rule step by step, and these programs are walked
const HOLD = "x = m", AT_GO = "on adm?Go { if x != none { send jobs[x]!Ack  x = none } }", GO_IN = { ports: "provides adm: Adm" }, GOES = plain + ADM.replace("I ? Go -> E", "I ? Go -> I");
const NONE_DEAD = "property p: never jobs~DeadLetter", held = component("var x: K", HOLD, AT_GO), thenNack = component("var x: K  var n: bool = false", `if n { ${NACK} } else { n = true  ${HOLD} }`, AT_GO), heldOnce = component("var x: K  var n: bool = false", `if n { ${ACK} } else { n = true  ${HOLD} }`, AT_GO);
const START = "contract Start { message Go(k: K)  queue 1  protocol { initial I  I ? Go -> E } }\n", SPEAKS = { queue: 4, messages: "message Hello", more: "Ready ! Hello -> Said  Said ? Job -> Working" };
const speaks = component("var g: bool = false  var x: K", `if g { ${ACK} } else { x = m }`, "on start?Go(k) { if x == none { send jobs[k]!Hello } }  on adm?Go { g = true  if x != none { send jobs[x]!Ack  x = none } }");
const late: LedgerProgram[] = [
  { name: "late Ack: a later step", svc: GOES + service(DL(1), NONE_DEAD, GO_IN), comp: held, want: ["property"] },
  { name: "late Ack: of two deliveries", svc: GOES + service(DL(2), NONE_DEAD, GO_IN), comp: held, want: ["property"] },
  { name: "late Ack: none, the step of the delivery answers", svc: GOES + service(DL(1), NONE_DEAD, GO_IN), comp: component("", ACK, "on adm?Go { }"), want: ["proved"] },
  { name: "late Ack: the step of another job", svc: plain + service(DL(1), NONE_DEAD, { max: 2 }), comp: component("var x: K", `if x == none { ${HOLD} } else { send jobs[x]!Ack  x = none  ${ACK} }`), want: ["property"] },
  { name: "late Ack: another port with the key of the job", svc: `${plain}contract Ask { key k: K  message Q  message R  queue 1  protocol { initial I  I ? Q -> W  W ! R -> E } }\n${service(DL(1), NONE_DEAD, { ports: "requires ask: Ask max 1" })}`, comp: component("", "send ask[m]!Q", "on ask[k]?R { send jobs[k]!Ack }"), want: ["property"] },
  { name: "late Ack: a timer", svc: plain + service(DL(1), NONE_DEAD, { time: LAG }), comp: component("var x: K  timer t", `if x == none { ${HOLD}  start t after 1s }`, "on t { send jobs[x]!Ack  x = none }"), want: ["property"] },
  { name: "late Ack: a Nack is none", svc: GOES + service(DL(1), NONE_DEAD, GO_IN), comp: held.replace("!Ack", "!Nack"), want: ["property"] },
  { name: "late Ack: beside a loss", svc: GOES + service(`${DL(1)}, loss 1 on jobs`, NONE_DEAD, GO_IN), comp: heldOnce, want: ["property"] },
  { name: "late Ack: beside a dup", svc: GOES + service(`${DL(1)}, dup 1 on jobs`, NONE_DEAD, GO_IN), comp: held, want: ["property"] },
  { name: "late Ack: beside a dup, with a delivery left", svc: GOES + service(`${DL(2)}, dup 1 on jobs`, NONE_DEAD, GO_IN), comp: held, want: ["property"] },
  { name: "late Ack: no dead letter", svc: GOES + service(RD, "", GO_IN), comp: held, want: ["proved"] },
  // rules 10 and 11: the late Ack comes after all, unless the broker took in order what was sent after it
  { name: "late Ack: then refused", svc: GOES + service(DL(3), NONE_DEAD, GO_IN), comp: thenNack, want: ["property"] },
  { name: "late Ack: then refused, order none", svc: KEYS + deliver({ none: true }) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(DL(3), NONE_DEAD, GO_IN), comp: thenNack, want: ["property"] },
  { name: "late Ack: then refused, a reorder", svc: GOES + service(`${DL(3)}, reorder 1 on jobs`, NONE_DEAD, GO_IN), comp: thenNack, want: ["property"] },
  { name: "late Ack: then refused by a copy", svc: GOES + service(`${DL(3)}, dup 2, loss 1 on jobs`, NONE_DEAD, GO_IN), comp: thenNack, want: ["property"] },
  { name: "late Ack: then refused by a copy, a reorder", svc: GOES + service(`${DL(3)}, dup 3, loss 1 on jobs, reorder 1 on jobs`, NONE_DEAD, GO_IN), comp: thenNack, want: ["property"] },
  { name: "late Ack: then refused after another message, a reorder", svc: KEYS + deliver({ queue: 2, messages: "message Fin", more: "Working ! Fin -> Told  Told ! Nack -> Ready" }) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(`${DL(3)}, reorder 1 on jobs`, NONE_DEAD, GO_IN), comp: thenNack.replace(NACK, `send jobs[m]!Fin  ${NACK}`), want: ["property"] },
  { name: "late Ack: behind another message", svc: KEYS + deliver({ queue: 2, messages: "message Fin", more: "Working ! Fin -> Told  Told ! Ack -> Done" }) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(DL(2), NONE_DEAD, GO_IN), comp: component("var x: K", HOLD, AT_GO.replace("send jobs[x]!Ack", "send jobs[x]!Fin  send jobs[x]!Ack")), want: ["property"] },
  { name: "late Ack: behind another message, order none", svc: KEYS + deliver({ none: true, queue: 2, messages: "message Fin", more: "Working ! Fin -> Told  Told ! Ack -> Done" }) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(DL(2), NONE_DEAD, GO_IN), comp: component("var x: K", HOLD, AT_GO.replace("send jobs[x]!Ack", "send jobs[x]!Fin  send jobs[x]!Ack")), want: ["property"] },
  // what is still to come beside a mark, when nobody asks the component any more (`Go` comes once)
  { name: "late Ack: beside a job that is held for good", svc: plain + ADM + service(DL(3), NONE_DEAD, GO_IN), comp: held, want: ["deadlock"] },
  { name: "late Ack: the component still owes a message after it", svc: KEYS + deliver({ messages: "message Fin", ack: "After", more: "After ! Fin -> Done" }) + ADM + service(DL(3), NONE_DEAD, GO_IN), comp: held, want: ["deadlock"] },
  // a broker that never takes the late `Ack` sends the job again for ever: is anything to come of that? The component refuses the job; handles it; has a record of it; or handles it, but the broker took a message that was sent after the Ack
  ...([["it waits for another message", "message More", "After ? More -> Done", "", {}, "deadlock"], ["it handles the job again", "message More", "After ? More -> Done  After ? Job -> Working", "", {}, "deadlock"], ["it has a record of the job", "message More", "After ? More -> Done  After ? Job -> Working", "", { dedup: true }, "deadlock"],
    ["refused, and it handles the job again", "message More  message Fin", "After ! Fin -> Rest  Rest ? More -> Done  Rest ? Job -> Working", "  send jobs[x]!Fin", {}, "deadlock"]] as const).map(([name, messages, more, fin, opts, want]): LedgerProgram => ({ name: `late Ack: ${name}`,
    svc: KEYS + deliver({ messages, ack: "After", more, queue: 2 }) + ADM + service(RD, "", { ...GO_IN, max: 2, ...opts }), comp: component("var x: K", "x = m", `on jobs[m]?More { }  on adm?Go { if x != none { send jobs[x]!Ack${fin}  x = none } }`), want: [want] })),
  { name: "late Ack: it handles the job again, beside a port with records", svc: KEYS + deliver({ messages: "message More", ack: "After", more: "After ? More -> Done  After ? Job -> Working", queue: 2 }) + ADM + service(`${RD}, redeliver on other`, "", { ports: `${GO_IN.ports}  provides other: Deliver max 1 dedup`, max: 2 }),
    comp: component("var x: K", "x = m", "on jobs[m]?More { }  on other[m]?Job { }  on other[m]?More { }  on adm?Go { if x != none { send jobs[x]!Ack  x = none } }"), want: ["deadlock"] },
  // the component may speak first, so the port forgets nothing (R1), and the marked job that waits stays in the state; and where it alone speaks first, no client opens, and there is no job
  { name: "late Ack: the component may speak first", svc: KEYS + deliver(SPEAKS) + ADM + START + service(DL(2), "", { ports: "provides adm: Adm  provides start: Start" }), comp: speaks, want: ["proved"] },
  { name: "the component alone speaks first: no job comes", svc: KEYS + deliver(SPEAKS).replace("Ready ? Job -> Working  ", "") + ADM + START + service(DL(2), "goal g: reach jobs?Job", { ports: "provides adm: Adm  provides start: Start" }), comp: speaks, want: ["unreachable_goal"] },
  // with this contract the client sends nothing: it is not the one of `Deliver`, though it has the same answers, and a full queue is a run of it (Lemma T is not for it)
  { name: "the component alone speaks first, and gives the answer too", svc: KEYS + deliver({ queue: 2, messages: "message Hello", more: "Ready ! Hello -> Working" }).replace("Ready ? Job -> Working  ", "").replace("  message Job", "") + START.replace("I ? Go -> E", "I ? Go -> I") + service(RD, "", { ports: "provides start: Start" }),
    comp: component("", "send jobs[k]!Hello  send jobs[k]!Nack", "", "on start?Go(k)"), want: ["queue_full"] },
  { name: "late Ack: no broker", svc: GOES + service("", "", GO_IN), comp: held, want: ["proved"] },
  { name: "late Ack: the record of dedup answers", svc: plain + service(`${DL(2)}, loss 1 on jobs`, NONE_DEAD, { dedup: true }), comp: component("", ACK), want: ["proved", "property"] },
];

// Rule 10: the broker takes the late Ack while the component has the job again, and the next job of the key comes. The first two were proved before the rule, and a broker breaks them. In the third the
// late Ack may still come, so that the client's next job is still to come, and with it an answer that the component owes on another port (Is anything to come?)
const comes: LedgerProgram[] = [
  { name: "the late Ack comes after all: the next job of the key is rejected and given up", svc: KEYS + deliver({ body: "b: int[1..2]" }) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(DL(3), "property p: for each k: always first(jobs[k]~DeadLetter(b): b) <= 1", GO_IN),
    comp: component("var n: int[0..3] = 0  var x: K", `if b == 2 { ${ACK} } else if n == 0 { n = 1  x = m } else if n == 1 { n = 2  ${NACK} } else { n = 3 }`, "on adm?Go { if n == 1 and x != none { send jobs[x]!Ack  x = none } }", "on jobs[m]?Job(b)"), want: ["property"] },
  { name: "the late Ack comes after all: another message of the key after a refusal", svc: KEYS + deliver({ messages: "message Note", more: "Ready ? Note -> Working" }) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(RD, "property p: for each k: after jobs[k]!Nack never jobs[k]?Note", GO_IN),
    comp: component("var n: int[0..2] = 0  var h: bool = false  var x: K", `if n == 0 { n = 1  h = true  x = m } else if n == 2 { ${NACK} } else { if m != x { n = 2 }  ${ACK} }`, `on jobs[m]?Note { if m != x { n = 2 }  ${ACK} }  on adm?Go { if h { h = false  send jobs[x]!Ack } }`), want: ["property"] },
  { name: "the same, of a job that the search forgot", svc: KEYS + deliver({ messages: "message Note", more: "Ready ? Note -> Working" }) + BELL + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(RD, "property p: never bell!Gone", { ports: `provides adm: Adm ${RING}` }),
    comp: component("var n: int[0..4] = 0  var x: K", `if n == 0 { n = 1  x = m } else if n == 2 { n = 3  ${NACK} } else if n == 3 { n = 4  x = m  ${NACK} } else { ${NACK} }`, `on jobs[m]?Note { if n == 4 and m == x { n = 0  x = none  send bell!Gone }  ${ACK} }  on adm?Go { if n == 1 { n = 2  send jobs[x]!Ack  x = none } }`), want: ["property"] },
  { name: "the same, beside a job that waits alike and has no late Ack", svc: KEYS + deliver({ body: "b: int[1..2]" }) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(`${DL(2)}, loss 1 on jobs`, "property p: always first(jobs~DeadLetter(b): b) <= 1", GO_IN),
    comp: component("var n: int[0..4] = 0  var x: K", `if n == 0 and b == 1 { n = 1  x = m } else if n == 1 and b == 1 { n = 2  ${NACK} } else if n == 2 and b == 1 { n = 3 } else { n = 4  ${ACK} }`, AT_GO, "on jobs[m]?Job(b)"), want: ["property"] },
  // the component waits for the message after its Ack, and refuses the job each time
  { name: "a broker that never takes the late Ack: a deadlock", svc: "type K = opaque\ncontract D { key m: K message Job message Ack message Nack message More queue 1 protocol { initial I I ? Job -> W W ! Ack -> V W ! Nack -> I V ? More -> E } } \ncontract Ask { key k: K message Q message R queue 1 protocol { initial I I ? Q -> W W ! R -> E } } \ncontract Cli { message Want message Rep queue 1 protocol { initial I I ? Want -> W W ! Rep -> E } } \nservice W { provides jobs: D max 1 provides cli: Cli requires ask: Ask max 1 faults { redeliver on jobs }  }",
    comp: "component C for W { var asked: bool = false var done: bool = false on jobs[m]?Job { send ask[m]!Q } on ask[k]?R { send jobs[k]!Ack } on jobs[m]?More { done = true if asked { asked = false send cli!Rep } } on cli?Want { if done { send cli!Rep } else { asked = true } } }", want: ["deadlock"] },
  // (the record has the late Ack, and answers with it: rule 12. It was a deadlock before)
  { name: "the same, of a job with a record", svc: "type K = opaque\ncontract D { key m: K message Job message Ack message Nack message More queue 1 protocol { initial I I ? Job -> W W ! Ack -> V W ! Nack -> I V ? More -> E V ? Job -> W } }\ncontract Ask { key k: K message Q message R queue 1 protocol { initial I I ? Q -> W W ! R -> E } }\ncontract Cli { message Want message Rep queue 1 protocol { initial I I ? Want -> W W ! Rep -> E } }\nservice W { provides jobs: D max 1 dedup provides cli: Cli requires ask: Ask max 1 faults { redeliver on jobs }  }",
    comp: "component C for W { var asked: bool = false var done: bool = false on jobs[m]?Job { send ask[m]!Q } on ask[k]?R { send jobs[k]!Ack } on jobs[m]?More { done = true if asked { asked = false send cli!Rep } } on cli?Want { if done { send cli!Rep } else { asked = true } } }", want: ["proved"] },
  // (it can handle the job again, but not after its day)
  { name: "the same, of a job whose date has gone by", svc: "type K = opaque\ntype Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00\ncontract D { key m: K message Job(d: Day[0..0]) message Ack message Nack message More queue 1 protocol { initial I I ? Job -> W W ! Ack -> V W ! Nack -> I V ? More -> E V ? Job -> W } }\ncontract Ask { key k: K message Q message R queue 1 protocol { initial I I ? Q -> W W ! R -> E } }\ncontract Cli { message Want message Rep queue 1 protocol { initial I I ? Want -> W W ! Rep -> E } }\nservice W { provides jobs: D max 1 provides cli: Cli requires ask: Ask max 1 faults { redeliver on jobs }  }",
    comp: "component C for W { var asked: bool = false var done: bool = false on jobs[m]?Job(d) { send ask[m]!Q } on ask[k]?R { send jobs[k]!Ack } on jobs[m]?More { done = true if asked { asked = false send cli!Rep } } on cli?Want { if done { send cli!Rep } else { asked = true } } }", want: ["deadlock"] },
  { name: "the late Ack may still come: no deadlock", svc: `${plain}contract Ask { key m: K  message Q  message A  queue 1  protocol { initial I  I ? Q -> X  X ! A -> E } }
service W { provides jobs: Deliver  provides cli: Ask  faults { ${RD} }  ${LAG} }`,
    comp: "component C for W per m: K { var n: int[0..3] = 0  var q: bool = false  timer t  on jobs?Job { if n == 0 { n = 1  start t after 1s } else { n = 3  send jobs!Ack  if q { q = false  send cli!A } } }  on t { n = 2  send jobs!Ack }  on cli?Q { if n == 3 { send cli!A } else { q = true } } }", want: ["proved"] },
];

// What the order of an Ack and a dead letter decides. The first is proved without rule 9. The second is what
// `answer_in_time` (A11) is for, also before the last delivery. The third needs the rule for a delivery that is not the last
const FINAL = `contract Deliver { key m: K  message Job(b: int[1..2])  message Ack  message Nack  message Fin(b: int[0..1])  queue 2  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R  W ! Fin -> F  F ! Ack -> D } }\n`;
const TELLS = { body: "b: int[1..1]", queue: 2, messages: "message More(b: int[0..0])", more: "Working ! More -> Told  Told ! Nack -> Ready" };
const lateOrders: LedgerProgram[] = [
  { name: "an order: the Ack of a later step, and then the dead letter of its job", svc: KEYS + FINAL + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(DL(1), "property p: always last(jobs~DeadLetter(b): b) <= 2 * first(jobs~DeadLetter(b) or jobs!Fin(b): b)", GO_IN),
    comp: component("var n: bool = false  var x: K", `if n { ${ACK} } else { n = true  x = m }`, "on adm?Go { if x != none { send jobs[x]!Fin(0)  send jobs[x]!Ack  x = none } }", "on jobs[m]?Job(b)"), want: ["property"] },
  { name: "an order: Ack, then Nack at the last delivery: the first Ack is in time (A11)", svc: plain + service(DL(2), NONE_DEAD), comp: component("var n: int[0..2] = 0", `if n == 1 { n = 2  ${NACK} } else { if n == 0 { n = 1 }  ${ACK} }`), want: ["proved"] },
  { name: "an order: two refusals after the Ack of a later step", svc: KEYS + deliver(TELLS) + ADM.replace("I ? Go -> E", "I ? Go -> I") + service(DL(3), "property p: for each k: always last(jobs[k]~DeadLetter(b): b) <= 2 * first(jobs[k]~DeadLetter(b) or jobs[k]!More(b): b)", GO_IN),
    comp: component("var n: int[0..3] = 0  var x: K", `if n == 0 { n = 1  x = m } else if n == 1 { n = 2  ${NACK} } else if n == 2 { n = 3  send jobs[m]!More(0)  ${NACK} } else { ${ACK} }`, AT_GO, "on jobs[m]?Job(b)"), want: ["property"] },
  { name: "an order: one refusal after the Ack of a later step", svc: GOES + service(DL(2), "property p: for each k: after jobs[k]!Nack never jobs[k]~DeadLetter", GO_IN),
    comp: component("var n: int[0..2] = 0  var x: K", `if n == 0 { n = 1  x = m } else if n == 1 { n = 2  ${NACK} } else { ${ACK} }`, AT_GO), want: ["property"] },
];

// An answer that is neither Ack nor Nack, and the place where a lost Nack leaves the peer's side (`WORDS` in test/broker-gates.ts reads it in the state)
const NOTED = KEYS + deliver({ queue: 2, messages: "message Note", more: "Working ! Note -> Noted  Noted ! Ack -> Done  Noted ! Nack -> Ready" });
const sides: LedgerProgram[] = [
  { name: "a note at the last delivery is no refusal: the Ack after it counts", svc: NOTED + service(DL(1), NONE_DEAD), comp: component("", `send jobs[m]!Note  ${ACK}`), want: ["proved"] },
  { name: "a note at the last delivery, then the Nack: the dead letter is owed", svc: NOTED + service(DL(1), "property p: for each k: after jobs[k]!Nack respond jobs[k]~DeadLetter"), comp: component("", `send jobs[m]!Note  ${NACK}`), want: ["proved"] },
  { name: "a note, then a Nack that is lost: the peer's side stays at the note", svc: NOTED + service(`${RD}, loss 1 on jobs`, ""), comp: component("var n: bool = false", `if n { ${ACK} } else { n = true  send jobs[m]!Note  ${NACK} }`), want: ["proved"] },
  { name: "the peer's side is where no Ack is taken: with the Ack the message is settled, and it is back at the start", svc: KEYS + deliver({ queue: 2, ack: "Mine", messages: "message Note  message More", more: "Working ! Note -> Noted  Noted ! Nack -> Ready  Mine ? More -> Done" }) + service(`${RD}, loss 1 on jobs`, ""),
    comp: component("var n: bool = false", `if n { ${ACK} } else { n = true  send jobs[m]!Note  ${NACK} }`, "on jobs[m]?More { }"), want: ["proved"] },
  { name: "the component speaks first, and a dup is left: the client has nothing to send again", svc: `${KEYS}${deliver({ ...HELLO, queue: 2 })}contract Adm { message Go(k: K)  queue 1  protocol { initial I  I ? Go -> E } }
${service(`${RD}, dup 1 on jobs`, "", { ports: "provides adm: Adm" })}`, comp: component("", ACK, "on adm?Go(k) { send jobs[k]!Hello  send jobs[k]!Ack }"), want: ["queue_full"] },
  { name: "an external decides what is refused: its answer is asked for, and may be yes", svc: plain + service(DL(1), "property p: never jobs~DeadLetter", { ports: "external ok(k: K): bool" }), comp: component("", `if ok(m) { ${NACK} } else { ${ACK} }`), want: ["property"] },
  { name: "dedup: a record has the answers of its port, and not those of another port with the same key", svc: `${plain}contract Ask { key k: K  message Q  queue 1  protocol { initial I  I ! Q -> E } }
${service(`${RD}, loss 1 on jobs`, "", { ports: "provides ask: Ask max 1", dedup: true })}`, comp: component("", `send ask[m]!Q  ${ACK}`), want: ["queue_full"] },
];

// Each is proved only as far as `answer_in_time` (A11) holds, so each names it. A broker breaks it: the `Ack` of the step comes when the time of its delivery is over, and the broker sent the job again (the first two); or it refuses that `Ack`,
// each time (the third); or the late `Nack` of one delivery ends the time of the next, whose `Ack` is on its way (the fourth)
const inTime: LedgerProgram[] = [
  { name: "answer_in_time: with redeliver alone, the next message of the key",
    svc: "type K = opaque\ncontract D { key m: K message Job message Note message Ack message Nack queue 1 protocol { initial I I ? Job -> W I ? Note -> E W ! Ack -> I W ! Nack -> I } }\nservice W { provides jobs: D max 1 faults { redeliver on jobs } property p: for each k: after jobs[k]!Nack never jobs[k]?Note }",
    comp: "component C for W { var n: int[0..1] = 0 on jobs[m]?Job { if n == 1 { send jobs[m]!Nack } else { n = 1 send jobs[m]!Ack } } on jobs[m]?Note { } }", want: ["proved"] },
  { name: "answer_in_time: before the dead letter, with loss any",
    svc: "type K = opaque\ncontract D { key m: K message Job message Note message Ack message Nack queue 1 protocol { initial I I ? Job -> W I ? Note -> E W ! Ack -> I W ! Nack -> I } }\nservice W { provides jobs: D max 1 faults { redeliver on jobs, dead_letter 3 on jobs, loss any on jobs } property p: for each k: after jobs[k]!Nack until jobs[k]~DeadLetter: never jobs[k]?Note }",
    comp: "component C for W { var n: int[0..1] = 0 on jobs[m]?Job { if n == 1 { send jobs[m]!Nack } else { n = 1 send jobs[m]!Ack } } on jobs[m]?Note { } }", want: ["proved"] },
  { name: "answer_in_time: a broker that refuses the Ack for ever",
    svc: "type K = opaque\ncontract D { key m: K message Job message Ack message Nack message More queue 1 protocol { initial I I ? Job -> W W ! Ack -> V W ! Nack -> I V ? More -> E } }\ncontract Cli { message Want message Rep queue 1 protocol { initial I I ? Want -> W W ! Rep -> E } }\nservice W { provides jobs: D max 1 provides cli: Cli faults { redeliver on jobs } }",
    comp: "component C for W { var asked: bool = false var done: bool = false on jobs[m]?Job { send jobs[m]!Ack } on jobs[m]?More { done = true if asked { asked = false send cli!Rep } } on cli?Want { if done { send cli!Rep } else { asked = true } } }", want: ["proved"] },
  { name: "answer_in_time: a late Nack of the delivery before",
    svc: "type K = opaque\ncontract D { key m: K message Job message Note message Ack message Nack queue 1 protocol { initial I I ? Job -> W I ? Note -> E W ! Ack -> I W ! Nack -> I } }\ncontract G { message Go queue 1 protocol { initial I I ? Go -> I } }\ncontract B { message Bad queue 1 protocol { initial I I ? Bad -> E } }\nservice W { provides jobs: D max 1 provides adm: G requires bell: B faults { redeliver on jobs } property p: never bell!Bad }",
    comp: "component C for W { var n: int[0..3] = 0 var x: K var y: K on jobs[m]?Job { if n == 0 { n = 1 x = m } else if n == 1 and x == none { n = 2 send jobs[m]!Ack } else if n == 2 { n = 3 y = m send jobs[m]!Nack } else { send jobs[m]!Nack } } on jobs[m]?Note { if n == 3 and y == m { y = none send bell!Bad } } on adm?Go { if x != none { send jobs[x]!Nack x = none } } }", want: ["proved"] },
];

// (These two have no `dedup`.)
// Rule 12: the record of `dedup` takes the `Ack` of a later step. In the first of these the broker refuses the late `Ack`, and has it from the record at the next delivery; it was a deadlock before. In the second the one given again overtakes the first, which is the copy then and has no
// room of the queue. In the third the component refuses the job in a later step, which goes into no record. In the last the broker gets the `Ack` behind a message that was sent after it: it was proved before, and the run is a real one
const rule12: LedgerProgram[] = [
  { name: "each message has its own count: the first Nack of a job, after another job of the key had a Nack, is not its last", svc: "type K = opaque contract D { key k: K message Job message Ack message Nack queue 1 protocol { initial R R ? Job -> W W ! Ack -> N W ! Nack -> R N ? Job -> W } } service S { provides jobs: D max 1 faults { redeliver on jobs, dead_letter 2 on jobs } property p: never jobs~DeadLetter }",
    comp: "component C for S per k: K { var again: bool = false on jobs?Job { if again { again = false send jobs!Ack } else { again = true send jobs!Nack } } }", want: ["proved"] },
  { name: "to come: a job that the component would reject is given up in the end", svc: "type K = opaque contract Work { key k: K message Job message Ack message Nack message More queue 1 protocol { initial I I ? Job -> W W ! Ack -> V W ! Nack -> I V ? More -> E } } contract Adm { message Go queue 1 protocol { initial I I ? Go -> E } } service S { provides jobs: Work max 1 provides adm: Adm faults { redeliver on jobs, dead_letter 2 on jobs } }",
    comp: "component C for S { var went: bool = false var x: K on jobs[k]?Job { if went { send jobs[k]!Ack } else { x = k } } on adm?Go { went = true if x != none { send jobs[x]!Ack } } on jobs[k]?More { } }", want: ["proved"] },
  { name: "rule 12: a client is answered once the next message of the key came", svc: "type K = opaque contract Work { key k: K message Job message Ack message More queue 1 protocol { initial I I ? Job -> W W ! Ack -> V V ? More -> E } } contract Ask { message Want message Rep queue 1 protocol { initial I I ? Want -> W W ! Rep -> E } } service S { provides jobs: Work max 1 dedup provides cli: Ask faults { redeliver on jobs } time { timer lag 50ms } }",
    comp: "component C for S { var x: K var asked: bool = false var done: bool = false timer t on jobs[k]?Job { x = k start t after 1s } on t { send jobs[x]!Ack } on jobs[k]?More { done = true if asked { asked = false send cli!Rep } } on cli?Want { if done { send cli!Rep } else { asked = true } } }", want: ["proved"] },
  { name: "rule 12: the Ack given again overtakes the first", svc: "type K = opaque\ncontract D { key k: K message Job message Ack message Part message More queue 2 order none protocol { initial R R ? Job -> W W ! Ack -> W W ! Part -> V W ! More -> V } }\ncontract A { key k: K message Go queue 1 protocol { initial I I ? Go -> E } }\nservice S { provides jobs: D dedup provides adm: A faults { redeliver on jobs } }",
    comp: "component C for S per k: K { var owes: bool = false on jobs?Job { owes = true } on adm?Go { if owes { owes = false send jobs!Ack send jobs!More } } }", want: ["proved"] },
  { name: "rule 12: a Nack of a later step is in no record", svc: GOES + service(RD, "", { ...GO_IN, dedup: true }), comp: component("var x: K", HOLD, AT_GO.replace("!Ack", "!Nack")), want: ["proved"] },
  { name: "rule 12: a record has a note, and the Ack of a later step behind it", svc: `${KEYS}${deliver({ queue: 2, messages: "message Note", more: "Working ! Note -> Half  Half ! Ack -> Done" })}${ADM}${service(RD, "", { ...GO_IN, dedup: true })}`, comp: component("var x: K", `send jobs[m]!Note  ${HOLD}`, AT_GO), want: ["deadlock"] },
  { name: "rule 12: a second Ack of a later step", svc: `${KEYS}${deliver({ queue: 2, ack: "Half", more: "Half ! Ack -> Done" })}contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> J  J ? Go -> E } }\n${service(RD, "", { ...GO_IN, dedup: true })}`, comp: component("var x: K", HOLD, "on adm?Go { if x != none { send jobs[x]!Ack } }"), want: ["deadlock"] },
  { name: "rule 12: the next job of a key, while a copy of the one before is on its way", svc: `${KEYS}${deliver({ queue: 3, none: true })}${ADM}${service(`${DL(1)}, dup 2 on jobs`, "property p: never jobs~DeadLetter", { ...GO_IN, dedup: true, max: 2 })}`, comp: component("var x: K  var f: bool = false", "if f { x = m } else { f = true  send jobs[m]!Nack }", AT_GO), want: ["property"] },
  { name: "rule 12: a copy of the Ack that the network makes", svc: GOES + service(`${RD}, dup 1 on jobs`, "", { ...GO_IN, dedup: true }), comp: held, want: ["proved"] },
  { name: "rule 12: the component speaks first, while the broker keeps a job that it refused", svc: `${KEYS}${deliver({ ...HELLO, queue: 2 })}contract Adm { message Go(k: K)  queue 1  protocol { initial I  I ? Go -> E } }
${service(RD, "", { ...GO_IN, dedup: true })}`, comp: component("", NACK, "on adm?Go(k) { send jobs[k]!Hello  send jobs[k]!Ack }"), want: ["queue_full"] },
  { name: "rule 12: a port without a broker whose record has an Ack", svc: `${plain}contract Ask { message Q  message Ack  queue 2  protocol { initial I  I ? Q -> W  W ! Ack -> I } }
${service(`${RD}, dup 1 on ask`, "", { ports: "provides ask: Ask dedup", dedup: true })}`, comp: component("", ACK, "on ask?Q { send ask!Ack }"), want: ["proved"] },
  { name: "rule 12: the Ack comes behind a message that was sent after it", svc: "type K = opaque\ncontract D { key k: K message Job message More message Ack message Part queue 3 protocol { initial R R ? Job -> W W ! Part -> V W ! Ack -> F V ! Part -> U U ! Ack -> F V ! Ack -> H H ! Part -> G F ? More -> X G ? More -> X } }\ncontract Adm { key k: K message Go queue 1 protocol { initial I I ? Go -> I } }\nservice S { provides jobs: D dedup provides adm: Adm faults { redeliver on jobs } property p: never jobs?More }",
    comp: "component C for S per k: K { var at: int[0..3] = 0\n on jobs?Job { at = 1 } on jobs?More { at = 3 } on adm?Go { if at == 1 { at = 2 send jobs!Part } else { if at == 2 { at = 3 send jobs!Ack send jobs!Part } } } }", want: ["property"] },
];

export const ledgerPrograms: LedgerProgram[] = [...forgets, ...keyAlone, ...oneName, ...crossing, ...bound, ...ends, ...stuck, ...written, ...waits, ...respond, ...orders, ...leftovers, ...told, ...others, ...unordered, ...later, ...late, ...comes, ...lateOrders, ...sides, ...inTime, ...rule12];
