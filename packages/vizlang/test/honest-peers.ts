// L0-F8 (docs/design/durable-l0.md, section 3): honest peers played at random against the runtime, with no model beside
// it. Each seed makes a contract, a component that follows it whatever comes, and peers that keep it: a peer sends what
// its own state allows, takes the messages of the component in order (or as the port's faults let the network), and does
// not know what the component did with what it sent. The network holds what is on its way in both directions for any
// time; each settlement comes any time after the take. A broker delivers again what it has not seen acknowledged. One with
// `dead_letter N` keeps to the rules of docs/design/f9-redelivery-proof.md, section 1: it holds one message of a key at a time,
// sends it N times at most, and then gives it up, after the last Nack or when its time ends, and reports that to the runtime. The
// port is one the component provides or requires; a contract timeout ends a conversation, its peer is not told, and what the
// component sent there still comes, after what it sends next too, or never; where the component can open a conversation, the timeout's handler does.
// A sender in durable mode hands up to two messages in one unit, and hands it again when its answer is lost.
// Six claims, none of which reads how the runtime reached its answer:
//   - no loss: a message leaves the messages in flight only once its peer took it, or the network lost it;
//   - I6: the point of the peer after its last send that the runtime took off the network is one of the configurations;
//   - a deferral ends: once every peer took what was sent to it and the settlements came, no message on its way is
//     deferred;
//   - a violation is one the model gives: some run of the contract's two sides (`Runs`, written here apart from the
//     runtime and the step function) with the steps taken so far has the queue full, or the port at its `max`. The
//     refused step changes nothing, and the walk goes on;
//   - a message that the component's state takes is not rejected, whatever else came in its unit (L0-F16; where the
//     contract has no window);
//   - a unit that comes again is told the same of each message, also by a later run, and nothing changes.
// Half of the walks have a bound on what the runtime keeps of a peer at its smallest, or just above (`TIGHT`): a bound may
// add a wait, never a loss.
//   tsx test/honest-peers.ts [seed]        (one seed alone, with its programs and what happened)
//   tsx test/honest-peers.ts --mutations   (the runtime with each defect that this test once missed: each must fail)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type { Outbound, Scheduled } from "../src/runtime/index.js";
import type { DurableRuntime, HandOff } from "../src/runtime/durable/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";

const MUTATE = process.argv[2] === "--mutations";
const ONLY = MUTATE || process.argv[2] === undefined ? 0 : Number(process.argv[2]);
if (!Number.isSafeInteger(ONLY) || ONLY < 0) { console.error("usage: tsx test/honest-peers.ts [seed | --mutations]"); process.exit(2); }
// (the first walk of a program is `LONG` times as long)
const SEEDS = 546, WALKS = 12, STEPS = 34, LONG = 4, DAY = 86_400_000;
/** the messages that these walks may have deferred, all in all, but for WAITS: none comes as far ahead of its peer as durable-l0.md, 6.7,
 *  lets it (rule 3). A rule that made one wait more would show here alone. */
const DEFERRED = 0;
/** the messages of a broker that wait for the settlement of an `Ack` that the broker may have taken, or for a dead letter
 *  (f9-redelivery-proof.md, 9.4, L3) */
const WAITS = 64;
/** the messages that a later one of their peer settled, all in all: fewer is a receipt that is no longer inferred, more is
 *  one that needs a proof. (21 are of the last two written contracts. 26 are of brokers, most since with an id on both the next message of a key shows
 *  that the first `Ack` of the one before was taken, f9-redelivery-proof.md, 9.4, L3; with `dedup` there is none: durable-l0.md, L0-F25. Four are of a port with a
 *  `reorder` budget: durable-l0.md, 6.4b. Five are of a queue with no order whose second message was not handed yet: what shows that the peer had
 *  one of the two shows that it had the first) */
const SETTLED_BY_SEND = 226;
const FORMS = ["", "late", "line", "date", "timeout", "dedup", "dup", "loss", "reorder", "redeliver", "dead_letter", "redeliver_dedup", "redeliver_loss"] as const;
const KINDS = ["plain", "keyed", "instance"] as const;
type Form = (typeof FORMS)[number];
const redelivers = (f: Form) => f.startsWith("redeliver") || f === "dead_letter", loses = (f: Form) => f.endsWith("loss");

const rng = (seed: number) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

interface Move { from: number; m: string; to: number }
interface Program { lead: string[]; form: Form; kind: (typeof KINDS)[number]; states: number; queue: number; max: number; moves: Move[]; /** the N of `dead_letter N` */ most: number; svc: string; comp: string; valued: boolean; needs: boolean; noId: boolean; its: string[]; mine: string[] }

/** Contracts written for what a generated one seldom has, by the number of the seed after the last. A move is `from
 *  message to`. Every second walk begins with `lead`, on `#a` unless it says `#b`: the client `sends` a message, the
 *  first on its way `comes` (or the first two, in a `unit`), the component `tells` one, the client `takes` the first
 *  sent to it, its settlement comes (`settles`), a `day` passes, what comes and is not taken is handed again (`comes
 *  kept`), the broker delivers `again`, the client starts `anew`. `waits`: the state with the timeout; `reopens`: what its
 *  handler sends. `most`: the N of `dead_letter N`; the broker `gives` its message up. A day that `drops`: what a timeout then discards never comes. */
