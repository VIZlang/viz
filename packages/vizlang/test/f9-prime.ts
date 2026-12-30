// F9' (docs/design/f9-redelivery-proof.md): the rules of a broker port. The broker has a ledger of the messages it was given: it alone writes
// it, it counts its own sends, and it forgets a message at the Ack that it takes or at the dead letter. The search over it, its
// proof's programs and the mutations are in test/broker-ledger.ts.
//   runs     the rules, step by step, on the step function of `viz run`
//   results  the outputs of 0.1 that are others now
//   tsx test/f9-prime.ts
import { check, key, met as columns } from "./search-alone.js";
import type { Action, State } from "../src/run/step.js";
import { type Program, handler, load, sub, worker } from "./broker-corpus.js";
import { Explorer } from "./broker-explorer.js";
import { type Mutation, eachMutant } from "./mutant.js";


let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
/** `p` with the step function of `viz run`: no message is forgotten */
const whole = (p: Program, Sem?: ConstructorParameters<typeof Explorer>[1]) => new Explorer(p, Sem, true);

// ------------------------------------------------------------------ runs
const KEY = { port: "jobs", key: "#1" }, send = { type: "env_send", ...KEY, msg: "Job", values: ["#2"] } as Action, deliver = { type: "deliver", ...KEY } as Action;
const take = { type: "env_receive", ...KEY } as Action, again = { type: "redeliver", ...KEY } as Action, dup = { type: "dup", ...KEY, queue: "to_component", index: 0 } as Action;
const loseAck = { type: "lose", ...KEY, queue: "from_component", index: 0 } as Action;
type Sem = Explorer["sem"];
/** A run: the events of each step, or "off" from the first action that is not enabled. */
function follow(p: Program, actions: Action[], make: (q: Program) => Explorer = whole): { events: string[]; state: State; sem: Sem } {
  const { sem } = make(p);
  let s = (sem.initial() as { state: State }).state;
  const events: string[] = [];
  for (const a of actions) {
    try {
      const r = sem.step(s, a);
      if (r.k !== "ok" && r.k !== "violation") throw new Error(r.k);
      events.push(r.events.map((e) => `${e.dir}${e.msg}${e.msg === "DeadLetter" ? `(${e.values})` : ""}`).join(" ") + (r.k === "violation" ? ` !! ${r.kind}` : r.outcome === "replayed" ? " (replayed)" : ""));
      s = r.state;
    } catch { events.push("off"); break; }
  }
  return { events, state: s, sem };
}
const std = (faults: string, body: string, port = "provides jobs: Deliver max 1") => load("a run", worker(faults, "", "", port), handler(body));
const DEDUP = "provides jobs: Deliver max 1 dedup", ACK = "send jobs[m]!Ack", NACK = "send jobs[m]!Nack";
/** the contract with other replies: `moves` in the place of `Working ! Ack -> Done` and `Working ! Nack -> Ready`, with a queue of 4 */
const other = (faults: string, moves: string[], body: string, { port = "provides jobs: Deliver max 1", none = false, vars = "", more = "" } = {}) =>
  load("a run", sub(worker(faults, "", more ? "  provides more: More\n" : "", port), ["    Working ! Ack  -> Done\n    Working ! Nack -> Ready", moves.map((m) => `    ${m}`).join("\n")],
    ["  message Nack\n  queue 1\n", `  message Nack\n${more ? "  message Hello\n" : ""}  queue 4\n${none ? "  order none\n" : ""}`], ["service Worker {", `${more ? "contract More {\n  message Go\n  message Ok\n  queue 1\n  protocol { initial I  I ? Go -> X  X ! Ok -> E }\n}\n" : ""}service Worker {`]),
  handler(body, vars).replace(/}\n$/, `${more}}\n`));
