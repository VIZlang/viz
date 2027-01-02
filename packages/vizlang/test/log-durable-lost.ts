// What is lost, and what is not (docs/design/item2-proof.md 4.8), where a port is at a log or the disk is full (test/log-durable.ts): each in a small story.
import type { HandOff } from "../src/runtime/durable/index.js";
import type { TraceEntry } from "../src/runtime/trace.js";
import { Host, open, put, same } from "./log-durable-kept.js";
import type { DurableKit, DurableWorld } from "./log-durable-world.js";
import { type Program, Wrong } from "./log-reader-world.js";

export interface Lost { name: string; run(kit: DurableKit, p: { copy: Program; plain: Program; pair: Program; asks: Program; loses: Program; two: Program }): void }

/** the entries of the trace of a component so far, by what they say of a message that was lost: the kind and how it was settled, each loss by its port, how many there are and how many of them are past the budget, and with `!` a breach. Of a loss past the budget the
 *  breach has to be in the same entry */
const counted = (w: DurableWorld, name: string): string[] => {
  const { dr, lines } = w.its.get(name)!;
  dr.exportTrace();
  return lines.flatMap((l) => {
    const e = JSON.parse(l) as TraceEntry;
    if (!e.losses && e.settles?.how !== "unknown" && !(e.breach ?? []).length) return [];
    for (const s of e.losses ?? []) if (!!s.over !== (e.breach ?? []).some((b) => b.id === s.finding)) throw new Wrong(`a loss and its breach are not in one entry: ${l}`);
    return [[e.kind, ...(e.settles ? [e.settles.how] : []), ...(e.losses ?? []).map((s) => `${s.port} ${s.n}${s.over ? ` over ${s.over}` : ""}`), ...(e.breach?.length ? ["!"] : [])].join(" ")];
  });
};
const told = (w: DurableWorld): string[] => w.breaches!.splice(0).map((b) => b.replace(/^(\w+): (\w+): .*$/s, "$1 $2"));
const begin = (kit: DurableKit, programs: Program[]): { w: DurableWorld; h: Host } => { const its = open(kit, programs); its.w.breaches = []; return its; };
/** the component that has a broker too: the book of this world has no model of one */
const brokered = (kit: DurableKit, two: Program): { w: DurableWorld; h: Host } => { const its = begin(kit, [two]); its.w.blind = true; return its; };
/** a request of a client that reads in the answer what the step sent it, as one over HTTP does: the outcome, or why there is none */
/** a send of a broker, with its count: the outcome */
const sends = (h: Host, x: string, msg: string, id: string, delivery: number): string => { const o = h.w.go(() => h.w.its.get("two")!.dr.receive(x, "work", msg, [], { id, delivery, retry: true })); return o.outcome === "deferred" ? o.reason! : o.outcome; };
const asks_ = (kit: DurableKit, h: Host, name: string, x: string, port: string, msg: string, values: string[], id: string, sent = {}): string => { const o = h.w.client(h.w.served.find((s) => s.name === name)!, x, port, msg, values, kit.left.readBy({}, { id, ...sent })); return o === "room" ? o : o.outcome; };
/** what `serveDurable` answers for a port that has no URL: lost, and that the client has read it where it did */
const nowhere = (kit: DurableKit, h: Host, unit: HandOff): void => { if (kit.left.inAnswer.has(unit)) kit.left.readThere.add(unit); h.answer(unit, "lost"); };