const WRITTEN: { form: Form; needs?: true; queue: number; max: number; waits?: number; reopens?: string; most?: number; moves: string; lead: string }[] = [
  // B comes too late, and the client goes on from S3, where a later C implies no receipt of the second X
  { form: "date", queue: 2, max: 2, moves: "0 A 1, 1 X 2, 2 B 3, 2 C 4, 3 C 5, 4 Y 7, 5 A 6, 6 C 7",
    lead: "sends A, comes, tells X, takes, settles, sends B, day, comes, sends C, comes, tells Y, takes, settles, sends A, comes, tells X, sends C, comes" },
  // the component's timeout ends the conversation, and the client in S2 is not told
  { form: "timeout", queue: 2, max: 2, waits: 2, moves: "0 A 1, 1 X 2, 2 C 7, 2 A 6, 6 C 7",
    lead: "sends A, comes, tells X, takes, settles, day, sends A, comes, tells X, sends C, comes" },
  // the broker delivers again before the Nack reaches it
  { form: "redeliver", queue: 1, max: 1, moves: "0 A 1, 1 Ack 0, 1 Nack 0", lead: "sends A, comes, again, tells Nack, comes" },
  // the client's second A is on its way when Y ends the conversation
  { form: "", needs: true, queue: 2, max: 2, moves: "0 A 1, 0 B 3, 3 A 5, 1 A 5, 1 Y 5, 1 X 2, 2 B 5",
    lead: "sends A, comes, sends A, tells Y, takes, settles, comes, tells X, sends B, comes" },
  // D and B in one unit, and B is too late: the component takes D alone
  { form: "late", queue: 3, max: 2, moves: "0 A 1, 1 X 2, 2 D 3, 3 B 4, 2 E 5, 4 E 6, 5 Y 8, 6 A 7, 7 C 8, 2 C 8",
    lead: "sends A, comes, tells X, takes, settles, sends D, sends B, day, unit, sends E, comes, tells Y, takes, settles, sends A, comes, tells X, sends C, comes" },
  // the broker gives A up and starts again, and the component, which is not told, is still in S2: it rejects the next A
  { form: "dead_letter", most: 1, queue: 2, max: 2, moves: "0 A 1, 1 Ack 3, 1 Nack 2, 2 B 3", lead: "sends A, comes, tells Nack, takes, gives, sends A, comes, gives, sends A, comes" },
  // an opening refused past `max` while X is in flight, and handed again: the client is in S2 all the time, and has
  // not taken Y
  { form: "", queue: 2, max: 1, moves: "0 C 1, 1 X 8, 1 A 2, 0 A 2, 2 A 3, 3 Y 4, 4 B 8, 2 Y 5, 2 B 8, 5 B 8",
    lead: "sends C, comes, tells X, #b sends C, #b comes, sends A, comes kept, #b tells X, #b takes, #b settles, comes, takes, settles, comes, tells Y, sends B, comes" },
  // the broker delivers again from S2, where it has not seen that A is taken; the component answers from its record
  { form: "redeliver_dedup", queue: 1, max: 1, moves: "0 A 1, 1 Ack 3, 1 Nack 2, 2 A 1, 2 B 3", lead: "sends A, comes, tells Nack, takes, again, comes, tells Ack" },
  // P and Q (B and D) in one unit cross Y; C, sent after them, says nothing of Y
  { form: "", queue: 3, max: 1, moves: "0 A 1, 1 Y 2, 1 B 3, 3 D 4, 4 C 5, 2 C 5, 5 X 8", lead: "sends A, comes, tells Y, sends B, sends D, unit, sends C, comes" },
  // an opening refused past `max` while X is on its way; the component takes D for another opening, which says nothing
  // of X
  { form: "", queue: 3, max: 1, moves: "0 C 1, 1 X 8, 1 A 2, 0 A 2, 2 D 3, 3 B 4, 3 Y 8, 4 Y 8, 0 D 5, 5 Z 6, 6 B 4",
    lead: "sends C, comes, tells X, #b sends C, #b comes, sends A, unit, #b tells X, #b takes, #b settles, sends D, comes, tells Z, sends B, comes" },
  // the redelivery of A is on its way while the Ack and X settle, past the bound on the side (2 places); the broker is in
  // S3 and has not taken Y
  { form: "redeliver_loss", queue: 3, max: 1, moves: "0 A 1, 1 Nack 0, 1 Ack 2, 2 X 3, 3 Y 4, 4 A 1",
    lead: "sends A, comes, again, tells Ack, tells X, takes, takes, settles, settles, tells Y, comes" },
  // the broker gives A up with the Nack still in flight, and the component takes D in the state where that conversation is
  { form: "dead_letter", most: 1, queue: 2, max: 1, moves: "0 A 1, 0 D 3, 1 Nack 2, 1 Ack 4, 2 D 3, 3 Ack 4",
    lead: "sends A, comes, tells Nack, gives, sends D, comes, tells Ack, takes, takes, settles, settles" },
  // the timeout's handler opens the conversation again with Z, and the client never gets the X of the first
  { form: "timeout", needs: true, queue: 2, max: 1, waits: 1, reopens: "Z", moves: "0 X 1, 1 A 2, 0 Z 3, 3 A 4, 4 Y 5, 2 Y 5, 5 B 6",
    lead: "tells X, day drops, takes, sends A, comes, tells Y, takes, sends B, comes" },
  // the timeout discards Y, which never comes: the client takes the Z of its handler in S2, and sends C before the second X
  { form: "timeout", needs: true, queue: 1, max: 1, waits: 3, reopens: "Z", moves: "0 X 1, 0 E 6, 1 A 2, 2 Y 3, 3 B 6, 2 Z 4, 4 C 5, 5 X 6, 0 Z 7, 7 X 8, 8 C 6",
    lead: "tells X, takes, settles, sends A, comes, tells Y, day drops, takes, settles, tells X, sends C, comes" },
  // the time of the second delivery ends while the component works; its Ack is of a message that the broker holds no more, and
  // says nothing of the next A
  { form: "dead_letter", most: 2, queue: 2, max: 1, moves: "0 A 1, 1 Nack 0, 1 Ack 2, 2 A 1",
    lead: "sends A, comes, tells Nack, takes, again, comes, gives, tells Ack, sends A, comes, takes, settles, tells Nack, takes, again, comes, tells Ack, takes" },
  // X ends the conversation while B is on its way, and takes the client from S3 to S4, which sends A too. The client starts again after it took X, so
  // it is in S7 and took Y when it sends C, and there is room for Z. (With X still to come, it goes to S8, and Y is on its way)
  { form: "", queue: 1, max: 1, moves: "0 A 1, 1 X 2, 1 Y 6, 1 B 3, 3 X 4, 4 A 5, 5 C 8, 6 C 7, 7 Z 2, 8 Z 2",
    lead: "sends A, comes, sends B, tells X, comes, takes, anew, sends A, comes, tells Y, takes, sends C, comes, tells Z" },
  // the broker delivers again twice, and has taken no Nack: the first one was sent before the second delivery was taken. (No
  // answer leads back to S0: a conversation that is there again is over, and then an old Nack may still come at the start, which hides it)
  { form: "redeliver", queue: 2, max: 1, moves: "0 A 1, 1 Ack 2, 1 Nack 2, 2 A 1",
    lead: "sends A, comes, tells Nack, again, comes, tells Nack, again, comes" },
];

/** The states a contract may be in with a message of the broker that has no Ack or Nack yet. */
function owing(all: readonly Move[]): Set<number> {
  const owes = new Set<number>(), settled = new Set([0]), todo: [number, boolean][] = [[0, false]];
  for (const [s, open] of todo) for (const x of all) if (x.from === s) {
    const next = x.m === "Ack" || x.m === "Nack" ? false : "ABCDE".includes(x.m) ? true : open, set = next ? owes : settled;
    if (!set.has(x.to)) { set.add(x.to); todo.push([x.to, next]); }
  }
  return owes;
}