const AFTER = ["Working ! Ack  -> After", "Working ! Nack -> Ready", "After ! Nack -> Done"], LOOP = ["Working ! Ack  -> Done", "Working ! Nack -> Working"], LAST = ["Working ! Ack  -> Done", "Working ! Nack -> Done"];
const STD = ["Working ! Ack  -> Done", "Working ! Nack -> Ready"], N = "  var n: int[0..3] = 0\n", ANOTHER = { ...send, values: ["#3"] } as Action;
const takeNack = { ...take, index: 1 } as Action, dupNack = { type: "dup", ...KEY, queue: "from_component", index: 1 } as Action, resend = { type: "resend", ...KEY } as Action;
/** A worker that answers when another port asks it to, with `dead_letter 1`. */
const NACK_LAST = "send jobs[last]!Nack", askGo = { type: "env_send", port: "more", msg: "Go", values: [] } as Action, takeGo = { type: "deliver", port: "more" } as Action;
const later = (answer: string) => other("redeliver on jobs, dead_letter 1 on jobs", [...STD, "Ready ! Hello -> Said", "Said ! Ack -> Done"], "last = m", { vars: "  var last: MsgKey\n", more: `  on more?Go { if last != none { ${answer} }  send more!Ok }\n` });
interface Run { name: string; p: Program; acts: Action[]; now: string }
const RUNS: Run[] = [
  { name: "a lost Ack, no dedup: the message comes again, and the handler runs", p: std("redeliver on jobs, loss 1 on jobs", ACK), acts: [send, deliver, loseAck, again, deliver, take], now: "|?Job !Ack|||?Job !Ack|" },
  { name: "a lost Ack, dedup: the copy is answered from the record", p: std("redeliver on jobs, loss 1 on jobs", ACK, DEDUP), acts: [send, deliver, loseAck, again, deliver, take, again], now: "|?Job !Ack||| (replayed)||off" },
  { name: "an Ack taken: no redelivery", p: std("redeliver on jobs, loss 1 on jobs", ACK), acts: [send, deliver, take, again], now: "|?Job !Ack||off" },
  { name: "after a lost Ack the broker still has the message, so its key opens no other", p: std("redeliver on jobs, loss 1 on jobs", ACK), acts: [send, deliver, loseAck, send, deliver], now: "|?Job !Ack||off" },
  { name: "a Nack answered from the record counts, and the broker then gives up", p: std("redeliver on jobs, dead_letter 2 on jobs", NACK, DEDUP), acts: [send, deliver, take, again, deliver, take, again], now: "|?Job !Nack||| (replayed)||~DeadLetter(#2)" },
  { name: "a copy that dup makes is no send of the broker: it does not count", p: std("redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs", NACK, DEDUP), acts: [send, dup, deliver, deliver, take, take, again, deliver, take, again], now: "||?Job !Nack| (replayed)|||| (replayed)||~DeadLetter(#2)" },
  { name: "the same without dedup", p: std("redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs", NACK), acts: [send, dup, deliver, take, deliver], now: "||?Job !Nack||?Job !Nack" },
  { name: "no reply: the message is not delivered a third time", p: std("redeliver on jobs, dead_letter 2 on jobs", ""), acts: [send, deliver, again, deliver, again, deliver], now: "|?Job|||~DeadLetter(#2)|off" },
  { name: "every Ack lost, and the broker gives up at the bound", p: std("redeliver on jobs, dead_letter 2 on jobs, loss 2 on jobs", ACK), acts: [send, deliver, loseAck, again, deliver, loseAck, again, again], now: "|?Job !Ack|||?Job !Ack||~DeadLetter(#2)|off" },
  // several replies in one handling: the broker decides by the first one it takes
  { name: "a Nack after an Ack that is lost: the broker takes the Nack, and gives up later, with the body", p: other("redeliver on jobs, dead_letter 1 on jobs, loss 1 on jobs", AFTER, `${ACK}  ${NACK}`), acts: [send, deliver, loseAck, take, again], now: "|?Job !Ack !Nack|||~DeadLetter(#2)" },
  { name: "a Nack after an Ack that the broker takes: no dead letter", p: other("redeliver on jobs, dead_letter 1 on jobs, loss 1 on jobs", AFTER, `${ACK}  ${NACK}`), acts: [send, deliver, take, take], now: "|?Job !Ack !Nack||" },
  { name: "a Nack after an Ack, and no fault: the Ack is taken first", p: other("redeliver on jobs, dead_letter 1 on jobs", AFTER, `${ACK}  ${NACK}`), acts: [send, deliver, take, take], now: "|?Job !Ack !Nack||" },
  { name: "a Nack that overtakes the Ack before it, with order none: the Ack is then of a message the broker is done with", p: other("redeliver on jobs, dead_letter 1 on jobs", AFTER, `${ACK}  ${NACK}`, { none: true }), acts: [send, deliver, takeNack, take, again], now: "|?Job !Ack !Nack|||~DeadLetter(#2)" },
  { name: "the Nack after a lost Ack is lost too, and a copy of it arrives", p: other("redeliver on jobs, dead_letter 1 on jobs, loss 2 on jobs, dup 1 on jobs", AFTER, `${ACK}  ${NACK}`), acts: [send, deliver, dupNack, loseAck, loseAck, take, again], now: "|?Job !Ack !Nack|||||~DeadLetter(#2)" },
  { name: "two Nacks of one delivery are one", p: other("redeliver on jobs, dead_letter 2 on jobs", LOOP, `${NACK}  ${NACK}`), acts: [send, deliver], now: "|?Job !Nack !Nack" },
  { name: "a Nack that ends the conversation: the message comes again", p: other("redeliver on jobs, dead_letter 2 on jobs", LAST, NACK), acts: [send, deliver, take, again, deliver, take, again], now: "|?Job !Nack|||?Job !Nack||~DeadLetter(#2)" },
  { name: "after a Nack the broker sends the message again, and no other Job of its key", p: std("redeliver on jobs, dead_letter 2 on jobs", NACK), acts: [send, deliver, take, send, deliver], now: "|?Job !Nack||off" },
  { name: "the same with another body", p: std("redeliver on jobs, dead_letter 2 on jobs", NACK), acts: [send, deliver, take, ANOTHER, deliver], now: "|?Job !Nack||off" },
  { name: "a Nack of a copy, with the Ack before it on its way and then taken: the message is done, and the Nack of the copy says nothing", p: other("redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs, loss 1 on jobs", STD, `if n == 0 { n = 1  ${ACK} } else { ${NACK} }`, { vars: N }), acts: [send, dup, deliver, deliver, take, take, again], now: "||?Job !Ack|?Job !Nack|||off" },
  { name: "a Nack of a copy, with the Ack before it on its way and then lost: the broker sends the message once more", p: other("redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs, loss 1 on jobs", STD, `if n == 0 { n = 1  ${ACK} } else { ${NACK} }`, { vars: N }), acts: [send, dup, deliver, deliver, loseAck, take, again, deliver, take, again], now: "||?Job !Ack|?Job !Nack||||?Job !Nack||~DeadLetter(#2)" },
  { name: "a Nack before a second Ack: the broker takes the Nack first", p: other("redeliver on jobs, dead_letter 2 on jobs, dup 2 on jobs, loss 1 on jobs", STD, `if n == 1 { n = 2  ${NACK} } else { n = 1  ${ACK} }`, { vars: N }), acts: [send, dup, dup, deliver, deliver, loseAck, deliver, take], now: "|||?Job !Ack|?Job !Nack||?Job !Ack|" },
  { name: "a Nack that the broker took of the message leaves its key taken", p: other("redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs, loss 3 on jobs", ["Working ! Ack  -> After", "Working ! Nack -> Ready", "After ! Nack -> Ready"], `if n < 2 { n = n + 1  ${ACK}  ${NACK} }`, { vars: N }), acts: [send, dup, deliver, loseAck, deliver, take, ANOTHER, deliver, loseAck, take], now: "||?Job !Ack !Nack||?Job !Ack !Nack||off" },
  // the broker gives up when its N-th delivery has no answer
  { name: "the N-th delivery with no reply: the broker gives up, once, and sends nothing more there", p: std("redeliver on jobs, dead_letter 2 on jobs", ""), acts: [send, deliver, again, deliver, again, again], now: "|?Job|||~DeadLetter(#2)|off" },
  { name: "the same with one delivery; the key is then free", p: std("redeliver on jobs, dead_letter 1 on jobs", ""), acts: [send, deliver, again, send, deliver], now: "|?Job|~DeadLetter(#2)||" },
  { name: "the last Nack is taken without an event, and the broker gives up at some later step", p: std("redeliver on jobs, dead_letter 1 on jobs", NACK), acts: [send, deliver, take, { ...send, key: "#4" } as Action, { ...deliver, key: "#4" } as Action, again], now: "|?Job !Nack|||?Job !Nack|~DeadLetter(#2)" },
  { name: "a Nack that comes too late: no second dead letter, the conversation ends, and the key opens another", p: later(NACK_LAST), acts: [send, deliver, again, askGo, takeGo, take, send, deliver, again], now: "|?Job|~DeadLetter(#2)||?Go !Nack !Ok|||?Job|~DeadLetter(#2)" },
  { name: "an Ack that comes too late decides nothing", p: later("send jobs[last]!Ack"), acts: [send, deliver, again, askGo, takeGo, take, send, deliver], now: "|?Job|~DeadLetter(#2)||?Go !Ack !Ok|||?Job" },
  { name: "after a late Ack the protocol goes on", p: other("redeliver on jobs, dead_letter 1 on jobs", ["Working ! Ack  -> After", "Working ! Nack -> Ready", "After ! Hello -> After"], "last = m", { vars: "  var last: MsgKey\n", more: "  on more?Go { if last != none { send jobs[last]!Ack  send jobs[last]!Hello }  send more!Ok }\n" }), acts: [send, deliver, again, askGo, takeGo, take, take, send], now: "|?Job|~DeadLetter(#2)||?Go !Ack !Hello !Ok|||" },
  { name: "a conversation given up that closes by itself leaves no mark", p: other("redeliver on jobs, dead_letter 1 on jobs", [...STD, "Working ! Hello -> Done"], "last = m", { vars: "  var last: MsgKey\n", more: "  on more?Go { if last != none { send jobs[last]!Hello }  send more!Ok }\n" }), acts: [send, deliver, again, askGo, takeGo, take, send, deliver], now: "|?Job|~DeadLetter(#2)||?Go !Hello !Ok|||?Job" },
  { name: "while a message comes again, no other of its key is sent", p: other("redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs", STD, `if n == 0 { n = 1  ${NACK} }`, { vars: N }), acts: [send, dup, deliver, take, deliver, again, send], now: "||?Job !Nack||?Job||off" },
  { name: "the last Ack lost where the conversation goes on: the component owes no answer, and the key may come again", p: other("redeliver on jobs, dead_letter 1 on jobs, loss 1 on jobs", ["Working ! Ack  -> Ready", "Working ! Nack -> Ready"], ACK), acts: [send, deliver, loseAck, again, send, deliver], now: "|?Job !Ack||~DeadLetter(#2)||?Job !Ack" },
  { name: "dedup: no other message of the key while the broker has the first", p: other("redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs, loss 1 on jobs", STD, `if n == 0 { n = 1  ${NACK} } else { ${ACK} }`, { port: DEDUP, vars: N, none: true }), acts: [send, dup, deliver, take, send, { ...deliver, index: 1 } as Action, loseAck, deliver], now: "||?Job !Nack||off" },
  { name: "dedup: a copy of a message given up", p: std("redeliver on jobs, dead_letter 1 on jobs, dup 1 on jobs", NACK, DEDUP), acts: [send, deliver, resend, deliver, take, take, again], now: "|?Job !Nack|| (replayed)|||~DeadLetter(#2)" },
  { name: "the component sends first in a kept conversation: another conversation", p: other("redeliver on jobs, loss 1 on jobs", [...STD, "Ready ! Hello -> Said", "Said ! Ack -> Done"], `last = m  ${ACK}`, { vars: "  var last: MsgKey\n", more: "  on more?Go { if last != none { send jobs[last]!Hello  send more!Ok } }\n" }),
    acts: [send, deliver, loseAck, { type: "env_send", port: "more", msg: "Go", values: [] }, { type: "deliver", port: "more" }, take, again], now: "|?Job !Ack|||?Go !Hello !Ok||" },
  // what the broker is done with is stale: it says nothing of the message that the broker has next
  { name: "a late Ack is of the message given up, and not of the next one of its key", p: later("send jobs[last]!Ack"), acts: [send, deliver, again, ANOTHER, deliver, askGo, takeGo, take, again], now: "|?Job|~DeadLetter(#2)||||?Go !Ack !Ok||~DeadLetter(#3)" },
  { name: "a copy of the message whose last Nack was taken: its Ack says nothing", p: other("redeliver on jobs, dead_letter 1 on jobs, dup 1 on jobs", STD, `if n == 0 { n = 1  ${NACK} } else { ${ACK} }`, { vars: N }), acts: [send, deliver, take, resend, deliver, take, again], now: "|?Job !Nack|||?Job !Ack||~DeadLetter(#2)" },
  { name: "a copy of a job that the give-up overtook: its Ack says nothing", p: other("redeliver on jobs, dead_letter 1 on jobs, dup 3 on jobs", STD, ACK, { port: "provides jobs: Deliver max 2" }), acts: [send, again, dup, ANOTHER, deliver, take, deliver, take, again], now: "|~DeadLetter(#2)|||?Job !Ack||?Job !Ack||~DeadLetter(#3)" },
  { name: "the same from the record", p: other("redeliver on jobs, dead_letter 1 on jobs, dup 1 on jobs, loss 1 on jobs", AFTER, `${ACK}  ${NACK}`, { port: DEDUP }), acts: [send, deliver, loseAck, take, resend, deliver, take, take, again], now: "|?Job !Ack !Nack|||| (replayed)|||~DeadLetter(#2)" },
  { name: "an Ack in a conversation that the component opened is not the broker's message's", p: other("redeliver on jobs, dead_letter 2 on jobs", [...STD, "Ready ! Hello -> Said", "Said ! Ack -> Done"], `last = m  ${NACK}`, { vars: "  var last: MsgKey\n", more: "  on more?Go { if last != none { send jobs[last]!Hello  send jobs[last]!Ack }  send more!Ok }\n" }), acts: [send, deliver, take, askGo, takeGo, take, take, again, deliver], now: "|?Job !Nack|||?Go !Hello !Ack !Ok||||?Job !Nack" },
  { name: "the Ack of the next message in the conversation of one given up", p: other("redeliver on jobs, dead_letter 1 on jobs", ["Working ! Ack  -> Next", "Working ! Nack -> Ready", "Next ? Job -> Working", "Next ! Hello -> Done"], `last = m  if n == 0 { n = 1 } else { ${ACK} }`, { vars: `${N}  var last: MsgKey\n`, more: "  on more?Go { if last != none { send jobs[last]!Ack }  send more!Ok }\n" }), acts: [send, deliver, again, askGo, takeGo, take, ANOTHER, deliver, take, again], now: "|?Job|~DeadLetter(#2)||?Go !Ack !Ok|||?Job !Ack||off" },
  { name: "the last Ack lost where the conversation goes on: its place of `max` is free after the dead letter", p: other("redeliver on jobs, dead_letter 1 on jobs, loss 1 on jobs", ["Working ! Ack  -> Ready", "Working ! Nack -> Ready"], ACK), acts: [send, deliver, loseAck, again, { ...send, key: "#4" } as Action, { ...deliver, key: "#4" } as Action], now: "|?Job !Ack||~DeadLetter(#2)||?Job !Ack" },
  { name: "the next message of a key comes while the component works on the one given up: rejected, and given up too", p: std("redeliver on jobs, dead_letter 1 on jobs", ""), acts: [send, deliver, again, ANOTHER, deliver, again], now: "|?Job|~DeadLetter(#2)|||~DeadLetter(#3)" },
  { name: "no redelivery while the Nack is on its way", p: std("redeliver on jobs, dead_letter 2 on jobs", NACK), acts: [send, deliver, again], now: "|?Job !Nack|off" },
];
const wrongRun = (r: Run, make?: (q: Program) => Explorer): string | null => {
  const got = follow(r.p, r.acts, make).events.join("|");
  return got === r.now ? null : got;
};
console.log("[runs: the rules, step by step]");
for (const r of RUNS) { const bad = wrongRun(r); line(!bad, `${r.name}${bad ? `: ${bad}, not ${r.now}` : ""}`); }