export const lost: Lost[] = [
  { name: "a message that was lost is counted by the commit that writes it, once, however often its answer asked the disk in vain: past the budget the breach is told then, and not before, and the trace has both in that entry alone", run(kit, { loses }) {
    const { w, h } = begin(kit, [loses]), loss = (body: string): void => {
      put(w, "a", body); h.go(); h.tries(); h.room = () => false; h.answer(h.unit("a"), "lost"); h.go(3_500);
      same([h.tries(), told(w), h.open("a")], ["a!, a!, a!, a!", [], 1], `the message ${body}, with no room`); h.room = () => true; h.go(1_000);
      same([h.tries(), h.open("a")], ["a", 0], `the message ${body}, with room`);
    };
    loss("1"); same([told(w), counted(w, "loses")], [[], ["settlement lost mail 1"]], "the first one, which the budget has");
    loss("2"); same([told(w), counted(w, "loses")], [["a message_lost"], ["settlement lost mail 1", "settlement lost mail 1 over 1 !"]], "the second one");
    loss("3"); same([told(w), counted(w, "loses").length], [["a message_lost"], 3], "and a third one, each a breach of its own");
    h.go(5_000); same([told(w), h.threw], [[], []], "and later"); w.away = false; w.end();
  } },
  { name: "a message whose answer `lost` waits for the disk, and that somebody else settles meanwhile, is a loss only if that one says so, and then it is one", run(kit, { loses, plain, pair, asks }) {
    for (const as of ["taken", "lost"] as const) {
      const { w, h } = begin(kit, [loses]), says = (): void => { h.try(() => { w.its.get("loses")!.dr.settleUnit("a", { unit: h.unit("a").unit, as, reason: "seen there", log: () => {} }); }); };
      put(w, "a", "1", "2"); h.go(); h.answer(h.unit("a"), "lost"); h.tries(); h.room = () => false; h.answer(h.unit("a"), "lost"); says(); h.go(1_500);
      same([h.tries(), h.threw.splice(0).length, told(w), h.open("a")], ["a!, a!, a!", 1, [], 1], `the operator says ${as}, with no room`); h.room = () => true; says();
      const all = ["settlement lost mail 1", ...(as === "lost" ? ["settlement lost mail 1 over 1 !"] : [])];
      same([h.tries(), h.threw, told(w), counted(w, "loses"), h.open("a")], ["a", [], as === "lost" ? ["a message_lost"] : [], all, 0], `the operator says ${as}, with room`);
      h.go(5_000); same([h.tries(), told(w), counted(w, "loses")], ["", [], all], "and the answer that waited is written by nobody");
    }
    {
      const { w, h } = begin(kit, [plain, loses]);
      h.client("plain", "a", "adm", "Put", ["#1"]); h.go(); h.answer(h.unit("a", "adm")); h.tries(); h.room = () => false; h.answer(h.unit("a", "fax"), "lost"); h.go(500); h.room = () => true;
      same([h.client("plain", "a", "fax", "Sent", [], "c2"), h.open("a")], ["received", 0], "the next message of the peer"); h.go(5_000); same([told(w), counted(w, "plain")], [[], []], "which says that it had the message");
    }
    {
      const { w, h } = begin(kit, [asks]);
      put(w, "a", "1"); h.go(); h.room = () => false; h.answer(h.unit("a", "bank"), "lost"); h.go(500); h.room = () => true; w.now += 5_000;
      h.try(() => w.timers(w.served[0]!, "a")); h.go(5_000); same([told(w), counted(w, "asks"), h.open("a")], [[], [], 0], "a timeout of the contract, which ends the conversation");
    }
    {
      const { w, h } = begin(kit, [pair, loses]);
      h.client("pair", "a", "adm", "Put", ["#1"]); h.go(); h.answer(h.unit("a", "adm")); h.room = () => false; h.answer(h.unit("a", "fax"), "lost"); h.go(500); h.room = ({ kind }) => kind === "delivery";
      same([h.unit("a", "fax").messages.length, h.client("pair", "a", "fax", "Sent", [], "c2", "#1"), h.open("a")], [2, "received", 1], "of a unit of two the peer shows that it has the first");
      h.room = () => true; h.go(1_000); same([told(w), counted(w, "pair"), h.open("a")], [["a message_lost"], ["settlement lost fax 1 over 1 !"], 0], "so the second alone is a loss");
    }
  } },
  { name: "what the client of a request has in its answer, on a port with no URL, is no loss, also at the try that finds room; a run that ends first takes with it that it was read, and the next one counts nothing either", run(kit, { copy }) {
    for (const reads of [true, false]) {
      const { w, h } = begin(kit, [copy]);
      same(reads ? asks_(kit, h, "copy", "a", "adm", "Put", ["#1"], "c1") : h.client("copy", "a", "adm", "Put", ["#1"]), "received", "a client"); h.tries(); h.room = () => false; nowhere(kit, h, h.unit("a", "adm")); h.go(2_500);
      same([h.tries(), told(w), w.notices, h.open("a")], ["a!, a!, a!", [], [], 1], "with no room"); h.room = () => true; h.go(1_000);
      same([h.tries(), told(w), w.notices.length, counted(w, "copy"), h.open("a")], reads ? ["a", [], 0, ["settlement unknown"], 0] : ["a", ["a message_lost"], 1, ["settlement lost adm 1 over 1 !"], 0], reads ? "its client has read it" : "nobody has");
    }
    for (const end of ["stop", "kill"] as const) for (const reads of [true, false]) {
      const { w, h } = begin(kit, [copy]), what = `${end}, ${reads ? "its client has read it" : "nobody has"}`;
      same(reads ? asks_(kit, h, "copy", "a", "adm", "Put", ["#1"], "c1") : h.client("copy", "a", "adm", "Put", ["#1"]), "received", "a client"); h.room = () => false; nowhere(kit, h, h.unit("a", "adm")); h.go(500);
      if (end === "stop") { for (const { dr } of w.its.values()) dr.stop(); w.logs.stop(); }
      w.open(); const h2 = new Host(w); h2.go(); const unit = h2.unit("a", "adm");
      same([unit.again, kit.left.inAnswer.has(unit)], [true, false], `${what}: the next run hands it over again, and knows of no answer`);
      nowhere(kit, h2, unit); h2.go(1_000);
      same([h2.threw, told(w), w.notices, counted(w, "copy"), w.its.get("copy")!.unknown.length, h2.open("a")], [[], [], [], [], 1, 1], `${what}: an earlier run may have handed it to somebody, so it is in flight, and no loss`);
    }
  } },
  { name: "a step that shows a loss counts it once it finds room: until then nothing of it is told, or kept, and of an `Ack` whose own answer waits for the disk it is not counted again", run(kit, { two }) {
    {
      const { w, h } = brokered(kit, two);
      h.room = () => false; same([sends(h, "a", "Job", "j1", 3), sends(h, "a", "Job", "j1", 3), told(w), counted(w, "two")], ["room", "room", [], []], "the third send of a job comes first, with no room");
      h.room = () => true; same([sends(h, "a", "Job", "j1", 3), told(w), counted(w, "two")], ["received", [], ["delivery work 2"]], "with room");
      same(h.client("two", "a", "cli", "End", [], "c1"), "received", "the client"); h.answer(h.unit("a", "work"));
      h.room = () => false; same([sends(h, "a", "Job", "j2", 2), told(w)], ["room", []], "one that is past the budget, with no room");
      h.room = () => true; same([sends(h, "a", "Job", "j2", 2), told(w), counted(w, "two")], ["received", ["a broker_sends_lost"], ["delivery work 2", "delivery work 1 over 1 !"]], "and with room");
    }
    for (const first of ["the answer", "the next send"] as const) {
      const { w, h } = brokered(kit, two);
      same(sends(h, "a", "Short", "j1", 1), "received", "a job that ends at once"); h.tries(); h.room = ({ kind }) => kind === "delivery"; h.answer(h.unit("a", "work"), "lost"); h.go(1_500);
      same([h.tries(), counted(w, "two")], ["a!, a!", []], "its `Ack` was lost, and there is no room to say so"); if (first === "the answer") { h.room = () => true; h.go(1_000); }
      same(sends(h, "a", "Short", "j1", 2), "received", "the broker sends it again"); h.room = () => true; h.go(2_000);
      same([told(w), counted(w, "two")], [[], [first === "the answer" ? "settlement lost work 1" : "delivery work 1"]], `${first} is written first: one loss`);
    }
  } },
  { name: "what a step says to a log is no message that can be lost: what it appends has no peer, and its `Ack` to the log ends no job of a broker, so a message beside it that the broker refuses is a loss", run(kit, { two }) {
    const { w, h } = brokered(kit, two);
    same(sends(h, "a", "Job", "j1", 1), "received", "a job"); put(w, "a", "1", "2", "3"); h.go();
    same([[...w.store.log("out")!.pieces[0]!.records.from(0)].length, h.units("a", "out").length, h.units("a", "jobs").length, h.unit("a", "work").messages.map((m) => m.msg)], [3, 0, 0, ["Note"]], "three entries, each appended, and what the peers were given");
    for (const n of [1, 2, 3]) { h.answer(h.unit("a", "work"), "lost"); same([told(w), counted(w, "two").length], [n < 3 ? [] : ["a message_lost"], n], `the broker refuses the note ${n}`); }
    same([counted(w, "two"), h.open("a")], [["settlement lost work 1", "settlement lost work 1", "settlement lost work 1 over 1 !"], 0], "what is counted");
  } },
  { name: "what a log gives again is no send that reached no step, and a `Truncated` in the place of messages that are gone is no loss", run(kit, { copy }) {
    const { w, h } = open(kit, [copy], { limits: { in: { age: 10_000 } } }), s = w.served[0]!;
    w.breaches = []; put(w, "b", "0"); put(w, "a", "0", "n1", "w"); h.go(5_000); put(w, "a", "2", "3"); h.go(12_000); h.try(() => w.timers(s, "a")); h.go();
    same([told(w), counted(w, "copy"), h.threw], [[], [], []], "what is counted");
    same(w.lines("copy").flatMap((l) => { const e = JSON.parse(l) as TraceEntry; return e.log && e.x === "a" ? [e.log.held ? "again" : e.log.mark ? "Truncated" : ""] : []; }), ["", "", "again", "", "Truncated"], "what the log gave of one key");
  } },
  { name: "nobody reads in an answer what a step on a message of a log sends: on a port with no URL it is lost, also in the conversation of a request that was answered before; and what the step of a request sends there is found beside what it appends", run(kit, { two }) {
    const { w, h } = brokered(kit, two);
    same(asks_(kit, h, "two", "a", "work", "Job", [], "j1", { delivery: 1 }), "received", "a job"); put(w, "a", "1"); h.go();
    nowhere(kit, h, h.unit("a", "work")); same([told(w), counted(w, "two")], [[], ["settlement lost work 1"]], "the note of the step on the entry");
    same(asks_(kit, h, "two", "a", "cli", "Tell", ["#2"], "c1"), "received", "a client, whose step appends first"); nowhere(kit, h, h.unit("a", "cli"));
    same([told(w), counted(w, "two"), h.open("a"), h.threw], [[], ["settlement lost work 1", "settlement unknown"], 0, []], "and its answer, which it has read");
  } },
];