/** A contract, and the component whose state is the contract's: `adm` tells it what to send. */
function program(seed: number): Program | null {
  const rnd = rng(seed), int = (n: number) => Math.floor(rnd() * n), given = WRITTEN[seed - SEEDS - 1];
  const form = given?.form ?? FORMS[seed % FORMS.length], broker = redelivers(form), most = form === "dead_letter" ? given?.most ?? 1 + Math.floor(seed / FORMS.length) % 3 : Infinity;
  const kind = given || broker ? "keyed" : form === "timeout" ? KINDS[1 + Math.floor(seed / FORMS.length) % 2] : KINDS[Math.floor(seed / FORMS.length) % 3], one = kind === "instance", open = kind !== "plain";
  const states = given ? 9 : 4 + int(3), queue = given?.queue ?? 1 + int(3), max = given?.max ?? (kind === "keyed" ? 1 + int(2) : 1), valued = !given && !broker && form !== "line" && int(4) === 0;
  // (on a port the component requires, the component may open a conversation too)
  const needs = given ? !!given.needs : !broker && form !== "dedup" && rng(seed + 50_000)() < 0.4, opens = needs ? 0.3 : 0;
  const its = given ? ["A", "B", "C", "D", "E"] : ["A", "B", "C"], mine = [...(broker ? ["Ack", "Nack"] : []), ...(given ? ["X", "Y", "Z"] : broker ? [] : ["X", "Y"])];
  const all: Move[] = given ? given.moves.split(", ").map((x) => { const [from, m, to] = x.split(" "); return { from: Number(from), m, to: Number(to) }; }) : [];
  // (a port with conversations has final states, one without goes on)
  for (let from = 0; !given && from < states - (open ? 1 : 0); from++) for (const m of [...its, ...mine])
    if (rnd() < (its.includes(m) ? (from ? 0.45 : 0.6) : open && !from ? opens : 0.35)) all.push({ from, m, to: open ? 1 + int(states - 1) : int(states) });
  if (!all.some((x) => !x.from && its.includes(x.m))) all.push({ from: 0, m: "A", to: 1 });
  if (!given && form === "timeout" && needs && !all.some((x) => !x.from && mine.includes(x.m))) all.push({ from: 0, m: "X", to: 1 + seed % (states - 1) });
  if (broker) for (const m of ["Ack", "Nack"]) if (!all.some((x) => x.m === m)) all.push({ from: 1, m, to: 1 + int(states - 1) });
  // (a broker's contract takes no message while the last one has no answer: `type.broker_second_message`)
  let owes = owing(all);
  while (broker) {
    const at = all.findIndex((x) => owes.has(x.from) && its.includes(x.m));
    if (at < 0) break;
    if (given) throw new Error(`honest-peers: the contract '${given.moves}' takes a second message before the answer`);
    all.splice(at, 1);
    owes = owing(all);
  }
  const live = new Set([0]);
  for (const x of live) for (const y of all) if (y.from === x) live.add(y.to);
  const moves = all.filter((x) => live.has(x.from)), used = [...its, ...mine].filter((m) => moves.some((x) => x.m === m));
  if (broker && !["Ack", "Nack"].every((m) => used.includes(m))) return null;
  const final = (s: number) => !moves.some((x) => x.from === s), timed = form === "late" || form === "line" || form === "date";
  const field = (m: string) => (m === "B" && timed ? form === "late" ? "(t: time[0ms..1ms])" : form === "date" ? "(t: Day[0..1])" : "(t: H[0..1])" : m === "C" && valued ? "(v: K)" : "");
  const at = open && !one ? "st[k].s" : "st", port = open && !one ? "cli[k]" : "cli";
  const go = (x: Move) => (open && !one ? (final(x.to) ? "remove st[k]" : `st[k] = { s: ${x.to} }`) : `st = ${open && final(x.to) ? 0 : x.to}`) + (mine.includes(x.m) ? `  send ${port}!${x.m}` : "");
  const chain = (xs: Move[]) => xs.reduceRight((rest, x) => `if ${at} == ${x.from} { ${go(x)} }${rest && ` else { ${rest} }`}`, "");
  const body = (m: string, sends: boolean) => {
    const xs = moves.filter((x) => x.m === m), first = xs.find((x) => !x.from);
    if (!open || one) return chain(xs);
    const rest = chain(xs.filter((x) => x.from || given));
    const opened = first && [final(first.to) ? "" : `st[k] = { s: ${first.to} }`, sends ? `send ${port}!${m}` : ""].filter((x) => x).join("  ");
    return `if k in st { ${rest} }${opened ? ` else { ${opened} }` : ""}`;
  };
  // the state whose timeout ends the conversation, and the message it brings, which the peer never sends
  const done = moves.find((x) => final(x.to))?.to, waits = given ? given.waits : form === "timeout" ? moves.find((x) => x.to && !final(x.to))?.to : undefined;
  if (form === "timeout" && (!open || waits === undefined || done === undefined)) return null;
  const reopens = waits === undefined || !needs ? undefined : given ? moves.find((x) => !x.from && x.m === given.reopens) : moves.find((x) => !x.from && mine.includes(x.m));
  const [q, x] = needs ? ["!", "?"] : ["?", "!"];
  const sends = used.filter((m) => mine.includes(m)), key = open ? "key k: K  " : "", keyField = open && !one ? "(k: K)" : "";
  const fault = broker ? `redeliver on cli${loses(form) ? ", loss 1 on cli" : ""}${most < Infinity ? `, dead_letter ${most} on cli` : ""}` : ["dup", "loss", "reorder"].includes(form) ? `${form} 1 on cli` : "";
  const args = (m: string) => (field(m) ? `(${field(m)[1]})` : "");
  return { lead: given?.lead.split(", ") ?? [], form, kind, states, queue, max, moves, most, valued, needs, noId: form === "redeliver" && (!!given || seed % 2 === 0), its: used.filter((m) => its.includes(m)), mine: sends,
    svc: `type K = opaque${form === "line" ? "\ntype H = timeline" : form === "date" ? "\ntype Day = date 1d in @2027-01-01 .. @2028-01-01 zone +00:00" : ""}
contract Admin { ${one ? key : ""}${["Tick", ...sends.map((m) => `T${m}`)].map((m) => `message ${m}${m === "Tick" ? "" : keyField}`).join("  ")}  queue 1
  protocol { initial I  I ? Tick -> I${sends.map((m) => `  I ? T${m} -> I`).join("")} } }
contract Cli {
  ${key}${used.map((m) => `message ${m}${field(m)}`).join("  ")}${waits === undefined ? "" : "  message Late"}
  queue ${queue}
  protocol { initial S0 ${moves.map((y) => ` S${y.from} ${its.includes(y.m) ? q : x} ${y.m} -> S${y.to}`).join("")}${waits === undefined ? "" : ` S${waits} after 1ms ${q} Late -> S${done}`} }
}
service S { ${needs ? "requires" : "provides"} cli: Cli${kind === "keyed" ? ` max ${max}` : ""}${form === "dedup" || form === "redeliver_dedup" ? " dedup" : ""}  provides adm: Admin${fault ? `  faults { ${fault} }` : ""}${form === "late" || form === "timeout" ? "  time { timer lag 1ms }" : ""} }`,
    comp: `component C for S${one ? " per one: K" : ""} {
  var st: ${open && !one ? `map K -> { s: int[0..${states - 1}] } max ${max + 1}` : `int[0..${states - 1}] = 0`}
${used.filter((m) => its.includes(m)).map((m) => `  on ${port}?${m}${args(m)} { ${body(m, false)} }`).join("\n")}
${waits === undefined ? "" : `  on ${port}?Late { ${reopens ? (one ? go(reopens) : `if k in st { ${go(reopens)} }`) : one ? "st = 0" : "if k in st { remove st[k] }"} }\n`}  on adm?Tick { }
${sends.map((m) => `  on adm?T${m}${keyField && "(k)"} { ${body(m, true)} }`).join("\n")}
}` };
}

interface Way { m: string; id: string; value: unknown[]; state: number; took: Set<string>; again?: true; /** the broker's count of its sends of it */ nth?: number }
interface Peer { state: number; coming: { id: string; m: string; old?: true }[]; way: Way[]; took: Set<string>; lost: Set<string>; owed: string[]; turned: boolean; held?: Way[]; made: number; got: number; last?: Way; unacked?: Way; /** the message whose `Ack` the component sent */ answered?: string; /** the message whose redelivery was answered with that `Ack` */ again?: string; /** `dead_letter`: how often the broker sent `unacked` */ sent: number; /** the messages that it gave up */ over: Set<string>; /** the message that each answer is for */ of: Map<string, Way | undefined> }
/** (a client that was turned away may start its conversation again once it took all that was sent to it and the
 *  component's side is closed). `each`: the outcomes of a unit's messages, in order */
type Answer = { outcome: string; each?: string[]; reason?: string; violation?: { kind: string }; sent?: { id: string; port: string; msg: string; key?: unknown }[] };
/** a message of the component, as the runtime keeps it for its peer */
type Logged = { n: number; m: string; id?: string };
/** `gaveUp`: the broker's report of a dead letter. The runtime under test, as its host sees it (`blurred`: what a configuration may take at any later point, its side
 *  being bounded) */
interface Host { take(msgs: { m: string; id: string; value: unknown[]; nth?: number }[], key?: string, copy?: boolean): Answer; adm(m: string, value: unknown[], id: string): Answer; gaveUp(x: { m: string; id: string; value: unknown[]; nth?: number }, key: string): Answer; settle(id: string, how: "received" | "lost"): boolean; flight(): Set<string>; side(q: string): { cl: { e: string; p: number[]; f: string[] }[]; log: Logged[]; blurred: Logged[] } | null; restart(): void; due(now: number): { key?: string; d: Answer }[] }

const stats = { programs: 0, walks: 0, sent: 0, received: 0, rejected: 0, refused: 0, deferred: 0, waits: 0, points: 0, settledBySend: 0, restarts: 0, violations: 0, timeouts: 0, reopened: 0, units: 0, mixed: 0, retried: 0, requires: 0, anew: 0, kept: 0, letters: 0, told: 0 };
const byForm: Record<string, number> = {};