// ------------------------------------------------------------------ results
/** Programs whose result in 0.1 is another one now (section 5 of the note): 0.1's, for the reader, then what the checker gives now, in both
 *  modes. */
const with1 = (p: Program, prop: string, body = "int[0..1]") => load("", p.svc.replace(/}\n$/, `  ${prop}\n}\n`).replace("type Body = opaque", `type Body = ${body}`), p.comp);
const NEVER = "property a: never jobs~DeadLetter", SETTLED = "property a: for each k: after jobs[k]!Ack never jobs[k]~DeadLetter", BOTH = `${ACK}  ${NACK}`, TWO = `${NACK}  ${NACK}`;
const FIELDS = "property a: jobs?Job(b) precedes each jobs~DeadLetter(b)", DEAD = "goal g: reach jobs~DeadLetter";
const ACK_LAST = "send jobs[last]!Ack", BY_KEY = "property a: for each k: jobs[k]?Job(b) precedes each jobs[k]~DeadLetter(b)";
/** a component per key that never answers */
const silent = (n: number, prop = "", time = "") => load("", worker(`redeliver on jobs, dead_letter ${n} on jobs`, "", "").replace(/}\n$/, `  ${time}  ${prop}\n}\n`), "component W for Worker per m: MsgKey { on jobs?Job(b) { } }");
const TURNED: [name: string, p: Program, was: string, now: string][] = [
  // proved in 0.1, and refused now
  ["always an Ack, and as many can be lost as there are deliveries", with1(std("redeliver on jobs, dead_letter 2 on jobs, loss 2 on jobs", ACK), NEVER), "proved", "property a, 5 steps"],
  ["one Nack ever, and a copy answered from its record", with1(other("redeliver on jobs, dead_letter 2 on jobs", STD, `if n == 0 { n = 1  ${NACK} } else { ${ACK} }`, { port: DEDUP, vars: N }), NEVER), "proved", "property a, 7 steps"],
  ["a Nack that ends the conversation", with1(other("redeliver on jobs, dead_letter 2 on jobs", LAST, NACK), NEVER), "proved", "property a, 7 steps"],
  ["an Ack in a later step (F9'-1)", with1(later("send jobs[last]!Ack"), NEVER), "proved", "property a, 3 steps"],
  ["no reply (F9'-1)", with1(std("redeliver on jobs, dead_letter 2 on jobs", ""), NEVER), "proved", "deadlock, 2 steps"],
  ["an Ack, then a Nack; no fault", with1(other("redeliver on jobs, dead_letter 1 on jobs", AFTER, BOTH), NEVER), "property a, 2 steps", "proved"],
  ["the same, after the Ack", with1(other("redeliver on jobs, dead_letter 1 on jobs", AFTER, BOTH), SETTLED), "property a, 2 steps", "proved"],
  ["a Nack of nothing, sent first: a message may cross the last answers, so the search has no bound (J3)", with1(other("redeliver on jobs, dead_letter 1 on jobs", [...STD, "Ready ! Hello -> Said", "Said ! Nack -> Ready", "Said ! Ack -> Done"], `last = m  ${ACK}`, { vars: "  var last: MsgKey\n", more: "  on more?Go { if last != none { send jobs[last]!Hello  send jobs[last]!Nack }  send more!Ok }\n" }), NEVER), "property a, 4 steps", "inconclusive"],
  ["an Ack, then a Nack, with a lost Ack: the violation stays, later", with1(other("redeliver on jobs, dead_letter 1 on jobs, loss any on jobs", AFTER, BOTH), NEVER), "property a, 2 steps", "property a, 3 steps"],
  ["the fields of the dead letter, no fault", with1(other("redeliver on jobs, dead_letter 1 on jobs", AFTER, BOTH), FIELDS), "property a, 2 steps", "proved"],
  ["the fields of the dead letter, with a lost Ack", with1(other("redeliver on jobs, dead_letter 1 on jobs, loss any on jobs", AFTER, BOTH), FIELDS), "property a, 2 steps", "property a, 3 steps"],
  ["two Nacks of one delivery: the violation stays, later", with1(other("redeliver on jobs, dead_letter 2 on jobs", LAST.map((x) => x.replace("Nack -> Done", "Nack -> Left")).concat("Left ! Nack -> Done"), TWO), NEVER), "property a, 2 steps", "property a, 8 steps"],
  ["the same on a contract that rejects the copy (F9'-1)", with1(other("redeliver on jobs, dead_letter 2 on jobs", LOOP, TWO), NEVER), "property a, 2 steps", "deadlock, 4 steps"],
  ["a goal that only a lost Ack reaches", with1(std("redeliver on jobs, dead_letter 2 on jobs, loss 2 on jobs", ACK), DEAD), "unreachable_goal", "proved"],
  ["a second Ack outside the protocol, with Deliver: the dead letter after a lost Ack comes sooner", with1(other("redeliver on jobs, dead_letter 1 on jobs, loss 1 on jobs", [...STD, "Ready ! Hello -> Said", "Said ! Ack -> Done"], `last = m  ${ACK}`, { vars: "  var last: MsgKey\n", more: "  on more?Go { if last != none { send jobs[last]!Ack }  send more!Ok }\n" }), NEVER, "int[0..0]"), "send_outside_protocol, 4 steps", "property a, 3 steps"],
  ["one Ack or two Nacks", with1(other("redeliver on jobs, dead_letter 2 on jobs", ["Working ! Ack  -> Done", "Working ! Nack -> Left", "Left ! Ack -> Done", "Left ! Nack -> Ready"], `if ok(b) { ${ACK} } else { ${TWO} }`), SETTLED, "int[0..0]"), "property a, 5 steps", "property a, 11 steps"],
  // the key of a message given up is free, whether the component still works on it or not
  ["a job received before each dead letter, by key, and an answer in a later step", with1(later(ACK_LAST), BY_KEY), "property a, 7 steps", "property a, 6 steps"],
  ["the same, answered in the step", with1(std("redeliver on jobs, dead_letter 1 on jobs", NACK), BY_KEY), "proved", "proved"],
  // the end of the N-th delivery is still to come where no answer came: the state is not at rest
  ["no answer, by a component per key, dead_letter 1", silent(1), "deadlock, 2 steps", "proved"],
  // the broker sends where the port has a place, so a component of all the keys that never answers is as one per key
  ["no answer, by one component for all the keys, max 1, dead_letter 2", load("", worker("redeliver on jobs, dead_letter 2 on jobs", "", ""), handler("")), "proved", "deadlock, 2 steps"],
  ["the same with dead_letter 1", load("", worker("redeliver on jobs, dead_letter 1 on jobs", "", ""), handler("")), "proved", "proved"],
  ["the same with redeliver alone", load("", worker("redeliver on jobs", "", ""), handler("")), "proved", "deadlock, 2 steps"],
  ["no answer with dead_letter 1, and an answer asked for", load("", worker("redeliver on jobs, dead_letter 1 on jobs", "  property a: for each k: after jobs[k]?Job respond jobs[k]!Ack or jobs[k]!Nack\n", ""), handler("")), "obligation a, 2 steps", "obligation a, 3 steps"],
  ["the same with dead_letter 2: the broker may never send again", silent(2), "deadlock, 2 steps", "deadlock, 2 steps"],
  ["the same with dead_letter 1, and never a dead letter", silent(1, "property a: never jobs~DeadLetter"), "deadlock, 2 steps", "property a, 3 steps"],
  ["the dead letter owed after a job with no answer", silent(1, "property a: after jobs?Job respond jobs~DeadLetter"), "obligation a, 2 steps", "proved"],
  ["an Ack owed after a job with no answer: the violation stays, later", silent(1, "property a: after jobs?Job respond jobs!Ack"), "obligation a, 2 steps", "obligation a, 3 steps"],
  ["the same with time", silent(1, "property a: after jobs?Job respond jobs!Ack", "time { timer lag 1ms }"), "obligation a, 2 steps", "obligation a, 3 steps"],
  ["never a dead letter, with time", silent(1, "property a: never jobs~DeadLetter", "time { timer lag 1ms }"), "deadlock, 2 steps", "property a, 3 steps"],
];
console.log("[the results of 0.1 that are others now: section 5]");
for (const [name, p, was, now] of TURNED) {
  const say = (r: ReturnType<typeof check>) => (r.result === "violation" ? `${r.kind}${r.property !== undefined ? ` ${r.property}` : ""}${r.steps.length ? `, ${r.steps.length - 1} steps` : ""}` : r.result);
  const got = [undefined, "native" as const].map((brokers) => say(check(p.svc, p.comp, { maxStates: 20_000, brokers })));
  line(got.every((g) => g === now), `${name}: ${was} -> ${got[0]}${got[1] !== got[0] ? `; native ${got[1]}` : ""}`);
}