/** the runtimes under test: the code's, or a copy of it with some of its text replaced */
interface Code { Runtime: typeof import("../src/runtime/index.js").Runtime; DurableRuntime: typeof DurableRuntime }
type Edit = { from: string; to: string; file?: "durable" };
let copies = 0;
async function codeOf(tmp: string, edits: Edit[]): Promise<Code> {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src"), dir = edits.length ? path.join(tmp, `code-${++copies}`) : src;
  if (edits.length) {
    fs.cpSync(src, dir, { recursive: true });
    for (const e of edits) {
      const file = path.join(dir, "runtime", e.file ?? "", "index.ts"), text = fs.readFileSync(file, "utf8");
      if (text.split(e.from).length !== 2) throw new Error(`the text to replace, '${e.from}', occurs ${text.split(e.from).length - 1} times in ${file}`);
      fs.writeFileSync(file, text.replace(e.from, () => e.to));
    }
  }
  const at = (f: string) => import(pathToFileURL(path.join(dir, "runtime", f)).href) as Promise<Code>;
  return { Runtime: (await at("index.ts")).Runtime, DurableRuntime: (await at("durable/index.ts")).DurableRuntime };
}
/** the bounds on what the runtime keeps of a peer, at their smallest, and one just above */
const TIGHT: Edit[][] = [
  [{ from: "const PEER_KEEP = 64;", to: "const PEER_KEEP = 0;" }],
  [{ from: "const PEER_PLACES_MAX = 8_192;", to: "const PEER_PLACES_MAX = 1;" }],
  // (a side of two messages is bounded, and one message sent after it is told apart)
  [{ from: "const PEER_PLACES_MAX = 8_192;", to: "const PEER_PLACES_MAX = 2;" }],
];
/** the contract timeouts the runtime asked for, which the host fires once due */
const alarms = (fire: (t: Extract<Scheduled, { port: string }>) => Answer) => {
  let set: Extract<Scheduled, { port: string }>[] = [];
  return {
    schedule: (t: Scheduled) => { if ("port" in t) set.push(t); },
    due: (now: number) => { const now0 = set.filter((t) => t.at <= now); set = set.filter((t) => t.at > now); return now0.map((t) => ({ ...(t.key !== undefined ? { key: t.key as string } : {}), d: fire(t) })); },
  };
};

function inMemory({ Runtime }: Code, gen: unknown, out: (o: Outbound) => void, clock: () => number, counter: () => number, breach: (b: string[]) => void): Host {
  const timers = alarms((t) => rt.timeout(t.entity, t.port, t.msg, t.generation, t.key));
  const rt = new Runtime(gen as never, { output: out, clock, schedule: timers.schedule, counters: { H: counter }, instanceKey: () => "#a", onBreach: (_e: string, b: string[]) => { breach(b); } } as never);
  const inst = () => (rt as unknown as { instances: Map<string, { inflight: Map<string, string[]>; peer: Map<string, { log: Logged[]; cfg: unknown; w?: number }> }> }).instances.get("e");
  return {
    take: ([x], key) => rt.receive("e", "cli", x.m, x.value, { ...(x.id ? { id: x.id, ...(x.nth ? { delivery: x.nth } : {}) } : {}), ...(key ? { key } : {}) }),
    adm: (m, value, id) => rt.receive("e", "adm", m, value, { id }),
    gaveUp: (x, key) => rt.deadLetter("e", "cli", x.m, x.value, { id: x.id, key, delivery: x.nth }),
    settle: (id, how) => { rt.settle("e", "cli", id, how === "lost" ? "lost" : "taken"); return true; },
    flight: () => new Set([...inst()?.inflight.entries() ?? []].filter(([q]) => q.startsWith("0|")).flatMap(([, ids]) => ids)),
    side: (q) => {
      const s = inst()?.peer.get(q), w = s?.w ?? 0, log = s?.log.filter((x) => x.n > w);
      return s ? { log: log!, blurred: s.log.filter((x) => x.n <= w), cl: (rt as unknown as { peerClosure(i: number, l: unknown, c: unknown): { e: string; p: number[]; f: string[] }[] }).peerClosure(0, log, s.cfg) } : null;
    },
    restart: () => {},
    due: timers.due,
  };
}
/** the durable runtime, whose units (a VIZ sender's hand-offs) and restarts are played too */
function durable({ DurableRuntime }: Code, gen: unknown, out: (o: Outbound) => void, clock: () => number, counter: () => number, breach: (b: string[]) => void): Host {
  const store = new MemoryStore();
  let generation = 0, dr!: DurableRuntime;
  const timers = alarms((t) => dr.timeout(t.entity, t.port, t.msg, t.generation, t.key));
  // the hand-off each message is in, and the key of its entry in the store
  const hands = new Map<string, HandOff>(), entry = new Map<string, unknown>();
  const start = () => {
    hands.clear();
    dr = new DurableRuntime(gen as never, { store, generation: ++generation, clock, copies: () => false, onBreach: (_e: string, b: string[]) => { breach(b); }, onUnknown: () => {}, schedule: timers.schedule, counters: { H: counter }, instanceKey: () => "#a",
      transport: (h: HandOff) => { h.messages.forEach((o, j) => { hands.set(o.id, h); entry.set(o.id, h.keys[j]); out(o); }); } } as never);
    dr.start();
    dr.wake("e");
  };
  start();
  const done = new Set<string>();
  const flight = () => {
    const there = new Set<unknown>((store.read("e").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => e.key));
    return new Set([...entry].filter(([, key]) => there.has(key)).map(([id]) => id));
  };
  return {
    take: (xs, key, copy) => {
      // (a unit that comes again is a VIZ sender's retry, answered from its commit: a broker, or a copy, comes alone)
      if (xs.length === 1 && (copy || xs[0].id.endsWith("0"))) return dr.receive("e", "cli", xs[0].m, xs[0].value, { id: xs[0].id, ...(xs[0].nth ? { delivery: xs[0].nth } : {}), ...(key ? { key } : {}), ack: () => {} });
      const a = dr.receiveUnit("e", "cli", xs.map((x) => ({ msg: x.m, values: x.value, id: x.id, ...(x.nth ? { delivery: x.nth } : {}) })), { ...(key ? { key } : {}), ack: () => {} });
      const each = a.deliveries.map((d) => d.outcome);
      return a.outcome === "taken" ? { outcome: each.find((d) => d !== "rejected" && d !== "refused") ?? each[0], each } : a.deliveries[a.deliveries.length - 1];
    },
    adm: (m, value, id) => dr.receive("e", "adm", m, value, { id, ack: () => {} }),
    gaveUp: (x, key) => dr.deadLetter("e", "cli", x.m, x.value, { id: x.id, key, delivery: x.nth, ack: () => {} }),
    settle: (id, how) => {
      const h = hands.get(id);
      done.add(id);
      // (a unit is answered whole: once each message of it was taken)
      if (h && h.messages.every((o) => done.has(o.id))) { for (const o of h.messages) hands.delete(o.id); h.done(how === "lost" ? "lost" : "taken"); }
      return !flight().has(id);
    },
    flight,
    side: () => null,
    restart: () => { start(); },
    due: timers.due,
  };
}

/** The runs of the two sides of one conversation that have the steps the runtime took: in each, the peer's state, the
 *  messages of the component it has not taken (`co`; one that a timeout discarded has a `-`, is not counted, and may never come), and
 *  what it sent that has not come (`u`). A `=` is on an answer to a message that the broker holds no more: it is counted, and
 *  moves nothing. A peer takes what comes at any time, whatever the runtime was told. A run in
 *  which what the peer sends comes at once says most of what is asked; where none does, `Runs` plays the steps again
 *  with sends that come later too (`early`), which are many more. */
class Runs {
  private set = new Map<string, { e: number; co: string[]; u: string[] }>();
  private readonly sent = new Set<string>();
  /** the component's state in the contract (0: no conversation) */
  m = 0;
  /** the component is in a conversation of a message that the broker gave up */
  private late = false;
  private early = false;
  private readonly steps: (() => string | null)[] = [];
  constructor(private readonly p: Program) { this.keep([{ e: 0, co: [], u: [] }]); }
  private keep(xs: { e: number; co: string[]; u: string[] }[]) { this.set = new Map(xs.map((x) => [JSON.stringify(x), x])); }
  private to(s: number, m: string): number | undefined {
    const t = this.p.moves.find((x) => x.from === s && x.m === m)?.to;
    return t !== undefined && this.p.kind !== "plain" && !this.p.moves.some((x) => x.from === t) ? 0 : t;
  }
  private all() {
    const { form, its } = this.p, open = this.p.kind !== "plain", seen = new Map(this.set), todo = [...seen.values()];
    const add = (x: { e: number; co: string[]; u: string[] }) => { const k = JSON.stringify(x); if (!seen.has(k)) { seen.set(k, x); todo.push(x); } };
    for (let x = todo.pop(); x; x = todo.pop()) {
      const { e, co, u } = x;
      // (the model forgets a conversation that is closed, with nothing in its queues, and the peer is at the start and nowhere else: `tidy`. It
      // keeps that of a message that a broker holds)
      if (open && e && !this.m && !co.length && !u.length && !redelivers(form)) { seen.delete(JSON.stringify(x)); add({ e: 0, co, u }); continue; }
      const alive = co.findIndex((y) => !y.startsWith("-"));
      for (let j = 0; j < co.length; j++) {
        if (form !== "reorder" && j !== alive && !co[j].startsWith("-")) continue;
        const left = co.filter((_y, k) => k !== j);
        add({ e: co[j].startsWith("=") ? e : this.to(e, co[j].replace("-", "")) ?? e, co: left, u });
        if (loses(form) || co[j].startsWith("-")) add({ e, co: left, u });
      }
      if (form === "dup") for (const m of this.sent) add({ e: this.to(e, m) ?? e, co, u });
      if (this.early && !loses(form) && form !== "reorder" && u.length < this.p.queue) for (const m of its) { const t = this.to(e, m); if (t !== undefined) add({ e: t, co, u: [...u, m] }); }
      if (loses(form) || form === "reorder") for (const m of its) { const t = this.to(e, m); if (t !== undefined) { if (loses(form)) add({ e: t, co, u }); else if (u.length < 2) add({ e: t, co, u: [...u, m] }); } }
      if (open && !this.m && !co.length && !u.length) add({ e: 0, co, u });
    }
    return [...seen.values()];
  }
  /** the peer's message `m` came: taken, or turned away. A run need not have a message that was `rejected` (it has no
   *  event, and changes nothing of the component) */
  came(m: string, outcome: string, copy: boolean): string | null { return this.step(() => this.cameNow(m, outcome, copy)); }
  /** whether the component's state takes `m` */
  takes(m: string): boolean { return this.to(this.m, m) !== undefined; }
  /** the component sent `m` */
  sends(m: string): string | null { return this.step(() => this.sendsNow(m)); }
  /** whether the queue is full in some run */
  full(): boolean { return this.step(() => (this.all().some((x) => this.held(x) >= this.p.queue) ? null : "not full"), true) === null; }
  timeout() { this.step(() => { this.m = 0; this.keep([{ e: 0, co: [], u: [] }, ...this.all().map((x) => ({ ...x, co: x.co.map((m) => (m.startsWith("-") ? m : `-${m}`)) }))]); return null; }); }
  /** the broker gave its message up: it starts again, and what is on its way to it is of that message */
  gaveUp() { this.step(() => { this.late = this.m !== 0; this.keep(this.all().map((x) => ({ e: 0, co: x.co.map((m) => (m.startsWith("=") ? m : `=${m}`)), u: [] }))); return null; }); }
  /** `f`, a step or (`asks`) a question, and the steps before it with `early` when no run has it */
  private step(f: () => string | null, asks = false): string | null {
    let wrong = f();
    if (wrong && !this.early) {
      this.early = true;
      this.sent.clear();
      this.m = 0;
      this.late = false;
      this.keep([{ e: 0, co: [], u: [] }]);
      for (const g of this.steps) g();
      wrong = f();
    }
    if (!asks) this.steps.push(f);
    return wrong;
  }
  private cameNow(m: string, outcome: string, copy: boolean): string | null {
    const { form } = this.p;
    const next = this.all().flatMap((x) => {
      const j = form === "reorder" || x.u[0] === m ? x.u.indexOf(m) : -1, t = x.u.length && form !== "reorder" ? undefined : this.to(x.e, m);
      return [...(t === undefined ? [] : [{ ...x, e: t }]), ...(j < 0 ? [] : [{ ...x, u: x.u.filter((_y, k) => k !== j) }]), ...(outcome === "rejected" || (copy && (!redelivers(form) || t === undefined)) ? [x] : [])];
    });
    if (outcome === "received") { this.m = this.to(this.m, m) ?? this.m; this.late = false; }
    if (!next.length) return `no run has the peer send ${m} here`;
    this.keep(next);
    return null;
  }
  private sendsNow(m: string) {
    // (where the runtime does not see the network whole, it may hold fewer messages than any run here)
    const all = this.all(), room = all.filter((x) => this.held(x) < this.p.queue);
    this.sent.add(m);
    this.m = this.to(this.m, m) ?? this.m;
    this.keep((room.length ? room : all).map((x) => ({ ...x, co: [...x.co, this.late ? `=${m}` : m] })));
    if (!this.m) this.late = false;
    return room.length || this.p.form === "dup" ? null : `${m} is sent, and the queue is full in every run`;
  }
  private held(x: { co: string[] }) { return x.co.filter((m) => !m.startsWith("-")).length; }
}