// ------------------------------------------------------------------ mutations
console.log("[mutations of the rules in src/run/step.ts: each fails one of the runs]");
{
  const M: [name: string, from: string, to: string, by: string][] = [
    ["the Ack that the broker takes is not the end of the message", 'if (m.m === "Ack") { gone(c); if (!nx) c.ev = p.contract.initial; }', 'if (m.m === "Ack") { if (!nx) c.ev = p.contract.initial; }', "the Ack of the next message in the conversation of one given up"],
    ["an Ack for a message the broker is done with is read", 'if (m.g) return { k: "ok", state: n, events: [], outcome: "ignored" };', "", "an Ack in a conversation that the component opened is not the broker's message's"],
    ["another message of the key is sent while the broker has one", "if (!to || c.rd || used(c.ci)", "if (!to || used(c.ci)", "dedup: no other message of the key while the broker has the first"],
    ["a redelivery is not counted", "if (c.nk !== undefined) c.nk++;", "", "the N-th delivery with no reply: the broker gives up, once, and sends nothing more there"],
    ["the first delivery is not counted", "deadLetter !== undefined) c.nk = 1; }", "deadLetter !== undefined) c.nk = 0; }", "the last Ack lost where the conversation goes on: its place of `max` is free after the dead letter"],
    ["a delivery more than declared", "return n !== undefined && (c.nk ?? 0) >= n;", "return n !== undefined && (c.nk ?? 0) > n;", "the last Ack lost where the conversation goes on: its place of `max` is free after the dead letter"],
    ["the last Nack is taken as any other", 'else if (m.m === "Nack" && this.spent(p.name, c)) {', 'else if (m.m === "Nack" && c.rd !== c.rd && this.spent(p.name, c)) {', "the same from the record"],
    ["what is on its way at the end of a message is of the next one", "q[k] = { ...x, g: 1 }; }", "q[k] = x; }", "a copy of a job that the give-up overtook: its Ack says nothing"],
    ["the conversation in which the component is goes on for the next message", "  if (c.o === 1) c.gu = 1;", "", "a late Ack is of the message given up, and not of the next one of its key"],
    ["the last message kept for a copy is of the next one", "  if (c.last && !c.last.g) c.last = { ...c.last, g: 1 };", "", "the same from the record"],
    ["a copy of a stale message is not stale", "if (qu[a.index].g) qu.at(-1)!.g = 1;", "", "a copy of a job that the give-up overtook: its Ack says nothing"],
    ["a conversation the component opens is the broker's message", "      if (this.brokerOf(pj.name)) c.gu = 1;\n", "", "an Ack in a conversation that the component opened is not the broker's message's"],
    ["the mark stays when the component handles the next message", "else { delete conv.gu; if (conv.rd?.g)", "else { if (conv.rd?.g)", "the Ack of the next message in the conversation of one given up"],
    ["a stale answer replayed from a record is not stale", "if (m.g) conv!.co.at(-1)!.g = 1;", "", "the same from the record"],
    ["back where a conversation starts, the component still takes a place of `max`", "if (x.o === 1 && x.mv === c.initial && this.brokerOf(this.ports[i].name)) { x.o = 0; delete x.gu; delete x.te; }", "", "the last Ack lost where the conversation goes on: its place of `max` is free after the dead letter"],
    ["a redelivery waits for no answer", "return !!c.rd && ((!c.ci.length && !c.co.length) ||", "return !!c.rd && ((!c.ci.length) ||", "no redelivery while the Nack is on its way"],
  ];
  const list = M.map(([name, from, to]): Mutation => ({ name, file: "run/step.ts", from, to }));
  await eachMutant([{ ...list[0], name: "none (the control)", to: list[0].from }, ...list], async (m, _check, loadFile) => {
    const { Semantics } = (await loadFile("run/step.ts")) as { Semantics: ConstructorParameters<typeof Explorer>[1] }, by = M.find(([n]) => n === m.name)?.[3];
    const bad = (r: Run): string | null => { try { return wrongRun(r, (q) => whole(q, Semantics)); } catch (e) { return (e as Error).message; } };
    if (by === undefined) { line(!RUNS.some((r) => bad(r) !== null), `${m.name}: passes`); return; }
    if (process.argv.includes("--find")) { console.log(m.name, "|", RUNS.filter((r) => bad(r) !== null).map((r) => r.name)); return; }
    const r = RUNS.find((x) => x.name === by), b = r && bad(r);
    line(!!b, `${m.name}: ${b ? `fails '${by}': ${b.slice(0, 120)}` : "NOT FOUND"}`);
  }, true, false);
}
if (!process.argv.includes("--mutations")) { // what a user is told of the three programs whose conversation goes on after the Ack
  const l = TURNED.filter(([, p]) => columns.notProved.has(key(p.svc, p.comp))).map(([name]) => name); line(JSON.stringify(l) === JSON.stringify(["an Ack, then a Nack; no fault", "the same, after the Ack", "the fields of the dead letter, no fault"]), `viz check says inconclusive, limit.broker_client_side, on ${l.join("; ")}`);
}
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