/** One walk; what is wrong, or null. */
function walk(code: Code, p: Program, gen: unknown, seed: number, how: "memory" | "durable", steps: number, led: boolean, trail: string[]): string | null {
  const rnd = rng(seed), int = (n: number) => Math.floor(rnd() * n);
  const keyed = p.kind === "keyed", keys = keyed ? ["#a", "#b"] : [""], ordered = p.form !== "reorder", conv = p.kind !== "plain", letters = p.form === "dead_letter";
  let now = p.form === "date" ? Date.UTC(2027, 0, 3) : 1000, height = 5, n = 0, faults = 1, broken: string | null = null;
  const runs = new Map(keys.map((k) => [k, new Runs(p)]));
  const next = (s: number, m: string) => p.moves.find((x) => x.from === s && x.m === m)?.to;
  const rest = (s: number) => (conv && !p.moves.some((x) => x.from === s) ? 0 : s);
  const peers = new Map<string, Peer>(keys.map((k) => [k, { state: 0, coming: [], way: [], took: new Set<string>(), lost: new Set<string>(), owed: [], turned: false, made: 0, got: 0, sent: 0, over: new Set<string>(), of: new Map<string, Way | undefined>() }]));
  const known = new Set<string>();
  const host = (how === "memory" ? inMemory : durable)(code, gen, (o) => {
    if (o.port !== "cli" || known.has(o.id)) return;
    known.add(o.id);
    const x = peers.get(keyed ? o.key as string : "")!;
    x.coming.push({ id: o.id, m: o.msg });
    x.owed.push(o.id);
    x.got++;
  }, () => now, () => height, (b) => { if (redelivers(p.form)) broken ??= `a broker that keeps its rules is told a breach: ${b.join("; ")}`; });
  const lostNow = (): string | null => {
    const there = host.flight();
    for (const [k, x] of peers) for (const id of x.owed) if (!there.has(id)) {
      if (!x.took.has(id) && !x.lost.has(id)) return `${id} on ${k || "cli"} is settled, and its peer has not taken it`;
      x.owed = x.owed.filter((y) => y !== id);
      stats.settledBySend++;
    }
    return null;
  };
  const point = (k: string, x: Peer): string | null => {
    const side = ordered ? host.side(keyed ? `0|${JSON.stringify(k)}` : "0|") : null;
    if (!side) return null;
    stats.points++;
    const first = x.way[0], state = first ? first.state : x.state, took = first ? first.took : new Set([...x.took, ...x.lost]);
    // (what is settled has no id any more: those the log still holds passed or not are told by the ones it can tell)
    const said = side.log.filter((y) => y.id !== undefined);
    const ok = side.cl.some((c) => c.e === `S${state}` && said.every((y) => c.p.includes(y.n) === took.has(y.id!)) && side.blurred.every((y) => y.id === undefined || took.has(y.id) || c.f.includes(y.m)));
    return ok ? null : `the peer of ${k || "cli"} was in S${state} when it sent its next message, with ${[...took].join() || "nothing"} taken, which no configuration holds: ${JSON.stringify(side)}`;
  };
  const receive = (k: string, x: Peer, xs: Way[], copy = false, kept = () => false): Answer & { kept?: true } => {
    const d = host.take(p.noId && how === "memory" ? xs.map((y) => ({ ...y, id: "" })) : xs, keyed ? k : undefined, copy || xs.some((y) => y.again));
    trail.push(`${k} ${xs.map((y) => y.m).join("+")} arrives: ${d.each?.join("+") ?? d.outcome}${d.reason ? `/${d.reason}` : ""}`);
    // (what the peer sends makes the component send nothing, so it breaks nothing)
    if (d.outcome === "violation") { broken ??= `the peer's message is refused with a violation, ${d.violation?.kind}`; return d; }
    // (its broker took the Ack while this send was on its way: the adapter acknowledges it again)
    if (d.outcome === "ignored") { if (x.unacked?.id === xs[0].id) broken ??= `${xs[0].m} is ignored, and the broker holds it`; delete x.held; return d; }
    if (xs.length > 1) stats.units++;
    if (d.outcome === "deferred") { if (d.reason === "acknowledgement") stats.waits++; else stats.deferred++; return d; }
    // (the record gives the Ack of a later step again, and the time of this delivery is long enough for it: f9-redelivery-proof.md, rule 12, and A11)
    if (d.outcome === "replayed" && x.unacked && x.answered === x.unacked.id) x.again = x.answered;
    const each = d.each ?? [d.outcome], turned = (o: string) => o === "rejected" || o === "refused";
    for (const o of each) if (o === "rejected") stats.rejected++; else if (o === "refused") stats.refused++; else stats.received++;
    if (each.some(turned) && !each.every(turned)) stats.mixed++;
    // (a unit whose answer is lost comes again, also after a restart: it is told the same of each message, and nothing changes)
    if (d.each && (xs.length > 1 || each.some(turned)) && !copy) {
      const was = [...host.flight()].join();
      if (stats.retried++ % 2) host.restart();
      const again = host.take(xs, keyed ? k : undefined, false);
      if (again.each?.join() !== each.join() || [...host.flight()].join() !== was) broken ??= `a unit that was ${each.join("+")} comes again, and is ${again.each?.join("+") ?? again.outcome}`;
    }
    // (its host may hand again what was turned away, as the message it was; the client has not moved)
    if (turned(d.outcome) && !xs.some((y) => y.again) && kept()) {
      stats.kept++;
      x.held = xs;
      // (a port that keeps no id of it cannot tell its retry from another send, durable-l0.md, section 3: the steps so far
      // are also those of a run with two)
      if (!p.needs && p.form !== "dedup" && p.form !== "redeliver_dedup") for (const y of xs) { const wrong = runs.get(k)!.came(y.m, "rejected", false); broken ??= wrong; }
      return { ...d, kept: true };
    }
    // (a copy of one that was rejected: that arrival is the one that counts)
    const was = x.held && d.outcome === "discarded" ? "rejected" : d.outcome;
    const fresh = !x.held && !copy && !["late", "date", "line"].includes(p.form);
    delete x.held;
    if (d.outcome === "received") { x.last = xs[each.lastIndexOf("received")]; }
    x.turned = each.some(turned);
    // (each message of a unit is a step of its own in the model: L0-F16)
    if (d.each && d.each.length !== xs.length) broken ??= `of a unit of ${xs.length} messages, ${d.each.length} have an outcome`;
    for (const [j, y] of xs.entries()) {
      const o = d.each?.[j] ?? was;
      if (o === "rejected" && fresh && !y.again && runs.get(k)!.takes(y.m)) broken ??= `${y.m} is rejected, and the component's state takes it`;
      if (o === "discarded" || (o === "replayed" && !redelivers(p.form))) continue;
      const wrong = runs.get(k)!.came(y.m, o, copy || !!y.again);
      broken ??= wrong;
    }
    return d;
  };
  const take = (k: string, x: Peer, j: number) => {
    const [c] = x.coming.splice(j, 1), to = next(x.state, c.m);
    x.took.add(c.id);
    // (an answer to a message that it gave up tells the broker nothing)
    const of = x.of.get(c.id);
    if (of && x.over.has(of.id)) { trail.push(`${k} takes ${c.m}, of ${of.m} that it gave up`); return; }
    if (to !== undefined) x.state = rest(to);
    if (c.m === "Ack" && x.unacked?.id === of?.id) delete x.unacked;
    trail.push(`${k} takes ${c.m}`);
  };
  const noPlace = (k: string) => !runs.get(k)!.m && [...runs.values()].filter((y) => y.m).length >= p.max;
  /** the broker gives up on the message it holds, and tells the runtime, at times more than once */
  const givesUp = (k: string, x: Peer, times: number) => {
    const it = x.unacked!;
    delete x.unacked;
    x.over.add(it.id);
    x.state = 0;
    for (let t = 0; t < times; t++) {
      const d = host.gaveUp(it, k);
      trail.push(`${k} gives ${it.m} up${t ? ", and says so again" : ""}: ${d.outcome}`);
      if (d.outcome !== (t ? "ignored" : "dead_letter")) broken ??= `the ${t ? "second " : ""}report of a dead letter is answered '${d.outcome}'${d.violation ? `, ${d.violation.kind}` : ""}`;
    }
    stats.letters++;
    stats.told += times - 1;
    runs.get(k)!.gaveUp();
  };
  for (let step = 0; step < steps; step++) {
    // (what `lead` says first, if this walk begins with it)
    const [at, act, which] = (led ? /^(#b )?(\w+)(?: (\w+))?$/.exec(p.lead[step] ?? "") : null)?.slice(1) ?? [];
    const k = act ? at?.trim() ?? keys[0] : keys[int(keys.length)], x = peers.get(k)!;
    const what = act ? { sends: 0, comes: 4, unit: 4, again: 8, tells: 9, takes: 11, settles: 12, day: 13, anew: 13, gives: 8 }[act]! : p.form === "timeout" && !int(8) ? 13 : int(14);
    if (what < 4) {
      const can = (act ? [which] : p.its).filter((m) => next(x.state, m) !== undefined); // (a written one too: with units the message before it may not have been handed yet)
      // (a broker holds one message of a key at a time)
      if (!can.length || x.way.length >= p.queue || (redelivers(p.form) && x.unacked)) continue;
      const m = can[int(can.length)], id = `m${++n}${int(2)}`;
      x.way.push({ m, id, value: m === "B" && p.form === "late" ? [now] : m === "B" && p.form === "date" ? [new Date(now).toISOString().slice(0, 10)] : m === "B" && p.form === "line" ? [height] : m === "C" && p.valued ? [`#v${n}`] : [], state: x.state, took: new Set([...x.took, ...x.lost]), ...(redelivers(p.form) ? { nth: 1 } : {}) });
      if (redelivers(p.form)) { x.unacked = x.way[x.way.length - 1]; x.sent = 1; }
      x.state = rest(next(x.state, m)!);
      stats.sent++;
      trail.push(`${k} sends ${m}`);
    } else if (what < 8) {
      if (!x.way.length) continue;
      // (the adapter takes no more from the broker than the port has places for)
      if (redelivers(p.form) && noPlace(k)) continue;
      const j = ordered || !faults || x.held ? 0 : int(x.way.length), xs = x.held ?? (how === "durable" && ordered && (act ? act === "unit" : int(steps > STEPS ? 2 : 4) === 0) && !x.way.slice(0, 2).some((y) => y.again) ? x.way.slice(0, 2) : [x.way[j]]);
      if (j) faults--;
      const d = receive(k, x, xs, false, () => (act ? which === "kept" : !letters && int(4) === 0));
      if (d.outcome !== "deferred" && !d.kept) x.way = x.way.filter((y) => !xs.includes(y));
    } else if (what === 8) {
      // a copy: the client's retry, or the network's; the broker's redelivery, of what it has not seen acknowledged
      if (redelivers(p.form)) {
        // (it delivers again after a time of its own, whatever it has taken of the component's replies: L0-F10)
        if (!x.unacked || x.way.length || x.again === x.unacked.id) continue;
        if (letters && (act ? act === "gives" : x.sent >= p.most)) { givesUp(k, x, act || int(3) ? 1 : 2); if (broken) return broken; continue; }
        x.sent++;
        x.unacked.nth!++;
        x.way.push({ ...x.unacked, again: true, state: x.state, took: new Set([...x.took, ...x.lost]) });
        const to = next(x.state, x.unacked.m);
        if (to !== undefined) x.state = rest(to);
        trail.push(`${k} delivers ${x.unacked.m} again`);
      } else if (x.last && !x.way.length && (p.form === "dedup" || (p.form === "dup" && faults))) {
        if (p.form === "dup") faults--;
        receive(k, x, [x.last], true);
      }
    } else if (what < 11) {
      if (!p.mine.length) continue;
      const m = act ? which : p.mine[int(p.mine.length)], d = host.adm(`T${m}`, keyed ? [k] : [], `a${++n}`);
      trail.push(`the component is told to send ${m}${k ? ` on ${k}` : ""}: ${d.outcome}`);
      // (sent once the step is committed; the durable runtime hands one unit at a time to the peer)
      for (const o of d.sent ?? []) if (o.port === "cli") { x.of.set(o.id, x.last); if (o.msg === "Ack") x.answered = x.last?.id; const wrong = runs.get(k)!.sends(o.msg); broken ??= wrong; x.made++; }
      if (d.outcome === "violation") {
        stats.violations++;
        const kind = d.violation?.kind, open = [...runs.values()].filter((y) => y.m).length;
        // (with a fault of the network that the runtime does not see, it may count a message until its settlement: C4f)
        const held = loses(p.form) || p.form === "dup" || p.form === "reorder" ? x.owed.length + x.made - x.got >= p.queue : runs.get(k)!.full();
        if (kind === "queue_full" ? !held : kind !== "too_many_conversations" || runs.get(k)!.m || open < p.max) return `${m} is refused with ${kind}, which no run of the model gives`;
      }
    } else if (what === 11) {
      if (!x.coming.length) continue;
      // (what a timeout discarded comes at any time; the others in their order)
      const old = x.coming.flatMap((c, q) => (c.old ? [q] : [])), alive = x.coming.findIndex((c) => !c.old);
      const j = old.length && !act ? [...old, ...(alive < 0 ? [] : [alive])][int(old.length + (alive < 0 ? 0 : 1))] : ordered || !faults ? 0 : int(x.coming.length);
      if (j && !old.length) faults--;
      if (loses(p.form) && faults && int(3) === 0) {
        faults--;
        const [c] = x.coming.splice(0, 1);
        x.lost.add(c.id);
        trail.push(`${k} never gets ${c.m}`);
      } else take(k, x, j);
    } else if (what === 12) {
      const id = x.owed.find((y) => x.took.has(y) || x.lost.has(y));
      if (id === undefined) continue;
      // (after a restart it may answer no hand-off, or a loss that another attempt may not have met: the message is
      // still owed)
      if (!host.settle(id, x.lost.has(id) ? "lost" : "received")) continue;
      x.owed = x.owed.filter((y) => y !== id);
      trail.push(`the settlement of ${id}`);
    } else if (conv && x.turned && !letters && x.state && !x.way.length && !x.coming.length && x.made === x.got && !runs.get(k)!.m && (act ? act === "anew" : int(2))) {
      // (the model forgets the conversation then, and its peer starts again)
      x.state = 0;
      stats.anew++;
      trail.push(`${k} starts again`);
    } else {
      now += (act ? 2 : int(3)) * (p.form === "date" ? DAY : 1);
      height += int(3);
      // a timeout: what the component sent on the conversation is its concern no more, and the peer is not told
      for (const { key, d } of host.due(now)) if (d.outcome !== "discarded") {
        // (its handler sends one message at most, on a conversation that begins with an empty queue)
        if (d.outcome !== "received") return `the timeout${key ? ` of ${key}` : ""} is ${d.outcome}${d.violation ? `, ${d.violation.kind}` : ""}, and it has the room of a new conversation`;
        const q = keyed ? key! : "";
        stats.timeouts++;
        trail.push(`${q} times out`);
        runs.get(q)!.timeout();
        // (what the handler sent on it is the start of another conversation)
        const y = peers.get(q)!, again = (d.sent ?? []).filter((o) => o.port === "cli");
        if (act ? which === "drops" : int(2)) y.coming = y.coming.filter((c) => again.some((o) => o.id === c.id));
        for (const c of y.coming) if (!again.some((o) => o.id === c.id)) c.old = true;
        for (const o of again) { const wrong = runs.get(q)!.sends(o.msg); broken ??= wrong; stats.reopened++; trail.push(`it sends ${o.msg} again`); }
        y.owed = y.owed.filter((id) => again.some((o) => o.id === id));
        y.made = y.got + again.filter((o) => !known.has(o.id)).length;
      }
      if (how === "durable" && !act && int(3) === 0) { stats.restarts++; trail.push("the run restarts"); host.restart(); }
    }
    if (broken) return broken;
    const wrong = lostNow() ?? (how === "memory" ? [...peers].map(([q, y]) => point(q, y)).find((d) => d) : null);
    if (wrong) return wrong;
  }
  // a deferral ends: every peer takes what comes, and the settlements arrive
  for (let round = 0; round < 4; round++) for (const [k, x] of peers) {
    while (x.coming.length) take(k, x, 0);
    for (const id of x.owed.splice(0)) host.settle(id, x.lost.has(id) ? "lost" : "received");
  }
  for (const [k, x] of peers) for (const xs of [...(x.held ? [x.held] : []), ...x.way.splice(0).filter((y) => !x.held?.includes(y)).map((y) => [y])]) {
    if (redelivers(p.form) && noPlace(k)) continue;
    const y = xs[0], d = receive(k, x, xs);
    if (broken) return broken;
    if (d.outcome === "deferred") return `${y.m} of ${k || "cli"} is still deferred (${d.reason}) with nothing in flight`;
  }
  return null;
}

/** The defects this test once passed with, each a change of the runtime. */
/** (`open`: no walk shows the mutation now, and why. The written contracts are walked all the same: once one shows it, this test fails, and `open` goes) */
const MUTATIONS: { name: string; edits: Edit[]; tight?: 0 | 1 | 2; at?: number; open?: string }[] = [
  { name: "the side of a conversation that a timeout closed goes on (L0-F17)", edits: [{ from: "      inst.peer.delete(qk);\n      if (this", to: "      if (this" }], at: 12 },
  { name: "after a timeout the peer is at the start alone", edits: [{ from: "      inst.peer.delete(qk);\n      if (this", to: "      inst.peer.set(qk, { log: [], n: 0, cfg: [{ e: this.sem.ports[i].contract.initial, p: [], f: [], u: [] }], fol: [{ e: this.sem.ports[i].contract.initial, p: [], f: [], u: [] }] });\n      if (this" }], at: 1 },
  { name: "a timeout's handler has less room than a new conversation (rule 2)", edits: [{ from: "=== this.qkey(i, key) ? 0 : this.peerPassed(", to: "=== this.qkey(i, key) ? -(inst.inflight.get(this.qkey(i, key))?.length ?? 0) : this.peerPassed(" }], at: 13 },
  { name: "what a timeout discarded comes before the next message (L0-F17)", edits: [{ from: "add({ ...n, m: CLOSED, y: [], f: [], g: joined(y.reduce(more, g), f) });", to: "add({ ...n, m: CLOSED });" }], at: 13 },
  { name: "past the bound on a side, one state is kept", edits: [{ from: "cfg = cfg.map((c) => ({ ...c, p: [], f: joined(", to: "cfg = cfg.slice(0, 1).map((c) => ({ ...c, p: [], f: joined(" }], tight: 1 },
  { name: "a message dropped past PEER_KEEP is forgotten", edits: [{ from: ": free ? { ...c, f: this.peerMore(i)(c.f, x.m) } : c));", to: ": c));" }], tight: 0 },
  { name: "no date is outside its window", edits: [{ from: "|| x.type.k === \"date\" ||", to: "||" }], at: 0 },
  { name: "no contract timeout ends a conversation in the start", edits: [{ from: "if (ct.timeouts?.get(at)?.some((x) => x.dm[0] === S)) add(", to: "if (!at) add(" }], at: 1 },
  { name: "a redelivery without an id is another message", edits: [{ from: "mark.id === undefined || id === undefined ? mark.m === head.m : mark.id === id", to: "mark.id !== undefined && mark.id === id" }], at: 2 },
  { name: "a port the component requires starts from the initial state alone", edits: [{ from: "if (kind === \"plain\" || isRR(p)) return [{", to: "if (!p.provided || kind === \"plain\" || isRR(p)) return [{" }], at: 3 },
  { name: "a unit is refused whole for a message rejected in it (L0-F16)", edits: [{ file: "durable", from: "(!inp && last.outcome === \"discarded\");", to: "(!inp && last.outcome === \"discarded\") || (unit && !ds.every(takes));" }] },
  { name: "what follows a rejected message of a unit is not looked at", edits: [{ file: "durable", from: "if (refused(d)) break;", to: "if (!takes(d)) break;" }] },
  { name: "an opening refused past max moves the configurations before it, and keeps none", edits: [{ from: "cfg = [...was.cfg, ...moved];", to: "cfg = conv?.o === 0 && moved.length ? moved : [...was.cfg, ...moved];" }], at: 6 },
  { name: "a redelivery that a record answers moves nothing", edits: [{ from: "(copy && !this.redelivers(i))", to: "copy" }], at: 7 },
  { name: "the followed runs start again before they take the last message (W3)", edits: [{ from: "this.peerRestart(i, side, this.peerClosure(i, side.log, side.fol!, true), closed)", to: "this.peerClosure(i, side.log, this.peerRestart(i, side, side.fol!, closed), true)" }], at: 15 },
  { name: "a redelivery tells that the broker took what was sent before (L0-F10)", edits: [{ from: "else if (stays) to.push(c);", to: "else if (stays && (!was.rd || its.every((x) => x.n > was.rd!.n || hasPassed(c, x.n)))) to.push(c);" }], at: 16 },
];

const t0 = performance.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-honest-"));
let failures = 0;
const programs = new Map<number, { p: Program; gen: unknown } | null>();
/** the program of `seed` and its generated module; null when it has none */
async function programOf(seed: number): Promise<{ p: Program; gen: unknown } | null> {
  if (!programs.has(seed)) {
    const p = program(seed);
    if (p && ONLY) console.log(`${p.svc}\n${p.comp}\n`);
    let made: { p: Program; gen: unknown } | null = null;
    if (p) try { made = { p, gen: await loadGenerated(load(p.svc, p.comp), tmp, `honest-${seed}`) }; } catch (e) { if (ONLY) console.log((e as Error).message); }
    programs.set(seed, made);
  }
  return programs.get(seed)!;
}
/** Plays the walks of the seeds, from the written contract `at` first if given; `codes`: of every six walks, three
 *  with the first, and one with each other. Stops at the first failure if `first`, and gives it. */
async function play(codes: Code[], first: boolean, at = 0, written = false): Promise<string | null> {
  const seeds = ONLY ? [ONLY] : [...WRITTEN.map((_x, k) => SEEDS + 1 + (k + at) % WRITTEN.length), ...Array.from({ length: written ? 0 : SEEDS }, (_x, k) => k + 1)];
  for (const seed of seeds) {
    const made = await programOf(seed);
    if (!made) {
      // (of the seeds, some make no program: one asked for by its number was not walked, which is no pass)
      if (ONLY) { failures++; console.log(`  FAIL seed ${seed}: it makes no program that loads, so nothing was walked`); }
      continue;
    }
    const { p, gen } = made, name = `${p.form || "no fault"}, ${p.kind}`;
    stats.programs++;
    if (p.needs) stats.requires++;
    byForm[name] = (byForm[name] ?? 0) + 1;
    for (const how of ["memory", "durable"] as const) for (let w = 0; w < (seed > SEEDS && seed <= SEEDS + WRITTEN.length ? 2 : 1) * (how === "memory" ? WALKS : WALKS / 2); w++) {
      const trail: string[] = [];
      let wrong: string | null;
      stats.walks++;
      try { wrong = walk(codes[Math.max(0, (w % 6) - 2)] ?? codes[0], p, gen, seed * 1000 + w + (how === "durable" ? 500 : 0), how, w % WALKS ? STEPS : STEPS * LONG, w % 2 === 0, trail); } catch (e) { wrong = `threw ${(e as Error).stack}`; }
      if (!wrong) continue;
      if (first) return `seed ${seed}, ${name}, ${how}: ${wrong}`;
      failures++;
      if (failures <= 5 || ONLY) console.log(`  FAIL seed ${seed}, ${name}, ${how}, walk ${w}: ${wrong}\n       ${trail.join("; ")}`);
      break;
    }
  }
  return null;
}
try {
  if (MUTATE) for (const m of MUTATIONS) {
    const t1 = performance.now(), code = await codeOf(tmp, [...m.edits, ...(m.tight === undefined ? [] : TIGHT[m.tight])]);
    const why = await play([code], true, m.at, !!m.open);
    if (m.open) { if (why) failures++; console.log(`  ${why ? `FAIL mutation '${m.name}' is shown again, so it is no longer open: ${why.slice(0, 260)}` : `open mutation '${m.name}': ${m.open}`}`); continue; }
    if (!why) failures++;
    console.log(`  ${why ? "ok  " : "FAIL"} mutation '${m.name}': ${why?.slice(0, 260) ?? "every walk passes"} (~${Math.round((performance.now() - t1) / 1000)} s)`);
  } else await play([await codeOf(tmp, []), await codeOf(tmp, TIGHT[0]), await codeOf(tmp, TIGHT[2]), await codeOf(tmp, TIGHT[1])], false);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
if (MUTATE) { console.log(failures ? `\n${failures} FAILED` : `\nevery mutation fails a walk, but ${MUTATIONS.filter((m) => m.open).length} that are open`); process.exit(failures ? 1 : 0); }
if (!ONLY) {
  // (a generator that makes few of a kind checks little of it)
  for (const f of FORMS) for (const k of redelivers(f) ? ["keyed"] as const : f === "timeout" ? ["keyed", "instance"] as const : KINDS) {
    const name = `${f || "no fault"}, ${k}`;
    if ((byForm[name] ?? 0) < 5) { failures++; console.log(`  FAIL ${byForm[name] ?? 0} programs with ${name}, and at least 5 are asked for`); }
  }
  for (const [name, least] of [["rejected", 500], ["refused", 50], ["restarts", 200], ["points", 20_000], ["timeouts", 100], ["reopened", 50], ["units", 300], ["requires", 40], ["anew", 20], ["kept", 200], ["letters", 200], ["told", 50]] as const)
    if (stats[name] < least) { failures++; console.log(`  FAIL ${name}: ${stats[name]}, and at least ${least} are asked for`); }
  if (stats.settledBySend !== SETTLED_BY_SEND) { failures++; console.log(`  FAIL settledBySend: ${stats.settledBySend}, and ${SETTLED_BY_SEND} are recorded`); }
  // (a wait that is longer than it must be loses nothing and ends, so no walk fails for it: the count shows it)
  if (stats.deferred !== DEFERRED) { failures++; console.log(`  FAIL deferred: ${stats.deferred}, and ${DEFERRED} are recorded`); }
  if (stats.waits !== WAITS) { failures++; console.log(`  FAIL waits: ${stats.waits}, and ${WAITS} are recorded`); }
}
console.log(`${failures ? `\n${failures} FAILED` : "\nno honest peer lost a message or waits for ever"}: ${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(", ")} (~${Math.round((performance.now() - t0) / 1000)} s)`);
process.exit(failures ? 1 : 0);
