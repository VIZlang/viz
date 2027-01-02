// Request clauses, reads and senders in the runtime, in process (item 9, milestone M2; docs/design/item9-proof.md 3.8):
// the gates G9-3 (reads between and during steps), G9-4 (senders) and G9-8 (clients that leave their contract), check 8
// and its records, RR-H, and the refusals that stay until M3 is done; reads and senders in the durable runtime, by the store's log (3.10) (serveHttp's requests: frontend-http.ts). Each guard has a mutation that fails here. That the
// runtime's steps are those of `viz run` is the conformance suite's (examples/cart, cases/frontend-*), and that the
// module computes what the interpreter does is run-timed.ts --frontend's, whose comparison is tried here on changed modules.
//   npx tsx test/frontend-runtime.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generate } from "../src/check/oracle.js";
import type * as DurableT from "../src/runtime/durable/index.js";
import * as durable from "../src/runtime/durable/index.js";
import type * as HttpT from "../src/runtime/http-store.js";
import * as http from "../src/runtime/http-store.js";
import type * as RuntimeT from "../src/runtime/index.js";
import * as runtime from "../src/runtime/index.js";
import { FaultyStore } from "../src/runtime/store/faulty.js";
import { canonical } from "../src/runtime/store/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import { compare, domains, inProcess, load, loadGenerated, traces } from "../../../test/conformance/harness.js";
import { Beside } from "./differential/beside.js";
import { rng } from "./differential/generate-timed.js";
import { referenceTimed } from "./differential/regions.js";
import { newStore, onEngine } from "./engine-store.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-frontend-runtime-"));
type Rt = typeof RuntimeT;
type Value = RuntimeT.Value;
type Delivery = RuntimeT.Delivery;
const json = (x: unknown) => JSON.stringify(x);

// ---------------------------------------------------------------- programs

const DESK = `contract Desk {
  KEY
  message Ask(n: int[0..3])
  message Stop
  message Yes(n: int[0..3])
  message No
  message Late
  message Bye
  protocol { initial I  I ? Ask -> W  W ! Yes -> I  W ! No -> I  W ! Late -> I  I ? Stop -> S  S ! Bye -> E  S ! Late -> E }
  request Ask -> Yes, No within 10ms else Late
  request Stop -> Bye within 5ms else Late
  read Sum: int[0..9]
  read Near(n: int[0..3]): bool
}
contract Bank { message Put(n: int[0..3])  message Ok  queue 1  protocol { initial I  I ? Put -> W  W ! Ok -> I } }`;
const ROLES = "type Role = enum { A, B }";
const ALLOW = "allow { cli?Ask by A  cli?Stop by B  cli@Sum by A or B  cli@Near by B }";
const SERVICE = `${ROLES}\n${DESK.replace("KEY", "")}\nservice S { provides cli: Desk from Role  requires bank: Bank  external ok(n: int[0..3]): bool  ${ALLOW}  time { timer lag 0ms } }`;
// n = 0: refused at once; 1: answered at once; 2: answered by the bank, or by the timer; 3: as the external says
const COMP = `component C for S {
  var sum: int[0..9] = 0  var wait: bool = false  var busy: bool = false  timer T
  read Sum = sum
  read Near(n) = sum - n <= 1
  on cli?Ask(n) from who {
    if n == 0 or busy { send cli!No }
    else { if n == 2 { busy = true  wait = true  start T after 8ms  send bank!Put(n) }
    else { if n == 1 or ok(n) { sum = min(sum + n, 9)  send cli!Yes(n) } else { send cli!No } } }
  }
  on cli?Stop from who { send cli!Bye }
  on bank?Ok { busy = false  if wait { wait = false  cancel T  sum = min(sum + 2, 9)  send cli!Yes(2) } }
  on T { wait = false  send cli!Late }
}`;
const KEYED = `type Id = opaque\n${ROLES}\n${DESK.replace("KEY", "key id: Id")}\nservice K { provides cli: Desk from Role max 2  ${ALLOW}  time { timer lag 0ms } }`;
const KCOMP = `component C for K {
  var sum: int[0..9] = 0  var w: Id  timer T
  read Sum = sum
  read Near(n) = sum - n <= 1
  on cli[c]?Ask(n) from who { if n == 2 and w == none { w = c  start T after 8ms } else { sum = min(sum + n, 9)  send cli[c]!Yes(n) } }
  on cli[c]?Stop from who { send cli[c]!Bye }
  on T { if w != none { send cli[w]!Late  w = none } }
}`;
// the same with fresh keys, the component keeping the key of the last Stop; and an instance with one conversation
const FRESH = KEYED.replace("key id: Id", "key fresh id: Id");
const FCOMP = KCOMP.replace("var w: Id", "var w: Id  var last: Id").replace("on cli[c]?Stop from who {", "on cli[c]?Stop from who { last = c ");
const ONCE = FRESH.replace(" max 2", ""), ONCECOMP = `component C for K per id: Id {
  read Sum = 0
  read Near(n) = n == 0
  on cli?Ask(n) from who { send cli!Yes(n) }
  on cli?Stop from who { send cli!Bye }
}`;
// two ports with fresh keys; a conversation that goes on after a reply, with a timeline value in its opening; the
// same in a range of dates
const FTWO = `type Id = opaque
${["C", "D"].map((n) => `contract ${n} { key fresh k: Id  message Ask  message Yes  message Late  protocol { initial I  I ? Ask -> W  W ! Yes -> E  W ! Late -> E }  request Ask -> Yes within 5ms else Late }`).join("\n")}
service S { provides cli: C max 1  provides web: D max 1  time { timer lag 0ms } }`;
const FTWOCOMP = "component X for S { var was: Id  on cli[k]?Ask { was = k  send cli[k]!Yes }  on web[k]?Ask { was = k  send web[k]!Yes } }";
const FLINE = `type Id = opaque  type H = timeline back 2 max 1
contract C { key fresh k: Id  message Ask(h: H[0..1])  message More  message Yes  message Bye  message Late
  protocol { initial I  I ? Ask -> W  W ! Yes -> J  W ! Late -> J  J ? More -> V  V ! Bye -> E  V ! Late -> E }
  request Ask -> Yes within 5ms else Late  request More -> Bye within 5ms else Late }
service S { provides cli: C max 1  time { timer lag 0ms } }`;
const FLINECOMP = "component X for S { var was: Id  on cli[k]?Ask(h) { send cli[k]!Yes }  on cli[k]?More { was = k  send cli[k]!Bye } }";
const FDATES = `type Id = opaque  type Day = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00
contract C { key fresh k: Id  message Ask  message Yes  message Late  protocol { initial I  I ? Ask -> W  W ! Yes -> E  W ! Late -> E }  request Ask -> Yes within 1h else Late }
service S { provides cli: C max 1  time { timer lag 0ms } }`;
const FDATESCOMP = "component X for S { var was: Id  var d: Day  on cli[k]?Ask { was = k  d = now(Day)  send cli[k]!Yes } }";
// a range of two days; Slow is due within a day, Quick within an hour; the backend answers at any time
const DATED = `type Day = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00
contract Desk { message Slow(d: Day)  message Quick  message Done(d: Day)  message Ok  message Late  queue 1
  protocol { initial I  I ? Slow -> W  W ! Done -> I  W ! Late -> I  I ? Quick -> Q  Q ! Ok -> I  Q ! Late -> I }
  request Slow -> Done within 24h else Late  request Quick -> Ok within 1h else Late }
contract Tick { message Go  queue 1  protocol { initial I  I ? Go -> I } }
service D { provides cli: Desk  provides tick: Tick  time { timer lag 0ms } }`;
const DCOMP = "component C for D { var d: Day  on cli?Slow(x) { d = now(Day)  send cli!Done(x) }  on cli?Quick { send cli!Ok }  on tick?Go { d = now(Day) } }";
// the component is the client of a port with request clauses, or of one with reads (8.6, until M3)
const CLIENT = `contract Desk { message Go  message Ok  message Late  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Late -> I }  request Go -> Ok within 1ms else Late }
contract Cli { message Hi  protocol { initial I  I ? Hi -> I } }
service S { provides cli: Cli  requires desk: Desk  time { timer lag 0ms } }`;
const CLIENTCOMP = "component C for S { var b: bool = false  on cli?Hi { if not b { b = true  send desk!Go } }  on desk?Ok { b = false }  on desk?Late { b = false } }";
const READER = "contract Desk { message Go  protocol { initial I  I ? Go -> I }  read N: bool }\nservice S { requires desk: Desk }";
const READERCOMP = "component C for S { var b: bool = false }";
// one form each, for the adapters' refusals
const ONLY: [string, string, string][] = [
  ["a read", "contract C { message Go  protocol { initial I  I ? Go -> I }  read N: bool }\nservice S { provides cli: C }", "component X for S { read N = true  on cli?Go { } }"],
  ["a sender", `${ROLES}\ncontract C { message Go  protocol { initial I  I ? Go -> I } }\nservice S { provides cli: C from Role  allow { cli?Go by A } }`, "component X for S { on cli?Go { } }"],
  ["a request clause", CLIENT.replace("provides cli: Cli  requires desk", "provides desk"), "component C for S { on desk?Go { send desk!Ok } }"],
];

// reads and senders without request clauses, for the durable runtime: a step that asks the host, answers and sends on
const SHELF = [`${ROLES}
contract Shelf { message Put(n: int[0..3])  message Stop  message Ok  protocol { initial I  I ? Put -> W  I ? Stop -> W  W ! Ok -> I }  read Sum: int[0..9]  read Near(n: int[0..3]): bool }
contract Log { message Tell(n: int[0..3])  queue 4  protocol { initial I  I ? Tell -> I } }
service S { provides cli: Shelf from Role  requires log: Log  external ok(n: int[0..3]): bool  allow { cli?Put by A  cli?Stop by B  cli@Sum by A or B  cli@Near by B } }`,
`component C for S {
  var sum: int[0..9] = 0
  read Sum = sum
  read Near(n) = sum - n <= 1
  on cli?Put(n) from who { if ok(n) { sum = min(sum + n, 9) }  send cli!Ok  send log!Tell(n) }
  on cli?Stop from who { send cli!Ok }
}`] as const;
// a read that asks the host for the instance's key
const PERKEY = [`type K = opaque
contract C { key k: K  message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> I }  read Mine(x: K): bool }
service S { provides cli: C }`, "component X for S per q: K { read Mine(x) = x == q  on cli?Go { send cli!Ok } }"] as const;

// the desk with and without a key, senders and dates, for the table of what may come from outside
interface Variant { keyed: boolean; senders: boolean; dates: boolean }
const VARIANTS: Variant[] = [false, true].flatMap((keyed) => [false, true].flatMap((senders) => [false, true].map((dates) => ({ keyed, senders, dates }))));
const variant = ({ keyed, senders, dates }: Variant): [string, string] => {
  let s = keyed ? KEYED : SERVICE, c = keyed ? KCOMP : COMP;
  if (!senders) { s = s.replace(" from Role", "").replace(ALLOW, ""); c = c.replaceAll(" from who", ""); }
  if (dates) { s = `type Day = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00\n${s}`; c = c.replace("timer T", "var d: Day  timer T").replace(/(on cli\S*\?Ask\(n\)[^{]*\{)/, "$1 d = now(Day) "); }
  return [s, c];
};

// the shapes of a program that the desk does not have, one each
const RR = "protocol { initial I  I ? Ask -> W  W ! Yes -> I  W ! Late -> I }  request Ask -> Yes within 5ms else Late";
const ASKS = `contract C { message Ask  message Yes  message Late  ${RR} }`, GO = "contract G { message Go  protocol { initial I  I ? Go -> I } }", LAG = "time { timer lag 0ms }";
const SHAPES = {
  fields: [`contract C { message Ask  message Yes(a: int[0..3], b: int[0..3])  message Late  ${RR} }\nservice S { provides cli: C  ${LAG} }`, "component X for S { on cli?Ask { send cli!Yes(1, 2) } }"],
  // the second conversation's request answers the first's, and its own
  both: [`type K = opaque\ncontract C { key k: K  message Ask  message Yes(n: int[0..1])  message Late  ${RR} }\nservice S { provides cli: C max 3  ${LAG} }`,
    "component X for S { var w: K  on cli[c]?Ask { if w == none { w = c } else { send cli[w]!Yes(0)  w = none  send cli[c]!Yes(1) } } }"],
  ports: [`${ASKS.replace("message Yes", "message Yes(n: int[0..1])")}\n${GO}\nservice S { provides cli: C  provides web: C  provides go: G  ${LAG} }`,
    "component X for S { var w: bool = false  on cli?Ask { w = true }  on web?Ask { send web!Yes(1) }  on go?Go { if w { w = false  send cli!Yes(0) } } }"],
  line: [`type H = timeline back 2 max 1\ncontract C { message Ask(h: H[0..1])  message Yes  message Late  ${RR} }\nservice S { provides cli: C  ${LAG} }`, "component X for S { on cli?Ask(h) { send cli!Yes } }"],
  instant: [`contract C { message Ask(at: time[0ms..1ms])  message Yes  message Late  ${RR} }\nservice S { provides cli: C  ${LAG} }`, "component X for S { on cli?Ask(at) { send cli!Yes } }"],
  // the same, with a request that waits; and senders on a port without request clauses
  lineWaits: [`type H = timeline back 2 max 1\ncontract C { message Ask(h: H[0..1])  message Yes  message Late  ${RR} }\nservice S { provides cli: C  ${LAG} }`, "component X for S { on cli?Ask(h) { } }"],
  instantWaits: [`contract C { message Ask(at: time[0ms..1ms])  message Yes  message Late  ${RR} }\nservice S { provides cli: C  ${LAG} }`, "component X for S { on cli?Ask(at) { } }"],
  signed: [`${ROLES}\ncontract C { message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S { provides cli: C from Role  allow { cli?Go by A } }`, "component X for S { on cli?Go from who { send cli!Ok } }"],
  mine: ["type K = opaque\ncontract C { key k: K  message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> I }  read Mine(x: K): bool }\nservice S { provides cli: C }", "component X for S per q: K { read Mine(x) = x == q  on cli?Go { send cli!Ok } }"],
  waits: [`${ASKS}\n${GO}\nservice S { provides cli: C  provides go: G  ${LAG} }`, "component X for S { var w: bool = false  on cli?Ask { w = true }  on go?Go { if w { w = false  send cli!Yes } } }"],
  end: [`${ROLES}\ntype Day = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00\ncontract C { message Ask(n: int[0..1])  message Yes  message Late  ${RR} }\nservice S { provides cli: C from Role  allow { cli?Ask by A }  ${LAG} }`, "component X for S { var d: Day  on cli?Ask(n) { d = now(Day)  send cli!Yes } }"],
} satisfies Record<string, [string, string]>;

let made = 0;
const gen = (svc: string, comp: string) => loadGenerated(load(svc, comp), tmp, `m${++made}`);
const plain = await gen(SERVICE, COMP), keyed = await gen(KEYED, KCOMP), dated = await gen(DATED, DCOMP);
const freshTwo = await gen(FTWO, FTWOCOMP), freshLine = await gen(FLINE, FLINECOMP), freshDates = await gen(FDATES, FDATESCOMP);
const fresh = await gen(FRESH, FCOMP), once = await gen(ONCE, ONCECOMP);
const only = await Promise.all(ONLY.map(async ([what, s, c]) => [what, await gen(s, c)] as const));
const variants = await Promise.all(VARIANTS.map(async (v) => [v, await gen(...variant(v))] as const));
const openPlain = variants.find(([v]) => !v.keyed && !v.senders && !v.dates)![1], openKeyed = variants.find(([v]) => v.keyed && !v.senders && !v.dates)![1];
const shapes = Object.fromEntries(await Promise.all(Object.entries(SHAPES).map(async ([k, [s, c]]) => [k, await gen(s, c)] as const))) as Record<keyof typeof SHAPES, RuntimeT.Generated>;
const shelf = await gen(...SHELF), pureShelf = await gen(SHELF[0].replace("external ok", "external pure ok"), SHELF[1]), perKey = await gen(...PERKEY);
const asClient = await Promise.all([[CLIENT, CLIENTCOMP], [READER, READERCOMP]].map(([s, c]) => gen(s, c)));

interface Host { clock: number; ok: () => boolean; calls: string[]; breaches: string[]; ids: (string | null)[]; out: RuntimeT.Outbound[]; due: RuntimeT.Scheduled[]; hook?: (where: string) => void }
/** a runtime of `g` whose host callbacks are recorded, and may call back (`hook`) */
function hosted(R: Rt, g: RuntimeT.Generated, more: RuntimeT.RuntimeOptions = {}, clock = 0): { rt: RuntimeT.Runtime; h: Host } {
  const h: Host = { clock, ok: () => true, calls: [], breaches: [], ids: [], out: [], due: [] };
  const at = (what: string) => { h.calls.push(what); h.hook?.(what); };
  const rt = new R.Runtime(g, {
    clock: () => { at("clock"); return h.clock; }, externals: { ok: () => { at("external"); return h.ok(); } }, output: (o) => { h.out.push(o); at("output"); },
    schedule: (t) => { h.due.push(t); at("schedule"); }, unschedule: () => { at("unschedule"); }, onOccurrences: (_e, ids) => { h.ids.push(...ids); },
    onBreach: (_e, b) => { h.breaches.push(...b); at("onBreach"); }, onViolation: () => { at("onViolation"); }, ...more });
  return { rt, h };
}
const thrown = (f: () => unknown): { code?: string; name?: string; message: string; cause?: unknown; breach?: string[] } | null => { try { f(); return null; } catch (e) { return e as Error; } };
/** the ids seen on the ports with request clauses against the records: the obligation (a) of 3.8 */
function records(rt: RuntimeT.Runtime, e: string): string | null {
  const d = rt.exportInstance(e);
  if (!d) return null;
  const seen = rt.service.ports.flatMap((p, i) => (p.provided && p.contract.requests ? d.seen[i].map(([id]) => `${i}|${id}`) : [])).sort();
  const have = (d.rr?.x ?? []).map(([k]) => k).sort(), pend = (d.rr?.pend ?? []).map(([q, id]) => `${q.slice(0, q.indexOf("|"))}|${id}`).sort();
  const open = (d.rr?.x ?? []).filter(([, x]) => !x.reply && !x.ref).map(([k]) => k).sort();
  return json(seen) !== json(have) ? `ids seen ${json(seen)}, on record ${json(have)}` : json(pend) !== json(open) ? `pending ${json(pend)}, without an answer ${json(open)}` : null;
}
const A = { sender: "A" }, B = { sender: "B" };
class Fails extends Error {}
const must = (ok: boolean, what: string) => { if (!ok) throw new Fails(what); };

// ---------------------------------------------------------------- check 8 and the records

function exchange(R: Rt) {
  const { rt, h } = hosted(R, plain);
  const ask = (n: number, id: string, rtx = rt) => rtx.receive("e", "cli", "Ask", [n], { id, ...A });
  must(thrown(() => rt.receive("e", "cli", "Ask", [1], A)) instanceof R.BadMessage && !rt.exportInstance("e"), "a request without an id is taken");
  // answered in its step: the reply is given, and is in no queue and handed to no transport
  const d1 = ask(1, "r1");
  must(d1.outcome === "received" && json(d1.reply?.fields) === '{"n":1}' && d1.reply?.message === "Yes" && d1.replies?.length === 1 && d1.replies[0].request === "r1", `an answered request gives ${json(d1)}`);
  must(!d1.sent.length && !h.out.length && !rt.snapshot("e").in_flight.cli.length, "a reply is sent as a message");
  // one that waits: pending, whatever the retries, and nothing runs or is read for them
  const d2 = ask(2, "r2");
  must(d2.outcome === "received" && !d2.reply && !d2.replies && d2.sent.length === 1 && h.out.length === 1, `a request that waits gives ${json(d2)}`);
  h.calls.length = 0;
  let was = json(rt.exportInstance("e"));
  h.clock = 5;
  must(ask(2, "r2").outcome === "pending" && json(ask(1, "r1").reply) === json(d1.reply) && ask(1, "r1").outcome === "replayed", "a retry is not answered from its record");
  must(json(rt.exportInstance("e")) === was && !h.calls.length, `a retry changes the instance, or calls the host (${h.calls.join()})`);
  // the timer's step answers it
  h.clock = 8;
  const t = h.due.find((x) => "timer" in x) as { generation: number };
  const f = rt.fire("e", "T", t.generation);
  must(f.replies?.length === 1 && f.replies[0].request === "r2" && f.replies[0].reply.message === "Late" && !f.reply, `a timer's reply gives ${json(f)}`);
  must(json(ask(2, "r2").reply) === json(f.replies![0].reply), "the retry of a request a timer answered gets another reply");
  must(ask(2, "r3").reply?.message === "No", "a request after a late one is not answered");
  const back = rt.receive("e", "bank", "Ok", [], { id: "b1" });
  must(back.outcome === "received" && !back.replies, "a backend's late answer gives a reply");
  // a backend's answer that brings the reply
  ask(2, "r4");
  const b2 = rt.receive("e", "bank", "Ok", [], { id: "b2" });
  must(b2.replies?.length === 1 && b2.replies[0].request === "r4" && json(ask(2, "r4").reply) === json(b2.replies[0].reply), "a reply a backend's answer brings is not on record");
  // a step that does not commit leaves no record; one that throws after it does
  h.ok = () => { throw new Error("adapter"); };
  must(thrown(() => ask(3, "r5"))?.message === "adapter" && records(rt, "e") === null, "a step that throws leaves a record");
  h.ok = () => true;
  must(ask(3, "r5").outcome === "received", "the retry of a step that threw is taken for a copy");
  h.hook = (w) => { if (w === "schedule") throw new Error("host"); };
  must(thrown(() => ask(2, "r6"))?.message === "host", "the host's error is lost");
  h.hook = undefined;
  must(ask(2, "r6").outcome === "pending", "a step that threw after its commit is not on record");
  rt.receive("e", "bank", "Ok", [], { id: "b3" });
  // no count drops a record while its id is seen; a restored instance has them
  for (let i = 0; i < 100; i++) ask(1, `m${i}`);
  must(ask(1, "r1").outcome === "replayed" && json(ask(1, "r1").reply) === json(d1.reply), "the record of an old request is gone while its id is seen");
  const other = hosted(R, plain, {}, 8);
  other.rt.importInstance("e", rt.exportInstance("e"));
  must(json(ask(1, "r1", other.rt).reply) === json(d1.reply) && json(ask(2, "r2", other.rt).reply) === json(f.replies![0].reply), "a restored instance has lost its records");
  must(records(rt, "e") === null, records(rt, "e") ?? "");
  // with retention, a record leaves with its id, and a pending one stays
  const { rt: r3 } = hosted(R, plain, { retention: { ids: 3, records: 1 } });
  ask(2, "p", r3);
  for (let i = 0; i < 9; i++) must(thrown(() => r3.receive("e", "cli", "Ask", [1], { id: `q${i}`, ...A })) === null && records(r3, "e") === null, `with retention: ${records(r3, "e")}`);
  must(r3.exportInstance("e")!.rr!.x.length <= 4 && ask(2, "p", r3).outcome === "pending", "with retention, the records grow, or a pending request is dropped");
  must(json(r3.receive("e", "bank", "Ok", [], { id: "b" }).replies?.map((x) => x.request)) === '["p"]', "with retention, a pending request loses its reply");
  // ... also when its conversation's last message is another one, and requests of other conversations fill the count
  const { rt: r4, h: h4 } = hosted(R, keyed, { retention: { ids: 3, records: 1 } });
  const at4 = (key: string, n: number, id: string) => r4.receive("e", "cli", "Ask", [n], { id, key, ...A });
  at4("#a", 2, "p");
  must(at4("#a", 1, "p2").reason === "protocol", "a second request is taken while one waits");
  for (let i = 0; i < 9; i++) must(at4("#b", 1, `q${i}`).outcome === "received" && records(r4, "e") === null, `with retention, keyed: ${records(r4, "e")}`);
  must(at4("#a", 2, "p").outcome === "pending" && r4.exportInstance("e")!.rr!.x.length <= 4, "with retention, a pending request's record is dropped");
  h4.clock = 8;
  must(r4.fire("e", "T", 1).replies?.[0].request === "p", "with retention, a pending request loses its reply to requests of other conversations");
  // each conversation has its own request pending, and its reply
  const { rt: k, h: kh } = hosted(R, keyed);
  const on = (key: string, n: number, id: string) => k.receive("e", "cli", "Ask", [n], { id, key, ...A });
  on("#a", 2, "a1");
  must(on("#b", 1, "b1").reply?.message === "Yes" && on("#a", 2, "a1").outcome === "pending", "a reply on one conversation answers another's request");
  kh.clock = 8;
  const kf = k.fire("e", "T", 1);
  must(kf.replies?.length === 1 && kf.replies[0].key === "#a" && kf.replies[0].request === "a1", `the reply of a conversation gives ${json(kf.replies)}`);
  must(k.receive("e", "cli", "Stop", [], { id: "a2", key: "#a", ...B }).reply?.message === "Bye", "a second request of a conversation is not answered");
  // a key used again after its conversation closed: another request, and its own reply (OI-17: no breach)
  must(on("#a", 3, "a3").reply?.fields.n === 3 && on("#a", 2, "a1").reply?.message === "Late" && !kh.breaches.length, "a key used again gets another conversation's reply");
  // refused by max: on record too
  on("#c", 1, "c1"); on("#d", 1, "d1");
  const full = on("#x", 1, "x1");
  must(["refused", "deferred"].includes(full.outcome), `an opening beyond max gives ${full.outcome}`);
  if (full.outcome === "refused") must(on("#x", 1, "x1").replayed === true, "a request refused by max is not on record");
  must(records(k, "e") === null, records(k, "e") ?? "");
}

// ---------------------------------------------------------------- G9-8: clients that leave their contract

function deviations(R: Rt) {
  const { rt, h } = hosted(R, plain);
  let live = rt;
  const send = (msg: string, values: unknown[], id: string, sender: string) => live.receive("e", "cli", msg, values, { id, sender });
  const same = (f: () => Delivery): Delivery => { const x = json({ ...live.exportInstance("e"), rr: 0 }); const d = f(); must(json({ ...live.exportInstance("e"), rr: 0 }) === x, "a request answered from its record changes the instance"); return d; };
  send("Ask", [2], "r1", "A");
  // a request in the pending state: refused by the protocol, reported once whatever the retries and the restarts
  const before = rt.exportInstance("e");
  const p = send("Ask", [1], "r2", "A");
  must(p.outcome === "rejected" && p.reason === "protocol" && p.state === "W" && !p.replayed && p.breach?.length === 1 && p.breach[0].startsWith("client_deviation: "), `a request in a pending state gives ${json(p)}`);
  must(h.ids[0] === `A6|${json(["cli", null, "r2", "protocol"])}` && !live.absorbed(before, h.ids[0]!) && live.absorbed(live.exportInstance("e"), h.ids[0]!), `its occurrence is ${h.ids[0]}, or is not absorbed by its record`);
  must(live.snapshot("e").protocol.cli === "W" && same(() => send("Ask", [2], "r1", "A")).outcome === "pending", "a refused request moves the conversation");
  const again = same(() => send("Ask", [1], "r2", "A"));
  must(again.outcome === "rejected" && again.reason === "protocol" && again.state === "W" && again.replayed === true && !again.breach, `the retry of a refused request gives ${json(again)}`);
  // the refusal is kept once the state would take it
  live.receive("e", "bank", "Ok", [], { id: "b1" });
  must(same(() => send("Ask", [1], "r2", "A")).outcome === "rejected", "the retry of a refused request is run once the conversation moved");
  // an id used again: another content, another sender, on a request answered, refused or pending
  for (const [msg, values, id, sender] of [["Ask", [1], "r1", "A"], ["Stop", [], "r1", "B"], ["Ask", [3], "r2", "A"]] as [string, unknown[], string, string][]) {
    const d = same(() => send(msg, values, id, sender));
    must(d.outcome === "rejected" && d.code === "runtime.id_reuse" && !d.reply && !d.replayed, `an id used again gives ${json(d)}`);
  }
  must(h.breaches.length === 3, `an id reused is reported ${h.breaches.length - 1} times for two ids`);
  must(h.ids[1] === `A6|${json(["cli", null, "r1", "id_reuse"])}` && live.absorbed(live.exportInstance("e"), h.ids[1]!) && !live.absorbed(before, h.ids[1]!), `the occurrence of a reused id is ${h.ids[1]}, or is not absorbed by its record`);
  const next = hosted(R, plain, { onBreach: (_e, b) => { h.breaches.push(...b); } });
  next.rt.importInstance("e", rt.exportInstance("e"));
  live = next.rt;
  must(send("Ask", [1], "r1", "A").code === "runtime.id_reuse" && send("Ask", [1], "r2", "A").replayed === true && h.breaches.length === 3, "a deviation is reported again after a restart");
  must(send("Ask", [2], "r1", "A").reply?.message === "Yes", "the right retry of a reused id does not get its reply");
  // the client's state is the component's after a refusal (RR-R): its next request is taken
  must(send("Ask", [1], "r9", "A").reply?.message === "Yes", "no request is taken after a refusal");
  // a content that is not the same text is the same request when its values are (-0 is 0)
  send("Ask", [0], "z", "A");
  must(send("Ask", [-0], "z", "A").outcome === "replayed", "a retry with -0 for 0 is taken for another request");
  // the same sender type does not make two senders one: a role that may send both
  const { rt: k, h: kh } = hosted(R, keyed);
  k.receive("e", "cli", "Ask", [1], { id: "a", key: "#a", ...A });
  must(k.receive("e", "cli", "Ask", [1], { id: "a", key: "#b", ...A }).code === "runtime.id_reuse" && k.exportInstance("e")!.state.cv![0].length === 1, "an id used again in another conversation gets a reply, or opens it");
  must(json(kh.ids) === json([`A6|${json(["cli", "#a", "a", "id_reuse"])}`]), `its occurrence is ${json(kh.ids)}`);
}
/** a sender allowed as another one was: the content is the same but for the sender */
async function twoSenders(R: Rt) {
  const { rt, h } = hosted(R, both);
  const ask = (sender: string) => rt.receive("e", "cli", "Ask", [1], { id: "r", sender });
  must(ask("A").outcome === "received" && ask("A").outcome === "replayed", "a request is not taken");
  const d = ask("B");
  must(d.code === "runtime.id_reuse" && !d.reply && h.breaches.length === 1, `a retry by another sender gives ${json(d)}`);
}
const both = await gen(SERVICE.replace("cli?Ask by A", "cli?Ask by any"), COMP);

/** RR-K: under 'key fresh' an opening with a used key is refused while the key is remembered */
function freshKeys(R: Rt) {
  const { rt, h } = hosted(R, fresh);
  let live = rt;
  const at = (key: string, msg: string, n: number[], id: string, sender = msg === "Stop" ? "B" : "A") => live.receive("e", "cli", msg, n, { id, key, sender });
  const same = (f: () => Delivery): Delivery => { const x = json({ ...live.exportInstance("e"), rr: 0, seen: 0 }); const d = f(); must(json({ ...live.exportInstance("e"), rr: 0, seen: 0 }) === x, "an opening with a used key changes the instance"); return d; };
  const reused = (d: Delivery) => d.outcome === "rejected" && d.code === "runtime.key_reuse" && !d.reason && !d.reply && !d.events.length && !d.sent.length;
  // an open conversation takes its requests; its key is used once it closed
  must(at("#a", "Ask", [1], "a1").outcome === "received" && at("#a", "Ask", [1], "a2").outcome === "received", "a second request of an open conversation is refused");
  must(at("#a", "Stop", [], "a3").reply?.message === "Bye" && live.exportInstance("e")!.state.cv![0].length === 0, "the conversation does not close");
  const before = live.exportInstance("e"), d = same(() => at("#a", "Ask", [1], "a4"));
  must(reused(d) && !d.replayed && d.breach?.length === 1 && d.breach[0].startsWith("client_deviation: a request opens a conversation with a key whose conversation closed"), `an opening with a used key gives ${json(d)}`);
  must(h.ids.length === 1 && h.ids[0] === `A6|${json(["cli", "#a", "a4", "key_reuse"])}` && !live.absorbed(before, h.ids[0]!) && live.absorbed(live.exportInstance("e"), h.ids[0]!), `its occurrence is ${h.ids[0]}, or is not absorbed by its record`);
  must(records(live, "e") === null, records(live, "e") ?? "");
  // its retry is answered from the record; the closed conversation's requests keep their replies
  const again = same(() => at("#a", "Ask", [1], "a4"));
  must(reused(again) && again.replayed === true && !again.breach && h.breaches.length === 1, `the retry of a refused opening gives ${json(again)}`);
  must(at("#a", "Ask", [1], "a1").reply?.message === "Yes" && at("#a", "Stop", [], "a3").reply?.message === "Bye", "a retry of a closed conversation's request is refused");
  // another opening, by another message, is reported by its own id; another key opens
  must(reused(at("#a", "Stop", [], "a5")) && h.breaches.length === 2, "an opening by another message is taken");
  must(at("#b", "Ask", [1], "b1").outcome === "received", "a new key is refused");
  // a message that opens nothing is the protocol's; a refused opening does not use its key
  must(at("#b", "Ask", [2], "b2").outcome === "received" && at("#c", "Ask", [2], "c1").reply?.message === "Yes", "two conversations are not taken");
  must(at("#b", "Ask", [1], "b3").reason === "protocol", "a request in a pending state of an open conversation is taken for a key used again");
  const full = at("#d", "Ask", [1], "d1");
  must(full.outcome === "refused", `an opening beyond max gives ${full.outcome}`);
  must(at("#c", "Stop", [], "c2").outcome === "received" && at("#d", "Ask", [1], "d2").outcome === "received", "an opening refused by max uses its key");
  // refused for its key even when there is no room
  must(reused(at("#a", "Ask", [1], "a6")), "beyond max, an opening with a used key is not refused for its key");
  // a restart keeps what is remembered
  const n = h.breaches.length, next = hosted(R, fresh, { onBreach: (_e, b) => { h.breaches.push(...b); } });
  next.rt.importInstance("e", JSON.parse(json(rt.exportInstance("e"))) as never);
  live = next.rt;
  must(at("#a", "Ask", [1], "a4").replayed === true && h.breaches.length === n && reused(at("#a", "Ask", [1], "a7")) && h.breaches.length === n + 1, "a restart forgets the used keys, or reports one again");
  // a key that the state holds no more, its record of answers having left, is known by the records of its requests
  const { rt: long } = hosted(R, fresh);
  live = long;
  at("#a", "Stop", [], "s1"); at("#b", "Ask", [1], "b"); at("#c", "Stop", [], "s2"); at("#d", "Stop", [], "s3");
  for (let i = 0; i < 80; i++) at("#b", "Ask", [1], `b${i}`);
  must(json(long.exportInstance("e")!.state.uk) === '[["#d"]]', `the state holds ${json(long.exportInstance("e")!.state.uk)}`);
  for (const key of ["#a", "#c"]) must(reused(at(key, "Ask", [1], `${key}2`)), `the used key ${key}, on record, opens`);
  // ... also when the id of the one record left came again as another request
  const { rt: one, h: oh } = hosted(R, fresh, { retention: { ids: 5, records: 1 } });
  live = one;
  at("#a", "Stop", [], "o1");
  must(at("#a", "Ask", [1], "o1").code === "runtime.id_reuse", "an id used again is taken");
  at("#b", "Stop", [], "o2"); at("#c", "Stop", [], "o3");
  must(!json(one.exportInstance("e")!.state.uk).includes("#a"), `the state holds ${json(one.exportInstance("e")!.state.uk)}`);
  must(reused(at("#a", "Ask", [1], "o4")) && oh.breaches.length === 2, "a used key whose one record had its id used again opens");
  // without 'fresh' the key opens again
  const any = hosted(R, keyed);
  any.rt.receive("e", "cli", "Stop", [], { id: "1", key: "#a", ...B });
  must(any.rt.receive("e", "cli", "Ask", [1], { id: "2", key: "#a", ...A }).outcome === "received" && !any.h.breaches.length, "a key used again is refused without 'fresh'");
  // with retention the key is remembered while a request of it is on record, or while the state holds it
  const { rt: r, h: rh } = hosted(R, fresh, { retention: { ids: 3, records: 1 } });
  live = r;
  const fill = (tag: string) => { for (let i = 0; i < 6; i++) must(at(`#${tag}`, "Ask", [1], `${tag}${i}`).outcome === "received", "a request is refused"); };
  at("#a", "Stop", [], "s1");
  must(reused(at("#a", "Ask", [1], "a1")) && rh.breaches.length === 1, "a used key on record opens");
  fill("x");
  must(!r.exportInstance("e")!.rr!.x.some(([, x]) => x.k === "#a") && json(r.exportInstance("e")!.state.uk) === '[["#a"]]', `the state holds ${json(r.exportInstance("e")!.state.uk)}`);
  must(reused(at("#a", "Ask", [1], "a2")) && rh.breaches.length === 2, "a used key that the state holds opens once its records are gone");
  // ... and once neither does, it is any key: taken, with nothing said
  at("#x", "Stop", [], "s2");
  fill("y");
  must(json(r.exportInstance("e")!.state.uk) === '[["#x"]]', `the state holds ${json(r.exportInstance("e")!.state.uk)}`);
  must(at("#a", "Ask", [1], "a3").outcome === "received" && rh.breaches.length === 2 && records(r, "e") === null, "a key that is remembered no more is refused, or reported");
  // a 'per' component's instance has one conversation; its key is the state's own, so no retention forgets it
  for (const more of [{}, { retention: { ids: 1, records: 1 } }]) {
    const o = hosted(R, once, more), to = (msg: string, n: number[], id: string) => o.rt.receive("e", "cli", msg, n, { id, sender: msg === "Stop" ? "B" : "A" });
    must(to("Ask", [1], "1").outcome === "received" && to("Stop", [], "2").reply?.message === "Bye", "an instance takes no conversation");
    for (let i = 3; i < 7; i++) must(reused(to("Ask", [1], String(i))) && o.h.breaches.length === i - 2, `an instance whose conversation closed takes another${json(more)}`);
    must(json(o.h.ids[0]) === json(`A6|${json(["cli", null, "3", "key_reuse"])}`) && records(o.rt, "e") === null, `its occurrence is ${o.h.ids[0]}`);
    const other = hosted(R, once, more);
    other.rt.importInstance("e", JSON.parse(json(o.rt.exportInstance("e"))) as never);
    must(reused(other.rt.receive("e", "cli", "Ask", [1], { id: "9", ...A })), "a restarted instance takes another conversation");
  }
}

/** RR-K, its place among the checks: rows 7, 8, 9, 11 and 13 of the table of 3.8, by port, and how many refusals are kept */
function freshPlaces(R: Rt) {
  const reused = (d: Delivery) => d.outcome === "rejected" && d.code === "runtime.key_reuse";
  // by port: a key used on one opens on the other, whether the state or a record says that it was used
  const { rt: two, h: th } = hosted(R, freshTwo), on = (port: string, key: string, id: string) => two.receive("e", port, "Ask", [], { id, key });
  must(on("cli", "#a", "1").reply?.message === "Yes" && on("web", "#a", "2").reply?.message === "Yes" && reused(on("web", "#a", "3")) && reused(on("cli", "#a", "4")), "a key used on one port is used on the other, or is not on its own");
  must(on("cli", "#b", "5").reply?.message === "Yes" && on("web", "#b", "6").reply?.message === "Yes" && th.breaches.length === 2, "a second key used on one port is used on the other");
  // after the protocol's initial state only: a request that opens nothing is the protocol's; a used key comes before a window
  const { rt: l, h: lh } = hosted(R, freshLine, { counters: { H: () => 5 }, retention: { ids: 3, records: 1 } });
  const at = (msg: string, v: number[], id: string) => l.receive("e", "cli", msg, v, { id, key: "#a" });
  must(at("Ask", [5], "1").reply?.message === "Yes" && at("More", [], "2").reply?.message === "Bye", "a conversation of two requests is not taken");
  const none = at("More", [], "3");
  must(none.outcome === "rejected" && none.reason === "protocol" && !none.code && lh.ids.at(-1) === `A6|${json(["cli", "#a", "3", "protocol"])}`, `a request that opens nothing, with a used key, gives ${json(none)}`);
  // its record absorbs its own occurrence, and not one of a key used again
  const now = l.exportInstance("e"), occ = (kind: string) => `A6|${json(["cli", "#a", "3", kind])}`;
  must(l.absorbed(now, occ("protocol")) && !l.absorbed(now, occ("key_reuse")), "a request refused for the protocol absorbs a report of a used key");
  const wide = at("Ask", [500], "4");
  must(reused(wide) && !wide.reason && lh.breaches.length === 2, `a used key with a timeline value outside its window gives ${json(wide)}`);
  for (let i = 0; i < 20; i++) must(reused(at("Ask", [5], `x${i}`)), "a used key opens");
  const kept = l.exportInstance("e")!;
  must(kept.seen[0].length === 3 && kept.rr!.x.length === 3 && records(l, "e") === null, `with 3 ids to keep, ${kept.seen[0].length} ids and ${kept.rr!.x.length} records are kept`);
  // a retry of a taken request, past the retention, is a new request: refused for its key, and it runs nothing
  const v = json(kept.state.v), late = at("Ask", [5], "1");
  must(reused(late) && !late.replayed && json(l.exportInstance("e")!.state.v) === v, `a retry past the retention gives ${json(late)}`);
  // what a refused opening observes of the counters stays (row 9): a move back past the budget is reported
  let H = 10;
  const { rt: b, h: bh } = hosted(R, freshLine, { counters: { H: () => H } }), to = (msg: string, v: number[], id: string) => b.receive("e", "cli", msg, v, { id, key: "#a" });
  must(to("Ask", [10], "1").reply?.message === "Yes" && to("More", [], "2").reply?.message === "Bye" && !bh.breaches.length, "a conversation of two requests is not taken");
  H = 1;
  must(reused(to("Ask", [1], "3")) && bh.breaches.length === 2 && bh.ids.some((x) => String(x).startsWith("A2|")) && b.exportInstance("e")!.state.tl!.h[0] === -9, `a used key sent when the counter moved back by 9 gives ${json(bh.breaches)}`);
  // the range of dates and RR-H come before, and leave no record
  const end = Date.parse("2026-01-03T00:00Z"), HOUR = 3_600_000, { rt: d, h } = hosted(R, freshDates, {}, end - 5 * HOUR);
  const ask = (id: string) => d.receive("e", "cli", "Ask", [], { id, key: "#a" });
  must(ask("1").reply?.message === "Yes" && reused(ask("2")) && h.breaches.length === 1, "a used key opens, in the range of dates");
  for (const [clock, what] of [[end - HOUR, "due past the range"], [end, "after the range"]] as const) {
    h.clock = clock;
    const x = ask("3");
    must(x.outcome === "violation" && x.violation?.kind === "outside_date_range" && d.exportInstance("e")!.rr!.x.length === 2 && records(d, "e") === null, `a used key ${what} gives ${json(x)}`);
  }
  // a refused opening observes the clock too: one inside the range ends the stretch of those outside it
  const outside = () => h.breaches.filter((x) => x.startsWith("outside_date_range")).length, had = outside();
  h.clock = end - 5 * HOUR;
  must(reused(ask("4")) && outside() === had, "a used key opens, back in the range of dates");
  h.clock = end;
  must(ask("5").outcome === "violation" && outside() === had + 1, `after a used key inside the range, one outside it is reported ${outside() - had} times`);
}

// ---------------------------------------------------------------- replies, refusals before the step, two ports

function edges(R: Rt) {
  const ask = (rt: RuntimeT.Runtime, id: string, values: unknown[] = [], port = "cli", more: object = {}) => rt.receive("e", port, "Ask", values, { id, ...more });
  // each field of a reply has its own value, and the host's copy of a reply is not the record
  const f = hosted(R, shapes.fields).rt, first = ask(f, "r");
  must(json(first.reply?.fields) === '{"a":1,"b":2}', `a reply of two fields gives ${json(first.reply)}`);
  for (const d of [first, ask(f, "r")]) { d.reply!.fields.a = 3; if (d.replies) d.replies[0].reply.fields.b = 3; }
  must(json(ask(f, "r").reply?.fields) === '{"a":1,"b":2}', "a host that changes the reply it got changes the record");
  // a step that answers two conversations
  const b = hosted(R, shapes.both).rt;
  ask(b, "a", [], "cli", { key: "#a" });
  const two = ask(b, "b", [], "cli", { key: "#b" });
  must(two.reply?.fields.n === 1 && json(two.replies?.map((x) => [x.request, x.key, x.reply.fields.n])) === '[["a","#a",0],["b","#b",1]]', `a step that answers two conversations gives ${json([two.reply, two.replies])}`);
  must(ask(b, "a", [], "cli", { key: "#a" }).reply?.fields.n === 0, "the reply to the other conversation is not on its record");
  // the ids of two ports are apart, also while one waits
  const { rt: p, h: ph } = hosted(R, shapes.ports);
  must(ask(p, "r").outcome === "received" && ask(p, "r", [], "web").reply?.fields.n === 1 && ask(p, "r").outcome === "pending", "the same id on two ports is taken for one request");
  must(p.receive("e", "go", "Go", [], { id: "g" }).replies?.[0].request === "r" && ask(p, "r").reply?.fields.n === 0 && ask(p, "r", [], "web").reply?.fields.n === 1 && !ph.breaches.length && records(p, "e") === null, "a request of one port has the other's reply");
  // refused for its window, of a timeline before the step or of an instant in it: on record, and no breach of the client
  let at = 0;
  const line = hosted(R, shapes.line, { counters: { H: () => at } }), late = hosted(R, shapes.instant);
  for (const [what, { rt, h }, value, later, reason] of [["a timeline", line, 5, () => { at = 5; }, "window"], ["an instant", late, 9, () => { late.h.clock = 9; }, "late"]] as const) {
    const d = ask(rt, "r", [value]);
    must(d.outcome === "rejected" && d.reason === reason && !d.replayed && !d.breach && !h.breaches.length, `a request outside its window of ${what} gives ${json(d)}`);
    later();
    const again = ask(rt, "r", [value]);
    must(again.outcome === "rejected" && again.reason === reason && again.replayed === true && !h.breaches.length && records(rt, "e") === null, `its retry, inside the window, gives ${json(again)}`);
    must(ask(rt, "s", [value]).outcome === "received", `another request with ${what} in its window is refused`);
  }
  // the instants and the timelines are asked before the state is: a request that another waits before is refused for them
  for (const [what, g, value, reason] of [["a timeline", shapes.lineWaits, 5, "window"], ["an instant", shapes.instantWaits, 9, "late"]] as const) {
    const { rt, h } = hosted(R, g, { counters: { H: () => 0 } });
    must(ask(rt, "r", [0]).outcome === "received", `a request with ${what} in its window is refused`);
    const d = ask(rt, "s", [value]);
    must(d.outcome === "rejected" && d.reason === reason && !h.breaches.length && records(rt, "e") === null, `while another waits, a request outside its window of ${what} gives ${json(d)}`);
    must(ask(rt, "t", [0]).reason === "protocol" && h.breaches.length === 1, `while another waits, a request with ${what} in its window is not out of the protocol`);
  }
  // while an entry of the instance is going on: the name, the values and 'allow' are asked before it, the sender's form and the
  // id after it, and nothing is reported; on a port without senders, one that is given is the first thing refused
  for (const [senders, g] of [[true, plain], [false, openPlain]] as const) {
    const { rt, h } = hosted(R, g), got: string[] = [], by = (s: unknown) => (s === undefined ? {} : { sender: s as Value });
    const tried: [string, unknown, unknown, unknown, string][] = senders
      ? [["?Ask", [1], "A", "y", "reentrant_delivery"], ["?Ask", [1], "A", undefined, "reentrant_delivery"], ["?Ask", [1], "Z", "y", "reentrant_delivery"], ["?Ask", [1], undefined, "y", "reentrant_delivery"], ["?Ask", [1], "B", "y", "sender_refused"], ["?Yes", [1], "A", "y", "sender_refused"], ["?Ask", [9], "B", "y", "malformed"],
        ["@Near", [1], "B", undefined, "reentrant_delivery"], ["@Near", [1], "Z", undefined, "reentrant_delivery"], ["@Near", [1], "A", undefined, "sender_refused"], ["@Near", [9], "A", undefined, "malformed"]]
      : [["?Ask", [1], undefined, "y", "reentrant_delivery"], ["?Ask", [9], undefined, "y", "reentrant_delivery"], ["?Ask", [1], "A", "y", "malformed"], ["@Near", [1], undefined, undefined, "reentrant_delivery"], ["@Near", [9], undefined, undefined, "malformed"], ["@Near", [1], "A", undefined, "malformed"]];
    h.hook = (w) => {
      if (w !== "external") return;
      for (const [ev, values, s, id] of tried) {
        const x = thrown(() => (ev[0] === "?" ? rt.receive("e", "cli", ev.slice(1), values as unknown[], { ...(id === undefined ? {} : { id: id as string }), ...by(s) }) : rt.read("e", "cli", ev.slice(1), values as unknown[], by(s))));
        got.push(x instanceof R.BadMessage ? "malformed" : (x?.code ?? x?.message ?? "taken").replace("runtime.", ""));
      }
    };
    must(rt.receive("e", "cli", "Ask", [3], { id: "x", ...by(senders ? "A" : undefined) }).reply?.message === "Yes", "a request that others are made during is not answered");
    must(json(got) === json(tried.map((x) => x[4])) && !h.breaches.length && records(rt, "e") === null && rt.exportInstance("e")!.rr!.x.length === 1, `during a step, ${json(tried.map((x) => x.slice(0, 4)))} give ${json(got)}, and ${h.breaches.length} reports`);
  }
  // a name that 'allow' does not list, on a port without request clauses too
  for (const s of [A, B]) {
    const { rt, h } = hosted(R, shapes.signed);
    must(thrown(() => rt.receive("e", "cli", "Ok", [], s))?.code === "runtime.sender_refused" && !rt.exportInstance("e") && !h.breaches.length, `on a port without request clauses, the name of a reply from ${s.sender} is not refused for its sender`);
  }
  // the instance's key in a read
  const m = hosted(R, shapes.mine).rt;
  must(m.read("a", "cli", "Mine", ["#a"]) === true && m.read("a", "cli", "Mine", ["#b"]) === false, "a read does not have the instance's key");
  // ... which is the host's, also for an entity that has received nothing
  const own = hosted(R, shapes.mine, { instanceKey: (e) => `#${e.slice(6)}` }).rt;
  must(own.read("order-17", "cli", "Mine", ["#17"]) === true && own.read("order-17", "cli", "Mine", ["#order-17"]) === false && !own.exportInstance("order-17"), "a read of an entity with no state does not have the host's key");
  // an id is any text: with '|', and retention that takes it from the record's name
  const w = hosted(R, shapes.waits, { retention: { ids: 3, records: 1 } }).rt;
  ask(w, "a|b");
  must(ask(w, "a|b").outcome === "pending" && records(w, "e") === null && w.receive("e", "go", "Go", [], { id: "g" }).replies?.[0].request === "a|b", "an id with '|' loses its record");
  // a request refused at the end of the dates has its sender in the event, as every event of its port
  const end = hosted(R, shapes.end, {}, Date.parse("2026-01-03T00:00Z") - 1).rt, x = ask(end, "r", [1], "cli", A);
  must(x.violation?.kind === "outside_date_range" && json(x.events.map((e) => e.values)) === '[[1,"A"]]', `the event of a request refused at the end of the dates is ${json(x.events)}`);
  // a reply past its bound is given, and reported once, by the step that gives it; a tick before says that it is late
  for (const tick of [false, true]) {
    const said: string[] = [], { rt, h } = hosted(R, shapes.waits, { onViolation: (_e, v) => { said.push(`${v.kind} ${v.property}`); } });
    ask(rt, "r");
    h.clock = 5;
    must(!rt.tick("e").late.length && !said.length, "a request at its bound is late");
    h.clock = 9;
    if (tick) { const { late } = rt.tick("e"); must(json(late) === '["cli.Ask.answered"]' && !said.length, `a tick past a request's bound gives ${json(late)}, and reports ${json(said)}`); }
    must(rt.receive("e", "go", "Go", [], { id: "g" }).replies?.length === 1 && json(said) === '["property cli.Ask.answered"]', `a reply past its bound is reported as ${json(said)}`);
  }
}

/** the conformance comparison on two replies of two fields: it holds a reply's values, which no other part of it sees */
async function conforms(R: Rt) {
  const pair = load(...SHAPES.fields);
  for (const [k, t] of traces(pair).traces.entries()) {
    const d = await compare(pair, t, inProcess(shapes.fields, pair.service, `t${k}`, R.Runtime));
    must(d === null, `the conformance comparison: ${d}`);
  }
}

// ---------------------------------------------------------------- everything a peer may write

/** The table of 3.8: every name, values, sender, id and key that may come from outside, on each kind of port and at each
 *  moment of the conversation, against the answer that the order of the checks gives. What a check before the records
 *  refuses leaves the instance as it was, and makes none; and no input is an internal error. */
function inputs(R: Rt): Record<string, number> {
  const did: Record<string, number> = {};
  const START = Date.parse("2026-01-01T00:00Z"), END = Date.parse("2026-01-03T00:00Z");
  type Sender = unknown;
  interface Input { msg: string; values: unknown; sender?: Sender; id: unknown; key?: unknown }
  const NAMES: [string, unknown][] = [["Ask", [1]], ["Ask", [2]], ["Stop", []], ["Yes", [1]], ["No", []], ["Late", []], ["Bye", []], ["Sum", []], ["Near", [1]],
    ["Nope", []], ["", []], ["constructor", []], ["__proto__", []], ["toString", []], ["ask", [1]], ["?Ask", [1]]];
  /** a list whose iterator gives nothing: what it holds is what its places say */
  const odd = (...x: unknown[]) => Object.assign(x, { [Symbol.iterator]: function* () { /* nothing */ } });
  const SHAPES: [string, unknown][] = [["Ask", odd(7)], ["Ask", odd(1)], ["Ask", []], ["Ask", new Array(1)], ["Ask", [4]], ["Ask", ["1"]], ["Ask", [null]], ["Ask", [1, 1]], ["Ask", [1, "A"]], ["Ask", "1"], ["Ask", null], ["Ask", undefined], ["Ask", { 0: 1, length: 1 }], ["Yes", []], ["Stop", [1]]];
  const SENDERS: Sender[] = ["A", "B", undefined, null, "Z", "", 1, {}, "constructor", "__proto__"], IDS = ["n", "", "a|b", "__proto__", "constructor", undefined, null, 5, {}], KEYS = ["#a", "#", "#a|b", undefined, null, "a", "", 5, {}, "__proto__"];
  const isRole = (x: unknown) => x === "A" || x === "B";
  const received = (m: string) => m === "Ask" || m === "Stop", reply = (m: string) => ["Yes", "No", "Late", "Bye"].includes(m);
  const shaped = (m: string, v: unknown) => Array.isArray(v) && (m === "Ask" || m === "Yes" ? v.length === 1 && Number.isInteger(v[0]) && v[0] >= 0 && v[0] <= 3 : v.length === 0);
  /** what the checks that read no instance say, in their order; null: nothing */
  const first = (v: Variant, ev: string, known: boolean, sender: Sender, id: unknown, key: unknown): string | null => {
    if (!known) return "malformed";
    if (!v.senders) { if (sender !== undefined) return "malformed"; } else {
      if (!isRole(sender)) return "sender_form";
      if (!({ "?Ask": "A", "?Stop": "B", "@Sum": "AB", "@Near": "B" } as Record<string, string>)[ev]?.includes(sender as string)) return "not allowed";
    }
    if (ev[0] === "@") return null;
    return typeof id !== "string" || (v.keyed && !(typeof key === "string" && key.startsWith("#"))) ? "malformed" : null;
  };
  for (const [v, g] of variants) {
    const by = (m: string) => (v.senders ? { sender: m === "Stop" ? "B" : "A" } : {}), key = v.keyed ? { key: "#a" } : {};
    // the moments: no instance; one that answered; one whose request waits; one that answered the id that comes again; and,
    // with dates, the end of the range, with an instance and without
    for (const when of ["first contact", "answered", "waiting", "the id again", ...(v.dates ? ["the end", "the end, first contact"] : [])]) {
      const { rt: from } = hosted(R, g, {}, START);
      const taken = when === "waiting" ? 2 : 1;
      if (!when.includes("first")) must(from.receive("e", "cli", "Ask", [taken], { id: "r", ...key, ...by("Ask") }).outcome === "received", `${json(v)}: no request is taken`);
      const data = from.exportInstance("e");
      // each input on an entity of its own, in the state of the moment
      const { rt, h } = hosted(R, g, {}, when.startsWith("the end") ? END - 5 : START), was = json(data);
      let e = "", n = 0;
      const check = (what: string, x: Input, want: string, run: () => unknown) => {
        e = `e${++n}`;
        h.breaches.length = 0;
        if (data) rt.importInstance(e, structuredClone(data));
        let got: string;
        try {
          const d = run() as Delivery | Value;
          got = what === "read" ? `read ${json(d)}` : ((d) => (d.code ? d.code : d.violation ? d.violation.kind : d.reason ?? d.outcome))(d as Delivery);
        } catch (e) {
          const c = (e as { code?: string }).code;
          got = e instanceof R.BadMessage ? "malformed" : c === "runtime.sender_refused" ? "not allowed" : (e as Error).message.startsWith("sender_form: ") ? "sender_form" : `an error: ${(e as Error).message}`;
        }
        const at = `${json(v)}, ${when}: ${what} ${json(x)}`;
        must(got === want, `${at} gives '${got}', where the order of the checks gives '${want}'`);
        const early = what === "read" || ["malformed", "not allowed", "sender_form", "replayed"].includes(want);
        if (early) must(json(rt.exportInstance(e)) === was, `${at}, ${want}, changes the instance, or makes one`);
        // the gate's refusal leaves its record alone: no conversation opens, and the client's state is the component's
        const s = rt.exportInstance(e)?.state, side = (x: RuntimeT.InstanceData["state"]) => json([x.v, x.mv, x.ev, x.cv]);
        if (want === "protocol") must(data ? side(s!) === side(data.state) : !s!.cv?.some((cs) => cs.length), `${at}, refused, changes the conversation: ${json([s!.mv, s!.cv])}`);
        must(records(rt, e) === null, `${at}: ${records(rt, e)}`);
        const reports = { sender_form: "sender_form", protocol: "client_deviation", "runtime.id_reuse": "client_deviation", outside_date_range: "outside_date_range" }[want];
        must(json(h.breaches.map((b) => b.split(":")[0])) === json(reports ? [reports] : []), `${at} is reported as ${json(h.breaches)}`);
        did[want.startsWith("read") ? "read" : want] = (did[want.startsWith("read") ? "read" : want] ?? 0) + 1;
      };
      const receive = (x: Input) => {
        const conv = v.keyed ? x.key : "#a", known = (received(x.msg) || reply(x.msg)) && shaped(x.msg, x.values);
        const same = x.msg === "Ask" && json(x.values) === json([taken]) && conv === "#a" && (!v.senders || x.sender === "A");
        const want = first(v, `?${x.msg}`, known, x.sender, x.id, x.key)
          ?? (when === "the id again" && x.id === "r" ? (same ? "replayed" : "runtime.id_reuse")
            : when.startsWith("the end") && received(x.msg) ? "outside_date_range"
            : reply(x.msg) || (when === "waiting" && conv === "#a") ? "protocol" : "received");
        check("receive", x, want, () => rt.receive(e, "cli", x.msg, x.values as unknown[], { id: x.id as string, ...("key" in x ? { key: x.key as string } : {}), ...(x.sender === undefined ? {} : { sender: x.sender as Value }) }));
      };
      const id = when === "the id again" ? "r" : "n", senders = v.senders ? SENDERS : [undefined, "A", null];
      for (const [msg, values] of [...NAMES, ...SHAPES]) for (const sender of senders) receive({ msg, values, sender, id, ...key });
      for (const [msg, values] of NAMES) for (const sender of senders.slice(0, 3)) {
        for (const x of IDS) receive({ msg, values, sender, id: x, ...key });
        for (const x of KEYS) receive({ msg, values, sender, id, key: x });
      }
      const sum = data ? (data.state.v.sum as number) : 0;
      for (const [read, args] of [...NAMES, ["Near", []], ["Near", new Array(1)], ["Near", odd(7)], ["Near", [4]], ["Near", null], ["Sum", [1]]] as [string, unknown][]) for (const sender of senders) {
        const known = read === "Sum" ? json(args) === "[]" : read === "Near" && json(args) === "[1]";
        const want = first(v, `@${read}`, known, sender, "n", "#a") ?? `read ${read === "Sum" ? sum : sum - 1 <= 1}`;
        check("read", { msg: read, values: args, sender, id: "" }, want, () => rt.read(e, "cli", read, args as unknown[], sender === undefined ? {} : { sender: sender as Value }));
      }
      // no port of that name
      for (const port of ["nope", "", "constructor", "__proto__"]) {
        check("receive", { msg: port, values: [], id }, "malformed", () => rt.receive(e, port, "Ask", [1], { id, ...key }));
        check("read", { msg: port, values: [], id }, "malformed", () => rt.read(e, port, "Sum", []));
      }
    }
  }
  return did;
}

// ---------------------------------------------------------------- RR-H

function rangeEnd(R: Rt) {
  const end = Date.parse("2026-01-03T00:00Z"), HOUR = 3_600_000, DAY = 24 * HOUR;
  const { rt, h } = hosted(R, dated, {}, end - 2 * DAY);
  const slow = (id: string) => rt.receive("e", "cli", "Slow", ["2026-01-02"], { id }), quick = (id: string) => rt.receive("e", "cli", "Quick", [], { id });
  h.clock = end - DAY - 1;
  const last = slow("s1");
  must(last.outcome === "received" && json(last.reply?.fields) === '{"d":"2026-01-02"}', `a request due 1 ms before the end gives ${json(last)}`);
  const before = rt.exportInstance("e");
  h.clock = end - DAY;
  const d = slow("s2");
  must(d.outcome === "violation" && d.violation?.kind === "outside_date_range" && !d.reply && d.breach?.length === 1 && h.calls.includes("onViolation"), `a request due at the end gives ${json(d)}`);
  must(h.ids.length === 1 && /^A9\|cli\?Slow\|\d+$/.test(h.ids[0]!) && !rt.absorbed(before, h.ids[0]!) && rt.absorbed(rt.exportInstance("e"), h.ids[0]!), `its occurrence is ${json(h.ids)}`);
  must(records(rt, "e") === null && rt.exportInstance("e")!.rr!.x.length === 1, "a request refused at the end of the range is on record");
  // other steps, inside the range, do not end the stretch, and nor does a restart
  must(quick("q1").outcome === "received" && rt.receive("e", "tick", "Go", []).outcome === "received", "a request with a shorter bound, or another message, is refused");
  must(slow("s2").outcome === "violation" && slow("s3").outcome === "violation" && h.breaches.length === 1, `one stretch is reported ${h.breaches.length} times`);
  const r2 = hosted(R, dated, {}, end - DAY);
  r2.rt.importInstance("e", rt.exportInstance("e"));
  must(r2.rt.receive("e", "cli", "Slow", ["2026-01-02"], { id: "s4" }).outcome === "violation" && !r2.h.breaches.length, "a restart starts the stretch again");
  // each request its own
  h.clock = end - HOUR;
  must(quick("q2").outcome === "violation" && h.breaches.length === 2 && rt.receive("e", "tick", "Go", []).outcome === "received", "the end is the same for every request");
  // a retry is answered from its record at any instant, also after the range, where every step is refused
  h.clock = end + DAY;
  must(slow("s1").outcome === "replayed" && quick("q1").outcome === "replayed" && h.breaches.length === 2, "a retry is refused at the end of the range");
  must(rt.receive("e", "tick", "Go", []).outcome === "violation" && h.breaches.length === 3, "a step after the range is taken");
  // the stretch ends with a request of the kind that is in time: the clock of an instance whose steps were all refused may go back
  const b = hosted(R, dated, {}, end - DAY);
  b.rt.importInstance("e", before);
  const slowb = (id: string) => b.rt.receive("e", "cli", "Slow", ["2026-01-02"], { id }).outcome;
  must(slowb("t1") === "violation", "a request due at the end is taken");
  b.h.clock = end - DAY - 1;
  must(slowb("t2") === "received", "a request in time is refused");
  b.h.clock = end - DAY;
  must(slowb("t3") === "violation" && b.h.breaches.length === 2 && b.h.ids[0] !== b.h.ids[1], `two stretches are reported ${b.h.breaches.length} times, as ${json(b.h.ids)}`);
}

// ---------------------------------------------------------------- G9-4: the senders

/** counts what looks at the instances of a runtime */
function spied(rt: RuntimeT.Runtime): () => number {
  const x = rt as unknown as { instances: Map<string, unknown> };
  let n = 0;
  x.instances = new Proxy(x.instances, { get: (t, k) => { n++; const v = Reflect.get(t, k, t) as unknown; return typeof v === "function" ? v.bind(t) : v; } });
  return () => n;
}
// a reply with a field named 'from'; and a response that is late, then a step that is refused
const replyFrom = await gen("type Role = enum { A, B }\ncontract C { message Ping  message Pong(from: int[0..3])  protocol { initial I  I ? Ping -> W  W ! Pong -> I } }\nservice S { provides cli: C from Role  allow { cli?Ping by A } }", "component X for S { on cli?Ping from who { send cli!Pong(2) } }");
const lateReply = await gen("contract C { message Ping  message Trap  message Pong  protocol { initial I  I ? Ping -> W  W ? Trap -> W  W ! Pong -> I }  read N: int[0..3] }\nservice S { provides cli: C  property quick: after cli?Ping respond cli!Pong within 5s  time { timer lag 1s } }", "component X for S { var n: int[0..3] = 0  timer T  read N = n  on cli?Ping { start T after 1s }  on cli?Trap { n = n + 9 }  on T { send cli!Pong } }");
function senders(R: Rt) {
  const { rt, h } = hosted(R, plain), looks = spied(rt);
  const events: [string, unknown[], string[]][] = [["?Ask", [1], ["A"]], ["?Stop", [], ["B"]], ["@Sum", [], ["A", "B"]], ["@Near", [1], ["B"]]];
  const go = (e: string, ev: string, values: unknown[], sender: unknown, id = "x1") => {
    const o = sender === undefined ? {} : { sender: sender as Value };
    return ev[0] === "?" ? rt.receive(e, "cli", ev.slice(1), values, { id, ...o }) : rt.read(e, "cli", ev.slice(1), values, o);
  };
  // twice: on an entity with no instance, and on one that has taken a request, whose id each attempt repeats
  for (const e of ["none", "e"]) {
    if (e === "e") must((go("e", "?Ask", [1], "A") as Delivery).outcome === "received", "an allowed request is not taken");
    for (const [ev, values, by] of events) for (const sender of ["A", "B"].filter((x) => !by.includes(x))) {
      const was = looks();
      h.calls.length = 0;
      const x = thrown(() => go(e, ev, values, sender));
      must(x?.code === "runtime.sender_refused" && !h.breaches.length, `${ev} by ${sender} gives ${x?.message ?? "no error"}`);
      must(looks() === was && !h.calls.length, `${ev} by ${sender}, refused, looks at the instance, or calls the host (${h.calls.join()})`);
    }
    // no value of the sender's type: a report each, and nothing of the instance
    for (const [ev, values] of events) for (const sender of ["C", 1, null, undefined, {}]) {
      const was = looks(), n = h.breaches.length;
      h.calls.length = 0;
      const x = thrown(() => go(e, ev, values, sender));
      must(x?.name === "StepError" && x.breach?.length === 1 && h.breaches.length === n + 1 && h.breaches[n].startsWith("sender_form: ") && h.ids.at(-1) === null, `${ev} by ${json(sender)} gives ${x?.message ?? "no error"}, ${h.breaches.length - n} reports`);
      must(looks() === was && h.calls.join() === "onBreach", `${ev} by ${json(sender)} looks at the instance, or calls the host (${h.calls.join()})`);
    }
    h.breaches.length = 0;
  }
  must(!rt.exportInstance("none"), "a refused request makes the instance");
  // and the ones allowed are taken, with the sender the handler reads, and no more than the message's own fields
  must((go("e", "?Ask", [1], "A") as Delivery).outcome === "replayed" && go("e", "@Sum", [], "B") === 1 && go("e", "@Near", [1], "B") === true, "an allowed retry or read is refused");
  must(json((go("f", "?Ask", [1], "A") as Delivery).events[0].values) === '[1,"A"]', "the message's event has no sender");
  must(thrown(() => rt.receive("g", "cli", "Ask", [1, "A"], { id: "y", ...A })) instanceof R.BadMessage, "a sender is taken as a field");
  must(thrown(() => rt.receive("g", "bank", "Ok", [], { id: "y", ...A })) instanceof R.BadMessage, "a port without senders takes one");
  // the sender is a value of the messages received alone: a reply's own field may be named 'from'
  const own = new R.Runtime(replyFrom, {}), form = (msg: string, values: unknown[]) => { const x = thrown(() => own.message("cli", msg, values)); return x === null ? "taken" : x instanceof R.BadMessage ? "refused" : x.message; };
  must(json([form("Pong", [1]), form("Pong", []), form("Ping", []), form("Ping", ["A"])]) === '["taken","refused","taken","refused"]', `the forms of a message received and of a reply with a field 'from': ${json([form("Pong", [1]), form("Pong", []), form("Ping", []), form("Ping", ["A"])])}`);
  must(json(own.receive("e", "cli", "Ping", [], A).events[1].values) === "[2]", "the field 'from' of a reply is lost");
}

// ---------------------------------------------------------------- G9-3: the reads

function reads(R: Rt) {
  const { rt, h } = hosted(R, plain);
  const sum = (e = "e") => rt.read(e, "cli", "Sum", [], A);
  must(sum("none") === 0 && !rt.exportInstance("none") && !h.calls.length, "a read makes the instance, or calls the host");
  // during a step, from every callback: refused, and the step is as it would be; once the entry is done: taken
  const seen = new Map<string, Set<string>>();
  h.hook = (w) => {
    const x = thrown(() => sum());
    if (!seen.has(w)) seen.set(w, new Set());
    seen.get(w)!.add(x === null ? "read" : x.code ?? x.message);
  };
  const quiet = hosted(R, plain);
  const step = (f: (r: RuntimeT.Runtime) => unknown) => { f(rt); f(quiet.rt); };
  let n = 0;
  const same = () => {
    const strip = (r: RuntimeT.Runtime) => json(r.exportInstance("e")).replace(/e:[0-9a-f-]{12}:/g, "e:");
    const was = strip(rt), calls = h.calls.length;
    const v = [sum(), ...[0, 1, 2, 3].map((x) => rt.read("e", "cli", "Near", [x], B))];
    n += v.length;
    must(strip(rt) === was && h.calls.length === calls, "a read changes the instance, or calls the host");
    must(was === strip(quiet.rt), "the instance differs from one never read");
    must(json(v) === json([rt.snapshot("e").variables.sum, ...[0, 1, 2, 3].map((x) => (rt.snapshot("e").variables.sum as number) - x <= 1)]), `the reads give ${json(v)}`);
  };
  for (const [msg, v, id, who] of [["Ask", [1], "1", A], ["Ask", [3], "2", A], ["Ask", [2], "3", A], ["Ask", [1], "4", A], ["Ask", [1], "3", A]] as const) { step((r) => r.receive("e", "cli", msg, [...v], { id, ...who })); same(); }
  step((r) => r.receive("e", "bank", "Ok", [], { id: "b1" })); same();
  step((r) => r.receive("e", "cli", "Ask", [2], { id: "5", ...A })); same();
  h.clock = quiet.h.clock = 8;
  step((r) => r.fire("e", "T", r.exportInstance("e")!.gen.find(([t]) => t === "T")![1])); same();
  step((r) => r.receive("e", "cli", "Stop", [], { id: "6", ...B })); same();
  must(sum() === 6 && n > 40, `the sum read at the end is ${sum()}`);
  // (the hook is called for a late response while the entry goes on, and with a refused step once it is done)
  let now = 0;
  const said: string[] = [], late: RuntimeT.Runtime = new R.Runtime(lateReply, { clock: () => now, onBreach: () => {}, onViolation: (_e, v) => { const x = thrown(() => late.read("e", "cli", "N")); said.push(`${v.kind}: ${x === null ? "read" : x.code ?? x.message}`); } });
  late.receive("e", "cli", "Ping", []);
  now = 6000; late.receive("e", "cli", "Trap", []);
  must(json(said) === '["property: runtime.reentrant_delivery","runtime_error: read"]', `a read from onViolation gives ${json(said)}`);
  for (const w of ["clock", "external", "output", "schedule", "unschedule"]) must(json([...seen.get(w) ?? []]) === '["runtime.reentrant_delivery"]', `a read from '${w}' during a step gives ${json([...seen.get(w) ?? []])}`);
  must(json([...seen.get("onBreach") ?? []]) === '["read"]', `a read from onBreach gives ${json([...seen.get("onBreach") ?? []])}`);
  // another instance may be read during a step
  let other: unknown;
  h.hook = (w) => { if (w === "external") other = sum("f"); };
  rt.receive("g", "cli", "Ask", [3], { id: "1", ...A });
  must(other === 0, "an instance is not read during another's step");
  h.hook = undefined;
  // (rule H: a value of the host whose own code throws, and throws no error, is refused as any other)
  const odd = { toJSON() { throw undefined; } };
  for (const bad of [() => rt.read("e", "cli", "Near", [odd], B), () => rt.receive("e", "cli", "Ask", [odd], { id: "odd", ...A }), () => rt.read("e", "cli", "Nope", [], A), () => rt.read("e", "nope", "Sum", [], A), () => rt.read("e", "cli", "Near", [], B), () => rt.read("e", "cli", "Near", [4], B), () => rt.read("e", "cli", "Near", ["1"], B)]) must(thrown(bad) instanceof R.BadMessage, "a malformed read is taken");
}

// ---------------------------------------------------------------- random clients

/** Clients that follow the contract or not, over a plain and a keyed port, against a book of what was answered: every id
 *  keeps its first answer, or gets the one reply its conversation was sent next; a breach comes once for each id refused by the
 *  protocol and each id reused; and the records are the ids seen. */
function walks(R: Rt, seeds: number): Record<string, number> {
  const did: Record<string, number> = {};
  const note = (w: string) => { did[w] = (did[w] ?? 0) + 1; };
  for (let seed = 1; seed <= seeds; seed++) {
    const r = rng(seed), below = (n: number) => Math.floor(r() * n), byKey = seed % 2 === 0, single = seed % 8 === 0, noFrom = seed % 8 >= 4, g = single ? fresh : noFrom ? (byKey ? openKeyed : openPlain) : byKey ? keyed : plain;
    // the keys whose conversation closed (a conversation closes with the reply to Stop)
    const used = new Set<string>();
    const said: string[] = [];
    const host = () => hosted(R, g, { onBreach: (_e, b) => { said.push(...b); } }, clock);
    let clock = 0, { rt, h } = host();
    const book = new Map<string, { q: string; answer: string }>(), open = new Map<string, string>();
    const want = new Set<string>();
    const settle = (d: Delivery) => {
      for (const x of d.replies ?? []) {
        const k = String(x.key ?? ""), id = open.get(k);
        must(id === x.request, `seed ${seed}: the reply on '${k}' is for ${x.request}, and ${id} waits`);
        open.delete(k);
        book.get(id!)!.answer = json(x.reply);
        note("a reply");
      }
    };
    for (let n = 0; n < 40; n++) {
      const key = byKey ? `#${1 + below(single ? 6 : 3)}` : "", what = below(10);
      if (what < 7) {
        const ids = [...book.keys()], old = ids.length > 0 && r() < 0.45, id = old ? ids[below(ids.length)] : `r${seed}.${n}`;
        const stop = below(byKey ? 4 : 14) === 0;
        const named = noFrom && below(6) === 0 ? ([["Yes", [below(4)]], ["No", []], ["Late", []], ["Bye", []]] as [string, unknown[]][])[below(4)] : null;
        let q: { msg: string; values: unknown[]; key: string; sender?: string } = { msg: named?.[0] ?? (stop ? "Stop" : "Ask"), values: named?.[1] ?? (stop ? [] : [below(4)]), key, ...(noFrom ? {} : stop ? B : A) };
        if (named) note("a reply's name");
        if (old && r() < 0.7) q = JSON.parse(book.get(id)!.q) as typeof q;
        const b = book.get(id), d = rt.receive("e", "cli", q.msg, q.values, { id, sender: q.sender, ...(byKey ? { key: q.key } : {}) });
        if (b && b.q !== json(q)) {
          must(d.code === "runtime.id_reuse" && !d.reply, `seed ${seed}: ${id} used again gives ${json(d)}`);
          want.add(`${id} id_reuse`); note("an id reused");
        } else if (b) {
          const got = d.reply ? json(d.reply) : d.outcome === "pending" ? "pending" : json([d.outcome, d.reason, d.state, d.code]);
          must(got === b.answer && !d.breach && !d.events.length && (d.outcome === "replayed" || d.outcome === "pending" || !!d.replayed), `seed ${seed}: the retry of ${id} gives ${got}, and was answered ${b.answer}`);
          note("a retry");
        } else if (d.outcome === "deferred") note("deferred");
        else {
          book.set(id, { q: json(q), answer: d.outcome === "received" ? "pending" : json([d.outcome, d.reason, d.state, d.code]) });
          must((d.code === "runtime.key_reuse") === (single && used.has(q.key)), `seed ${seed}: '${q.msg}' on '${q.key}', ${used.has(q.key) ? "used" : "not used"}, gives ${json(d)}`);
          if (d.outcome === "received" && stop) used.add(q.key);
          if (d.outcome === "received") { must(!open.has(q.key), `seed ${seed}: two requests wait on '${q.key}'`); open.set(q.key, id); note("taken"); }
          else if (d.code) { want.add(`${id} key_reuse`); note("a used key"); }
          else { must(d.outcome === "refused" || d.reason === "protocol", `seed ${seed}: ${json(d)}`); if (d.reason === "protocol") { want.add(`${id} protocol`); note("out of the protocol"); } else note("beyond max"); }
          settle(d);
        }
      } else if (what === 7 && !byKey && rt.snapshot("e").protocol.bank === "W") settle(rt.receive("e", "bank", "Ok", [], { id: `b${n}` }));
      else if (what === 8) {
        const due = rt.exportInstance("e")?.due.find(([t]) => t === "T")?.[1];
        if (due) { clock = h.clock = Math.max(clock, due.at); settle(rt.fire("e", "T", due.generation)); }
      } else if (what === 9 && below(3)) {
        // a sender that may not, or a name that is no request: nothing of the instance changes, and nothing is reported
        const msg = ["Ask", "Yes", "Bye", "Sum", "Near", "Nope", "constructor", "__proto__"][below(8)], id = r() < 0.5 ? `r${seed}.${below(n + 1)}` : `odd${n}`;
        const was = json(rt.exportInstance("e")), x = thrown(() => rt.receive("e", "cli", msg, msg === "Ask" || msg === "Yes" ? [1] : [], { id, sender: "B", ...(byKey ? { key } : {}) }));
        const forbids = !noFrom && ["Ask", "Yes", "Bye"].includes(msg);
        must((forbids ? x?.code === "runtime.sender_refused" : x instanceof R.BadMessage) && json(rt.exportInstance("e")) === was, `seed ${seed}: '${msg}' from B gives ${x?.message ?? "no error"}, or changes the instance`);
        note("an odd input");
      } else if (what === 9) { const d = rt.exportInstance("e"); ({ rt, h } = host()); if (d) rt.importInstance("e", JSON.parse(json(d)) as never); note("a restart"); }
      const bad = records(rt, "e");
      must(bad === null, `seed ${seed}: ${bad}`);
      must(said.length === want.size, `seed ${seed}, action ${n}: ${said.length} breaches for ${[...want].join(", ")}`);
    }
  }
  return did;
}

// ---------------------------------------------------------------- the durable runtime (3.10)

/** a store that writes down each operation asked of it */
function logged(st: StoreT.Store): { store: StoreT.Store; log: string[] } {
  const log: string[] = [];
  return { log, store: new Proxy(st, { get: (o, k) => { const f = Reflect.get(o, k) as unknown; return typeof f === "function" ? (...a: unknown[]) => { log.push(String(k)); return (f as (...x: unknown[]) => unknown).apply(o, a); } : f; } }) };
}
const bytes = (st: StoreT.Store) => json(st.list().map((x) => { const s = st.read(x); return [x, canonical(s.state as never), [...s.records].map(([k, r]) => [k, canonical(r as never)])]; }));
interface DHost { calls: string[]; breaches: [string, string | undefined][]; units: DurableT.HandOff[]; hook?: (where: string) => void }
function durableRun(D: typeof DurableT, g: RuntimeT.Generated, st: StoreT.Store, generation: number, more: Partial<DurableT.DurableOptions> = {}): { dr: DurableT.DurableRuntime; h: DHost } {
  const h: DHost = { calls: [], breaches: [], units: [] };
  const at = (w: string) => { h.calls.push(w); h.hook?.(w); };
  const dr = new D.DurableRuntime(g, { store: st, generation, clock: () => { at("clock"); return 0; }, externals: { ok: () => { at("external"); return true; } },
    transport: (u) => { h.units.push(u); at("transport"); }, onBreach: (_e, b, _d, id) => { for (const x of b) h.breaches.push([x, id]); at("onBreach"); }, ...more });
  dr.start();
  h.calls.length = 0;
  return { dr, h };
}
function stored(D: typeof DurableT) {
  const base = newStore(), { store, log } = logged(base), { dr, h } = durableRun(D, shelf, store, 1);
  const put = (r: DurableT.DurableRuntime, n: number, id: string, more: object = A) => r.receive("e", "cli", "Put", [n], { id, ...more });
  const sum = (r = dr, e = "e") => r.read(e, "cli", "Sum", [], A);
  const mems = () => (dr as unknown as { mems: Map<string, unknown> }).mems.size;
  /** `f` changes no byte of the store, and calls no function of the host but those named; what it asked of the store */
  const quiet = (what: string, f: () => unknown, host: string[] = []): string => {
    const was = bytes(base), kept = mems();
    log.length = 0; h.calls.length = 0;
    f();
    const ops = log.join();
    must(bytes(base) === was, `${what} changes the store`);
    must(json(h.calls) === json(host), `${what} calls the host (${h.calls.join()})`);
    must(mems() === kept, `${what} leaves ${mems() - kept} entries in the memory of the run`);
    return ops;
  };
  // G9-3: a read of a name that has no instance, and after each commit; one read of the store each, and nothing else
  for (let k = 0; k < 3; k++) must(quiet("a read of no instance", () => must(json(sum(dr, `none${k}`)) === '{"value":0,"version":0}', "a read of no instance is not of the initial state")) === "read", `a read of no instance asks the store for ${log.join()}`);
  const vs: number[] = [];
  let want = 0;
  for (const n of [1, 0, 3, 3, 3]) {
    put(dr, n, `p${vs.length}`);
    want = Math.min(want + n, 9);
    must(quiet("a read", () => {
      const r = sum();
      must(r.value === want && r.version === base.read("e").state!.v, `the read gives ${json(r)}, and the last commit is ${base.read("e").state!.v} with ${want}`);
      vs.push(r.version);
    }) === "read", `a read asks the store for ${log.join()}`);
    must(json([0, 1, 2, 3].map((x) => dr.read("e", "cli", "Near", [x], B).value)) === json([0, 1, 2, 3].map((x) => want - x <= 1)), "a read's argument is lost");
    h.units.at(-1)!.done("taken");
  }
  must(vs.every((v, i) => !i || v > vs[i - 1]), `the versions are ${vs.join()}`);
  // during a step, from the host's functions and at each point of the commit: refused, and the step is as it would be
  const seen = new Map<string, Set<string>>(), look = (w: string) => { const x = thrown(() => sum()); if (!seen.has(w)) seen.set(w, new Set()); seen.get(w)!.add(x === null ? "read" : x.code ?? x.message); };
  h.hook = look;
  const at = durableRun(D, shelf, newStore(), 1, { hook: (p) => { if (/^chi[0-4]/.test(p)) { const x = thrown(() => at.dr.read("e", "cli", "Sum", [], A)); must(x?.code === "runtime.reentrant_delivery", `a read at ${p} gives ${x?.message ?? "a value"}`); seen.set("points", new Set(["refused"])); } } });
  put(at.dr, 1, "q");
  put(dr, 0, "p9");
  h.hook = undefined;
  must(json([...seen.get("external") ?? []]) === '["runtime.reentrant_delivery"]' && json([...seen.get("transport") ?? []]) === '["read"]' && seen.has("points"), `reads during a step give ${json([...seen].map(([w, s]) => [w, ...s]))}`);
  // G9-4: a sender not allowed, or no value of the type: no operation of the store, on an instance and on none, for a new
  // id and for one on record, alone and in a unit after a message that is allowed
  const unit = (e: string, who: unknown, msgs: [string, unknown[]][]) => dr.receiveUnit(e, "cli", msgs.map(([msg, values], i) => ({ msg, values, id: `u${i}` })), who === undefined ? {} : { sender: who as Value });
  const events: [string, (e: string, o: { sender?: Value }, id: string) => unknown, string][] = [
    ["Put", (e, o, id) => dr.receive(e, "cli", "Put", [1], { id, ...o }), "B"], ["Stop", (e, o, id) => dr.receive(e, "cli", "Stop", [], { id, ...o }), "A"], ["Near", (e, o) => dr.read(e, "cli", "Near", [1], o), "A"],
    ["authorize", (e, o) => dr.authorize(e, "cli", "Put", o.sender), "B"], ["a unit", (e, o) => unit(e, o.sender, o.sender === "A" ? [["Put", [1]], ["Stop", []]] : [["Stop", []], ["Put", [1]]]), "A"], ["a unit", (e, o) => unit(e, o.sender, [["Stop", []], ["Put", [1]]]), "B"],
  ];
  for (const e of ["e", "nobody"]) for (const id of ["p0", "new"]) for (const [what, go, other] of events) {
    const ops = quiet(`${what} by ${other}`, () => { const x = thrown(() => go(e, { sender: other }, id)); must(x?.code === "runtime.sender_refused", `${what} by ${other} gives ${x?.message ?? "no error"}`); });
    must(ops === "", `${what} by ${other}, refused, asks the store for ${ops}`);
    for (const bad of ["C", 1, null, undefined, {}]) {
      const n = h.breaches.length;
      const o2 = quiet(`${what} by ${json(bad)}`, () => { const x = thrown(() => go(e, bad === undefined ? {} : { sender: bad as Value }, id)); must(x?.name === "StepError", `${what} by ${json(bad)} gives ${x?.message ?? "no error"}`); }, ["onBreach"]);
      must(o2 === "" && h.breaches.length === n + 1 && h.breaches[n][0].startsWith("sender_form: ") && h.breaches[n][1] === undefined, `${what} by ${json(bad)} asks the store for ${o2 || "nothing"}, reports ${json(h.breaches.slice(n))}`);
    }
  }
  // a read that the store cannot answer leaves nothing either, of a name with no instance or of one this run has not met; a
  // breach that a read finds is kept
  {
    let bad: "" | "down" | "broken" = "down";
    const own3 = newStore();
    put(durableRun(D, shelf, own3, 1).dr, 1, "w");
    const s3 = new Proxy(own3, { get: (o, k) => { const f = Reflect.get(o, k) as unknown; return k === "read" ? (x: string) => { if (bad === "down") throw new Error("disk"); const D0 = o.read("e"); return bad === "broken" ? { ...D0, records: new Map() } : o.read(x); } : typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f; } }) as unknown as StoreT.Store;
    bad = "";
    const r3 = durableRun(D, shelf, s3, 2), of = () => (r3.dr as unknown as { mems: Map<string, unknown> }).mems, m0 = of().size;
    bad = "down";
    for (let k = 0; k < 3; k++) must(thrown(() => sum(r3.dr, `up${k}`))?.message.includes("disk") === true && of().size === m0, `a read that the store cannot answer leaves ${of().size - m0} entries in the memory of the run`);
    bad = "broken";
    must(thrown(() => sum(r3.dr, "found"))?.name === "StoreBreach" && r3.dr.quarantined("found"), "a breach that a read finds is not kept");
  }
  // nor does it drop what the run remembers of an instance it has met: a unit answered `unknown` is not settled `lost` after it (Lemma U)
  {
    let down = false;
    const own4 = newStore(), s4 = new Proxy(own4, { get: (o, k) => { const f = Reflect.get(o, k) as unknown; return k === "read" ? (x: string) => { if (down) throw new Error("disk"); return o.read(x); } : typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f; } }) as unknown as StoreT.Store;
    const { dr: r4, h: h4 } = durableRun(D, shelf, s4, 1);
    put(r4, 1, "m");
    const first = h4.units.at(-1)!;
    first.done("unknown");
    down = true;
    must(thrown(() => sum(r4))?.message.includes("disk") === true, "a read that the store cannot answer gives a value");
    down = false;
    r4.wake("e");
    const later = h4.units.at(-1)!;
    must(later !== first && later.keys.join() === first.keys.join(), "the unit is not handed again");
    later.done("lost");
    must(own4.outbox("e").some((x) => first.keys.includes(x.key) && x.status === "unsettled"), "a unit answered `unknown` is settled `lost` after a read that the store could not answer");
  }
  // an `onBreach` that throws does not hide the breach of the sender, and its error reaches the caller too (rule H)
  {
    const sore = durableRun(D, shelf, newStore(), 1, { onBreach: () => { throw new Error("the sink is closed"); } });
    const x = thrown(() => put(sore.dr, 1, "z", { sender: "C" })) as (Error & { breach?: string[]; hookError?: unknown }) | null;
    must(String(x?.hookError).includes("the sink is closed"), `the error of an onBreach that throws at a sender is ${String(x?.hookError)}`);
    must(x?.name === "StepError" && x.breach?.length === 1 && x.breach[0].startsWith("sender_form: "), `an onBreach that throws at a sender of no value of the type gives ${x?.name}: ${x?.message}`);
  }
  // one reported from within a step of the same instance leaves that step whole
  const inStep = durableRun(D, shelf, newStore(), 1);
  inStep.h.hook = (w) => { if (w === "external") thrown(() => inStep.dr.authorize("e", "cli", "Put", "B")); };
  must(put(inStep.dr, 2, "i").outcome === "received" && inStep.h.units.length === 2 && sum(inStep.dr).value === 2, "a sender asked about during a step breaks the step");
  // and a breach that the step meets after it is the step's still: on record, with its id
  const met = (ask: boolean) => {
    let yes = false; // (an external that is not pure, asked twice)
    const { dr: r, h: its } = durableRun(D, pureShelf, newStore(), 1, { checkPure: true, externals: { ok: () => { if (ask) thrown(() => r.authorize("e", "cli", "Put", "B")); return (yes = !yes); } } });
    thrown(() => put(r, 2, "i"));
    return json(its.breaches.map(([x, id]) => [x, id !== undefined]));
  };
  must(met(false).includes("true") && met(true) === met(false), `a breach of a step in which a sender was asked about is ${met(true)}, not ${met(false)}`);
  // the form of the message first; a sender where none is taken; then the ones allowed are taken, and a retry answered
  for (const [what, f, says] of [["a message", () => dr.receive("e", "cli", "Put", [7], { id: "f", sender: "B" }), "outside int"], ["a message to a port without senders", () => dr.receive("e", "log", "Tell", [1], { id: "f", ...A }), "has no senders"], ["a read", () => dr.read("e", "cli", "Near", [7], A), "outside int"]] as [string, () => unknown, string][])
    must(thrown(f)?.message.includes(says) === true, `the form of ${what} is not checked before its sender: ${thrown(f)?.message ?? "taken"}`);
  const again = put(dr, 1, "p0", { ...A, retry: true });
  must(again.outcome === "received" && json(again.events[0].values) === '[1,"A"]' && dr.receive("e", "cli", "Stop", [], { id: "s", ...B }).outcome === "received", `an allowed retry gives ${json(again)}`);
  must(unit("e", "A", [["Put", [0]]]).outcome === "taken", "a unit of an allowed sender is refused");
  // a unit is what the places of its list hold, whatever its iterator gives
  const strange = dr.receiveUnit("e", "cli", Object.assign([{ msg: "Put", values: [0], id: "odd" }], { [Symbol.iterator]: function* () { /* nothing */ } }) as never, A);
  must(strange.outcome === "taken" && strange.deliveries.length === 1, `a unit whose iterator gives nothing is ${json(strange)}`);
  // the host's `instanceKey` is asked for a name with no instance alone, and may not enter it meanwhile
  const asked: string[] = [], k = durableRun(D, perKey, newStore(), 1, { instanceKey: (e) => { asked.push(e); const x = thrown(() => k.dr.receive(e, "cli", "Go", [], { id: "n" })); asked.push(x?.code ?? "taken"); return `#${e}`; } });
  must(k.dr.read("f", "cli", "Mine", ["#f"]).value === true && json(asked) === '["f","runtime.reentrant_delivery"]', `a read of a key asks ${asked.join()}`);
  // PO13 (b): a run that a later one fenced gives no value, and stops
  const two = durableRun(D, shelf, base, 2);
  put(two.dr, 0, "z");
  const v2 = sum(two.dr).version;
  must(v2 > vs.at(-1)!, `the version goes back across a run: ${vs.at(-1)}, ${v2}`);
  const late = thrown(() => sum());
  must(late?.name === "RunStopped" && dr.isStopped, `a read of a fenced run gives ${late?.message ?? "a value"}`);
  // a store that lost a commit: quarantined
  const f = new FaultyStore(), q = durableRun(D, shelf, f, 1);
  put(q.dr, 1, "a");
  const old = f.read("e");
  put(q.dr, 1, "b");
  const lost = f.read.bind(f);
  f.read = (x) => (x === "e" ? old : lost(x));
  must(thrown(() => sum(q.dr))?.name === "StoreBreach" && q.dr.quarantined("e") && thrown(() => sum(q.dr)) !== null, "a read of a state that lost a commit gives a value");
  // an error of the store in a read is the caller's alone
  let down = true;
  const s3 = newStore(), r3 = durableRun(D, shelf, new Proxy(s3, { get: (o, key) => { const g = Reflect.get(o, key) as unknown; return typeof g !== "function" ? g : key === "read" ? (x: string) => { if (down) throw new Error("disk"); return o.read(x); } : (g as (...a: unknown[]) => unknown).bind(o); } }), 1);
  must(thrown(() => sum(r3.dr))?.message === "disk" && !r3.dr.owing("e"), "an error of the store in a read marks the instance owed");
  down = false;
  must(sum(r3.dr).value === 0, "a read after an error of the store is refused");
}

// ---------------------------------------------------------------- what still refuses, until M3

async function refusals(R: Rt, H: typeof HttpT, D: typeof DurableT) {
  const forms = "runtime.frontend_forms", D2 = H.serveDurable;
  for (const [what, g] of only) {
    must(thrown(() => new R.Runtime(g)) === null, `the runtime refuses ${what}`);
    let code: unknown = "none";
    try { await (await H.serveHttp(g, {}, { port: 0, peers: {} })).close(); } catch (e) { code = (e as { code?: string }).code; }
    // (one with a sender does not start without `authenticate`, one with a read alone does)
    must(code === (what === "a request clause" ? "runtime.rr_needs_durable" : what === "a sender" ? undefined : "none"), `serveHttp of a program with ${what} gives ${String(code)}`);
    const x = thrown(() => new D.DurableRuntime(g, { store: {} as never, generation: 1 } as never));
    // the durable runtime refuses the request clauses alone, and serveDurable with it (3.11)
    must(what === "a request clause" ? x?.code === forms : x === null, `the durable runtime of a program with ${what} gives ${x?.message ?? "no error"}`);
    let served: unknown = "none";
    try { await (await D2(g, { store: newStore(), generation: 1, port: 0, peers: {}, peerAuth: "none", onNotice: () => {} })).close(); } catch (e) { served = (e as { code?: string }).code; }
    must(served === (what === "a request clause" ? forms : what === "a sender" ? undefined : "none"), `serveDurable of a program with ${what} gives ${String(served)}`);
  }
  for (const g of asClient) must(thrown(() => new R.Runtime(g))?.code === forms, "the runtime takes a component that requires a contract with these forms");
}

// ---------------------------------------------------------------- run

type Gate = "exchange" | "edges" | "conforms" | "deviations" | "freshKeys" | "freshPlaces" | "inputs" | "twoSenders" | "rangeEnd" | "senders" | "reads" | "walks" | "stored" | "refusals";
const SAYS: Record<Gate, string> = {
  exchange: "check 8: a request is answered once, and every retry from its record, which lives as long as its id",
  edges: "a reply's fields, a step that answers two conversations, two ports, a refusal for a window, a reply past its bound",
  conforms: "the conformance comparison holds the fields of a reply",
  deviations: "G9-8: a request in a pending state and an id used again are refused, change nothing, and are reported once, across retries and a restart",
  freshKeys: "G9-8: under 'key fresh' an opening with a used key is refused and reported once while the key is remembered, and taken as any key's after",
  freshPlaces: "G9-8: a used key is refused by port, before the windows and after the dates, only for a message that opens, and its records are bounded",
  twoSenders: "G9-8: a retry by another sender gets no reply, and is reported",
  inputs: "every name, sender, id and key from outside, at each moment of a conversation, gets the answer of the order of the checks, and one refused before the records leaves nothing",
  rangeEnd: "RR-H: a request is taken only when its bound ends before the range of dates, refused with one report a stretch, and a retry is answered at any instant",
  senders: "G9-4: a sender not allowed, or outside its type, is refused at every message and read with nothing of the instance read",
  reads: "G9-3: a read gives the state between steps, changes nothing, and is refused during one",
  walks: "random clients: every id has one answer",
  stored: "G9-3 and G9-4 in the durable runtime: a read is one read of the store and leaves nothing, is refused during a step and by a fenced run or a broken store; a refused sender asks nothing of the store",
  refusals: "the durable runtime, and serveDurable with it, refuse the request clauses, a component that is the client all the forms (runtime.frontend_forms), and serveHttp the request clauses",
};
const gates = (R: Rt, H: typeof HttpT, D: typeof DurableT, seeds: number): Record<Gate, () => unknown> => ({
  exchange: () => exchange(R), edges: () => edges(R), conforms: () => conforms(R), deviations: () => deviations(R), freshKeys: () => freshKeys(R), freshPlaces: () => freshPlaces(R), twoSenders: () => twoSenders(R), inputs: () => inputs(R), rangeEnd: () => rangeEnd(R), senders: () => senders(R), reads: () => reads(R), walks: () => walks(R, seeds), stored: () => stored(D), refusals: () => refusals(R, H, D),
});
console.log("[the gates]");
for (const [name, f] of Object.entries(gates(runtime, http, durable, 400)) as [Gate, () => unknown][]) for (const on of name === "stored" || name === "refusals" ? ["", ", on VIZ's engine"] : [""]) {
  try {
    const did = await (on ? onEngine(f) : f()) as Record<string, number> | undefined;
    line(true, `${SAYS[name]}${on}`);
    if (did) { console.log(`        ${Object.entries(did).map(([k, n]) => `${k}: ${n}`).join("; ")}`); if (name === "walks") line(["a reply", "a retry", "taken", "an id reused", "out of the protocol", "beyond max", "a restart", "a reply's name", "an odd input", "a used key"].every((k) => did[k] > 20), "the random clients do each of these more than 20 times"); }
  } catch (e) { line(false, `${name}${on}: ${(e as Error).stack?.split("\n").slice(0, e instanceof Fails ? 1 : 4).join(" ")}`); }
}
{
  const r = generate(CLIENT, CLIENTCOMP), n = generate(READER, READERCOMP), p = generate(SERVICE, COMP);
  const code = (x: typeof r) => (x.result === "error" ? x.errors[0].code : x.result);
  line(code(r) === "gen.frontend_forms" && code(n) === "gen.frontend_forms" && code(p) === "generated", `viz gen refuses a component that is the client of such a port, and takes the others (${code(r)}, ${code(n)}, ${code(p)})`);
}

// ---------------------------------------------------------------- the module beside the interpreter

// run-timed.ts --frontend compares them on its random programs; here, on COMP, a changed module must differ
// the conformance runs try each read on both sides of a boundary that only the read names
{
  const svc = "contract C { message Go  protocol { initial I  I ? Go -> I }  read Big(n: int[-100..100]): bool }\nservice S { provides cli: C }", comp = (e: string) => `component X for S { read Big(n) = ${e}  on cli?Go { } }`;
  for (const [good, wrong] of [["n > 50", "n > 51"], ["max(n, 50) == n", "max(n, 51) == n"], ["n > -50", "n > -49"], ["abs(n - 50) <= 5", "abs(n - 50) <= 6"], ["min(n + 20, 50) == 50", "min(n + 20, 51) == 51"],
    ["max(max(min(n, 90), 1), 2) + 3 - 50 <= 5", "max(max(min(n, 90), 1), 2) + 3 - 50 <= 6"], ["n + 3 + 4 + 5 > 40", "n + 3 + 4 + 5 > 41"]] as const) {
    const pair = load(svc, comp(good)), module = await gen(svc, comp(wrong));
    let differs: string | null = null;
    for (const [k, t] of traces(pair).traces.entries()) differs ??= await compare(pair, t, inProcess(module, pair.service, `t${k}`));
    line(differs !== null, `the arguments of a read have both sides of ${good} (${domains(pair)({ k: "int", lo: -100, hi: 100 }).join(", ").slice(0, 200)})`);
  }
  // literals that give more sums than are tried
  const many = load(svc, comp(`n + ${Array.from({ length: 12 }, (_, i) => 3 ** i).join(" + ")} > 0`));
  let said = "";
  try { domains(many); } catch (e) { said = (e as Error).message; }
  line(/too many literals/.test(said), `a comparison whose sums are not all tried is an error: ${said || "none"}`);
}
// their traces are ones that viz run takes: they open with no used key, and an answer of a pure external given once is
// asked no second time, also where the value left the state between the two
{
  const L = "message Yes  message Late  protocol { initial I  I ? Ask -> W  W ! Yes -> E  W ! Late -> E }  request Ask -> Yes within 5ms else Late }";
  const n = "  var n: int[0..3] = 0\n", up = "if n < 3 { n = n + 1 }";
  for (const [what, svc, comp, seen] of [
    ["a key", `type Id = opaque\ncontract C { key fresh k: Id  message Ask  ${L}\nservice S { provides cli: C max 1  time { timer lag 0ms } }`, `component X for S {\n${n}  on cli[k]?Ask { ${up}  send cli[k]!Yes }\n}`, /"n":3/],
    ["an answer", "type V = opaque\ncontract C { message Ask(v: V)  message Yes  message No  protocol { initial I  I ? Ask -> W  W ! Yes -> I  W ! No -> I } }\nservice S { provides cli: C  external pure ok(v: V): bool }", `component X for S {\n${n}  on cli?Ask(v) { ${up}  if ok(v) { send cli!Yes } else { send cli!No } }\n}`, /"n":3/],
  ] as const) {
    const pair = load(svc, comp), module = await gen(svc, comp), t = traces(pair);
    let differs: string | null = null;
    for (const [k, x] of t.traces.entries()) differs ??= await compare(pair, x, inProcess(module, pair.service, `k${k}`));
    line(differs === null && t.complete && t.traces.some((x) => seen.test(x.target)), `${what} that the state holds no more: ${t.traces.length} traces, ${differs ?? "which viz run and the runtime take alike"}`);
  }
}
console.log("[the module beside the interpreter]");
{
  const search = (edit?: (code: string) => string, svc = SERVICE, comp = COMP): Beside => {
    let b: Beside | undefined;
    try { referenceTimed(svc, comp, { maxStates: 400, target: { kind: "none" }, module: (s, c) => (b = new Beside(s, c, edit)) }); } catch (e) { if (!b?.differs) throw e; }
    return b!;
  };
  const right = search();
  // -0 and 0 are two arguments of an external
  const zero = [SHAPES.fields[0].replace("provides cli: C", "provides cli: C  external ok(n: int[0..1]): bool"), "component X for S { var n: int[0..1] = 0  on cli?Ask { if ok(n) { n = 0 }  send cli!Yes(1, 2) } }"], arg = 'x.call("ok", [v["n"]])';
  let had = false;
  const same = search(undefined, zero[0], zero[1]), minus = search((c) => { had = c.includes(arg); return c.replace(arg, 'x.call("ok", [-v["n"]])'); }, zero[0], zero[1]);
  line(had && !same.differs && same.runs > 0 && /number -0/.test(minus.differs), `a module that asks an external about -0 for 0 differs: ${minus.differs.slice(0, 160)}`);
  // an enum's value may be named 'undefined': it is not the value of a module that returns none
  const none = ["type E = enum { undefined, b }\ncontract C { message Go  protocol { initial I  I ? Go -> I }  read N: E }\nservice S { provides cli: C }", "component X for S { read N = undefined  on cli?Go { } }"], of = 'checkRead(T0, "undefined", "the read \'N\'", "line 1")';
  const named = search(undefined, none[0], none[1]), lost = search((c) => { had = c.includes(of); return c.replace(of, "undefined"); }, none[0], none[1]);
  line(had && !named.differs && named.runs > 0 && lost.differs !== "", `a module whose read returns nothing, for the value 'undefined': ${lost.differs.slice(0, 160) || "passes"}`);
  line(!right.differs && right.runs > 200, right.differs || `they agree on ${right.runs} runs and reads`);
  for (const [what, from, to] of [
    ["a reply of another kind", 'x.send("cli", "No", []);\n      } else', 'x.send("cli", "Late", []);\n      } else'],
    ["a variable not written", 'v["busy"] = checkAssign(T0, false,', 'checkAssign(T0, false,'],
    ["a timer 1 ms later", "off: (8) as number", "off: (9) as number"],
    ["a timer not cancelled", 'x.cancel("T");', ""],
    ["an external called twice", 'x.call("ok", [a[0]])', '(x.call("ok", [a[0]]) && x.call("ok", [a[0]]))'],
    ["an external called with another argument", 'x.call("ok", [a[0]])', 'x.call("ok", [0])'],
    ["a read of another value", "<= ((1) as number)", "<= ((2) as number)"],
    ["a read that fails", '(T2, v["sum"], "the read \'Sum\'"', '(T1, v["sum"], "the read \'Sum\'"'],
  ]) {
    let there = 0;
    const b = search((c) => { there = c.split(from).length - 1; return c.replace(from, () => to); });
    line(there === 1 && b.differs !== "", `a module with ${what} ${there !== 1 ? `is not made: its text occurs ${there} times` : b.differs ? `differs: ${b.differs.slice(0, 160)}` : "passes"}`);
  }
}

// ---------------------------------------------------------------- the mutations

const RT = "runtime/index.ts" as const, DUR = "runtime/durable/index.ts" as const;
/** the block of `receiveIn` that refuses a used key, moved whole by two mutations */
const USED = `    // item 9, RR-K: an opening with a used key, which no peer of the model sends
    if (rr && this.opensUsed(inst, i, msg, key, rk)) {
      const ref: Refusal = { outcome: "rejected", code: "runtime.key_reuse" };
      this.refuseEarly(entity, inst, i, opts.id!, rk, h, ref, fresh);
      return { ...ref, events: [], sent: [] };
    }
`;
const MUTANTS: (Mutation & { gate: Gate | null })[] = [
  { gate: "senders", name: "the last field of a reply named 'from' is taken for the sender", file: RT, from: 'const fields = p.from && p.contract.msgDir.get(msg) === "?" ?', to: 'const fields = p.from && m.fields.at(-1)?.name === SENDER ?' },
  { gate: "reads", name: "the hook of a late response is called once the entry is done", file: RT, from: "tell.call(this.opts, entity, v, { outcome:", to: "this.holds.delete(entity); tell.call(this.opts, entity, v, { outcome:" },
  { gate: null, name: "none", file: RT, from: "const keep = this.opts.retention;", to: "const keep = this.opts.retention;" },
  { gate: "exchange", name: "no record is looked up", file: RT, from: "const again = was && this.recorded(was, i, opts.id!, rk, h, fresh);", to: "const again = null as Delivery | null;" },
  { gate: "exchange", name: "a request that waits is not said to", file: RT, from: "{ outcome: \"pending\", ...none };", to: "{ outcome: \"replayed\", ...none };" },
  { gate: "exchange", name: "a reply is sent as a message too", file: RT, from: "answered.push(this.answer(entity, inst, j, e)); else emit(j, e.key);", to: "answered.push(this.answer(entity, inst, j, e)); emit(j, e.key);" },
  { gate: "exchange", name: "the reply is not written on the record", file: RT, from: "saved(x).reply = { message:", to: "({ ...x } as Exchange).reply = { message:" },
  { gate: "exchange", name: "the request stays pending after its reply", file: RT, from: "    inst.rr!.pend.delete(qk);\n", to: "" },
  { gate: "exchange", name: "the records are not exported", file: RT, from: "...(i.rr ? { rr: exchangesData(i.rr) } : {}), ", to: "" },
  { gate: "exchange", name: "the records are not restored", file: RT, from: "    ...(x.rr ? { rr: exchangesOf(x.rr) } : {}),\n", to: "" },
  { gate: "exchange", name: "a request out of the protocol is its client's last message, so the pending one's record may be dropped", file: RT, from: "    if (to === undefined) return;\n    const last", to: "    if (to === undefined) { if (conv) conv.last = { m: m.m, a: [...m.a], id: m.id! }; return; }\n    const last" },
  { gate: "exchange", name: "a record outlives its id", file: RT, from: ".has(k.slice(k.indexOf(\"|\") + 1))) { inst.rr.x.delete(k);", to: ".has(k.slice(k.indexOf(\"|\") + 1))) { void 0;" },
  { gate: "exchange", name: "a request without an id is taken", file: RT, from: "if (rr && typeof opts.id !== \"string\") throw", to: "if (false) throw" },
  { gate: "edges", name: "the fields of a reply are swapped", file: RT, from: "[f.name, values[k] as Value]", to: "[f.name, values[fields.length - 1 - k] as Value]" },
  { gate: "conforms", name: "the comparison, the fields of a reply swapped", file: RT, from: "[f.name, values[k] as Value]", to: "[f.name, values[fields.length - 1 - k] as Value]" },
  { gate: "conforms", name: "the comparison, a reply with no values", file: RT, from: "[f.name, values[k] as Value]", to: "[f.name, null as Value]" },
  { gate: "edges", name: "the host has the record's own reply", file: RT, from: "reply: structuredClone(x.reply), ...none", to: "reply: x.reply, ...none" },
  { gate: "edges", name: "the request's reply is the step's first", file: RT, from: "answered.find((x) => x.port === act.port && x.request === att.request!.id)", to: "answered[0]" },
  { gate: "edges", name: "a step gives one reply", file: RT, from: "{ replies: answered } : {})", to: "{ replies: answered.slice(0, 1) } : {})" },
  { gate: "edges", name: "the ports share their ids", file: "runtime/frontend.ts", from: "=> `${port}|${id}`;", to: "=> `${port * 0}|${id}`;" },
  { gate: "edges", name: "a request refused for its timeline's window is not on record", file: RT, from: "this.refuseEarly(entity, inst, i, opts.id!, rk, h, { outcome: \"rejected\", reason: \"window\" }, fresh);", to: "void rk;" },
  { gate: "edges", name: "a late request is on record with another reason", file: RT, from: "act.late ? \"late\" as const : win", to: "act.late ? \"window\" as const : win" },
  { gate: "edges", name: "every rejection is a deviation", file: RT, from: "if (ref.reason === \"protocol\") this.deviation(", to: "if (ref.outcome === \"rejected\") this.deviation(" },
  { gate: "edges", name: "a read has no key of its instance", file: RT, from: "read!(s.v, read, vals, s.ik)", to: "read!(s.v, read, vals, undefined)" },
  { gate: "edges", name: "an id ends at its last '|'", file: RT, from: "has(k.slice(k.indexOf(\"|\") + 1))) { inst.rr", to: "has(k.slice(k.lastIndexOf(\"|\") + 1))) { inst.rr" },
  { gate: "edges", name: "the event of a request at the end of the dates has no sender", file: RT, from: "values: [...values, ...(p.from ? [opts.sender!] : [])] as Value[]", to: "values: [...values] as Value[]" },
  { gate: "edges", name: "a step reports no late reply", file: RT, from: "if (now - x.h > x.b && !inst.late", to: "if (!x.property.endsWith(\".answered\") && now - x.h > x.b && !inst.late" },
  { gate: "edges", name: "a tick reports no late reply", file: RT, from: "this.sem.alarms(s).filter((x) => now - x.h > x.b).map(", to: "this.sem.alarms(s).filter((x) => !x.property.endsWith(\".answered\") && now - x.h > x.b).map(" },
  { gate: "edges", name: "an entry going on is asked for before 'allow'", file: RT, from: "    if (!this.sem.allowed(p, ev, [sender!])) throw", to: "    this.exclusive(entity, entry, () => 0);\n    if (!this.sem.allowed(p, ev, [sender!])) throw" },
  { gate: "edges", name: "without request clauses, nobody is asked for a name that allow does not list", file: "run/step.ts", from: "return !!by && (by === \"any\"", to: "return (!by && !p.contract.requests) || !!by && (by === \"any\"" },
  { gate: "edges", name: "a read of an entity with no state has the key of its name, not the host's", file: RT, from: "const s = inst ? inst.state : this.initial(entity);", to: "const s = inst ? inst.state : (this.sem.initial(this.sem.opts.per ? { key: Runtime.instanceKey(entity) } : {}) as { state: State }).state;" },
  { gate: "edges", name: "the window of a timeline is asked in the initial state alone", file: RT, from: "if (!t.win || o < BigInt(t.win.lo) || o > BigInt(t.win.hi)) {", to: "if ((!rr || inst.state.mv[i] === p.contract.initial) && (!t.win || o < BigInt(t.win.lo) || o > BigInt(t.win.hi))) {" },
  { gate: "inputs", name: "a list with a hole is a list of values", file: RT, from: "    return fields.map((_, k) => {\n      const v = values[k];\n", to: "    return values.map((v, k) => {\n" },
  { gate: "inputs", name: "the values of a message are those that the list's iterator gives", file: RT, from: "    return fields.map((_, k) => {\n      const v = values[k];\n", to: "    return Array.from(values, (v, k) => {\n" },
  { gate: "stored", name: "the messages of a unit are those that the list's iterator gives", file: DUR, from: "    msgs = Array.from({ length: msgs.length }, (_, k) => ({ msg: msgs[k].msg, values: msgs[k].values, id: msgs[k].id, ...sentOf(msgs[k]) }));\n", to: "" },
  { gate: "inputs", name: "nobody is asked for a name that allow does not list", file: "run/step.ts", from: "return !!by && (by === \"any\"", to: "return !by || (by === \"any\"" },
  { gate: "inputs", name: "a reply's name has a bound at the end of the dates", file: RT, from: "if (!cl || !clause) return null;\n    const { within } = clause,", to: "if (!cl) return null;\n    const { within } = clause!," },
  { gate: "inputs", name: "an id is any value", file: RT, from: "if (rr && typeof opts.id !== \"string\") throw", to: "if (rr && opts.id === undefined) throw" },
  { gate: "inputs", name: "the values are any value", file: RT, from: "if (!Array.isArray(values)) throw new BadMessage(", to: "if (false) throw new BadMessage(" },
  { gate: "inputs", name: "a key is any text", file: RT, from: "(typeof opts.key !== \"string\" || !opts.key.startsWith(\"#\"))", to: "(typeof opts.key !== \"string\")" },
  { gate: "inputs", name: "the sender is asked after the instance is made", file: RT, from: "    if (p?.from) {\n      this.message(", to: "    if (p?.from) this.instance(entity);\n    if (p?.from) {\n      this.message(" },
  { gate: "walks", name: "random clients: nobody is asked for a name that allow does not list", file: "run/step.ts", from: "return !!by && (by === \"any\"", to: "return !by || (by === \"any\"" },
  { gate: "deviations", name: "the content is not compared", file: RT, from: "if (x.h !== h) {", to: "if (false) {" },
  { gate: "deviations", name: "the conversation is not part of the content", file: RT, from: "(v === 0 ? 0 : v)), rk]) : \"\";", to: "(v === 0 ? 0 : v))]) : \"\";" },
  { gate: "deviations", name: "-0 and 0 are two contents", file: RT, from: "JSON.stringify([msg, vals.map((v) => (v === 0 ? 0 : v)), rk])", to: "JSON.stringify([msg, vals.map((v) => (Object.is(v, -0) ? \"-0\" : v)), rk])" },
  { gate: "deviations", name: "an id used again is reported each time", file: RT, from: "        x.reused = true;\n", to: "" },
  { gate: "deviations", name: "an id used again is not reported", file: RT, from: "this.deviation(fresh, i, x.k, id, \"id_reuse\",", to: "(() => {})(); void ((..._a: unknown[]) => {})(fresh, i, x.k, id, \"id_reuse\"," },
  { gate: "deviations", name: "a request out of the protocol is not reported", file: RT, from: "if (ref.reason === \"protocol\") this.deviation(", to: "if (false) this.deviation(" },
  { gate: "deviations", name: "a refusal is not on record", file: RT, from: "(inst.rr ??= noExchanges()).x.set(exchangeKey(i, id), { k, h, ref });", to: "inst.rr ??= noExchanges();" },
  { gate: "deviations", name: "the client's state does not follow its requests", file: RT, from: "    if (conv) { conv.ev = to; conv.last = last; } else { s.ev[i] = to; s.last[i] = last; }\n", to: "    void last;\n" },
  { gate: "deviations", name: "the occurrence of a reused id is absorbed by any record", file: RT, from: "kind === \"id_reuse\" ? !!x.reused :", to: "kind === \"id_reuse\" ? true :" },
  { gate: "deviations", name: "the occurrence of a refusal is absorbed by any record", file: RT, from: ": x.ref?.reason === \"protocol\");", to: ": !x.ref);" },
  { gate: "freshKeys", name: "an opening with a used key is taken", file: RT, from: "if (rr && this.opensUsed(", to: "if (false && this.opensUsed(" },
  { gate: "freshKeys", name: "every key is asked, not the fresh ones alone", file: RT, from: "if (!c.key?.fresh || !c.trans", to: "if (!c.trans" },
  { gate: "freshKeys", name: "an open conversation's request is taken for an opening", file: RT, from: " || inst.state.cv![i].some((x) => x.k === key && x.o === 1)) return false;", to: ") return false;" },
  { gate: "freshKeys", name: "the used keys of the state are not asked", file: RT, from: "return this.sem.usedKey(inst.state, i, key) || (", to: "return (" },
  { gate: "freshKeys", name: "the records are not asked for a used key", file: RT, from: " || (!!inst.rr && wasTaken(inst.rr, i, rk));", to: ";" },
  { gate: "freshKeys", name: "the refusal of a used key is not on record", file: RT, from: "      this.refuseEarly(entity, inst, i, opts.id!, rk, h, ref, fresh);\n", to: "" },
  { gate: "freshKeys", name: "a used key is not reported", file: RT, from: "if (ref.code) this.deviation(", to: "if (false) this.deviation(" },
  { gate: "freshPlaces", name: "the occurrence of a used key is absorbed by any refusal", file: RT, from: "kind === \"key_reuse\" ? !!x.ref?.code : ", to: "kind === \"key_reuse\" ? !!x.ref : " },
  { gate: "freshKeys", name: "the occurrence of a used key is absorbed by no refusal of one", file: RT, from: "kind === \"key_reuse\" ? !!x.ref?.code : ", to: "kind === \"key_reuse\" ? x.ref?.reason === \"protocol\" : " },
  { gate: "freshPlaces", name: "a key used on one port, in the state, is used on every port", file: "run/step.ts", from: "return !!s.uk && s.uk[i].includes(k!);", to: "return !!s.uk && s.uk.some((ks) => ks.includes(k!));" },
  { gate: "freshPlaces", name: "a key used on one port, on record, is used on every port", file: "runtime/frontend.ts", from: "return e.taken.has(`${port}|${k}`);", to: "return [...e.taken].some((t) => t.slice(t.indexOf(\"|\") + 1) === String(k));" },
  { gate: "freshPlaces", name: "a request that opens nothing is asked for its key", file: RT, from: "!c.key?.fresh || !c.trans.get(c.initial)!.has(`?${msg}`) || ", to: "!c.key?.fresh || " },
  { gate: "freshPlaces", name: "the refusals of a used key are not bounded by the retention", file: RT, from: "    this.refuse(inst, i, id, k, h, ref, fresh);\n    this.prune(inst, entity);\n", to: "    this.refuse(inst, i, id, k, h, ref, fresh);\n" },
  { gate: "freshPlaces", name: "a used key is asked after the windows", file: RT, from: USED, to: "", also: [["      if (outside) times = { late: true }; else lines = { lines: offs };\n    }\n", `      if (outside) times = { late: true }; else lines = { lines: offs };\n    }\n${USED}`]] },
  { gate: "freshPlaces", name: "a used key is asked before the dates", file: RT, from: USED, to: "", also: [["    // F5b: a message outside the ranges of the date clocks is refused before anything is recorded", `${USED}    // F5b: a message outside the ranges of the date clocks is refused before anything is recorded`]] },
  { gate: "freshKeys", name: "a record whose id came again as another request remembers no key", file: "runtime/frontend.ts", from: "(x.ref ? []", to: "(x.ref || x.reused ? []" },
  { gate: "freshPlaces", name: "an opening with a used key observes no counters", file: RT, from: "    this.observeLines(inst, reading, fresh);\n    if (rec)", to: "    if (!rr || !this.opensUsed(inst, i, msg, kind === \"keyed\" ? opts.key : inst.state.ik, rk)) this.observeLines(inst, reading, fresh);\n    if (rec)" },
  { gate: "freshPlaces", name: "an opening with a used key observes no clock", file: RT, from: "    if (this.sem.timed) this.observeClock(inst, now, out, fresh);\n    if (!out && rr)", to: "    if (this.sem.timed && (out || !rr || !this.opensUsed(inst, i, msg, key, rk))) this.observeClock(inst, now, out, fresh);\n    if (!out && rr)" },
  { gate: "freshKeys", name: "a key taken after the first question is not remembered", file: RT, from: "      rr.taken?.add(`${i}|${k}`);\n", to: "" },
  { gate: "freshKeys", name: "a key is remembered after its records left", file: RT, from: "{ inst.rr.x.delete(k); delete inst.rr.taken; }", to: "inst.rr.x.delete(k);" },
  { gate: "walks", name: "a refused opening uses its key", file: "runtime/frontend.ts", from: "(x.ref ? [] : [", to: "(false ? [] : [" },
  { gate: "twoSenders", name: "the sender is not part of the content", file: RT, from: "const h = rr ? JSON.stringify([msg, vals.map(", to: "const h = rr ? JSON.stringify([msg, vals.slice(0, p.from ? -1 : undefined).map(" },
  { gate: "rangeEnd", name: "RR-H is not checked", file: RT, from: "if (!out && rr) out = this.pastEnd(", to: "if (false) out = this.pastEnd(" },
  { gate: "rangeEnd", name: "a request due at the end is taken", file: RT, from: "if (now + within < end) {", to: "if (now + within <= end) {" },
  { gate: "rangeEnd", name: "a request due 1 ms before the end is refused", file: RT, from: "if (now + within < end) {", to: "if (now + within < end - 1) {" },
  { gate: "rangeEnd", name: "the bound of another request", file: RT, from: "p.contract.requests!.find((r) => r.msg === msg);", to: "p.contract.requests!.at(-1);" },
  { gate: "rangeEnd", name: "each refusal is reported", file: RT, from: "if (!rr.end.includes(name)) {", to: "if (true) {" },
  { gate: "rangeEnd", name: "a stretch that never ends", file: RT, from: "{ if (inst.rr) inst.rr.end = inst.rr.end.filter((x) => x !== name); return null; }", to: "return null;" },
  { gate: "rangeEnd", name: "A9 is not absorbed by its count", file: RT, from: "/^A[2359]\\|/", to: "/^A[235]\\|/" },
  { gate: "senders", name: "the sender is not asked of a message", file: RT, from: "    if (p?.from) {\n      this.message(port, msg, values);\n      this.sender(entity, \"receive\", p, `?${msg}`, opts.sender);", to: "    if (p?.from) {\n      this.message(port, msg, values);" },
  { gate: "senders", name: "the sender is not asked of a read", file: RT, from: "if (p.from) this.sender(entity, \"read\", p, `@${read}`, opts.sender);", to: "if (p.from) void 0;" },
  { gate: "senders", name: "allow is not checked", file: RT, from: "if (!this.sem.allowed(p, ev, [sender!])) throw", to: "if (false) throw" },
  { gate: "senders", name: "allow is checked for another event of the port", file: RT, from: "this.sem.allowed(p, ev, [sender!])", to: "this.sem.allowed(p, ev[0] === \"@\" ? \"@Sum\" : ev, [sender!])" },
  { gate: "senders", name: "a value outside the sender's type is not reported", file: RT, from: "this.found(fresh, text, null); throw new Error(text);", to: "throw new Error(text);" },
  { gate: "senders", name: "the instance is looked up before the sender", file: RT, from: "    if (p?.from) {\n      this.message(", to: "    this.instances.get(entity);\n    if (p?.from) {\n      this.message(" },
  { gate: "senders", name: "a sender is taken on a port without senders", file: RT, from: "} else if (opts.sender !== undefined) this.noSenders(port);", to: "}" },
  { gate: "reads", name: "a read during a step", file: RT, from: "return this.exclusive(entity, \"read\", () => {", to: "return ((_e: string, _w: string, f: () => Value) => f())(entity, \"read\", () => {" },
  { gate: "reads", name: "a read makes the instance", file: RT, from: "const inst = this.instances.get(entity);\n      const s = inst ? inst.state : this.initial(entity);", to: "const inst = this.instance(entity, []);\n      const s = inst.state;" },
  { gate: "reads", name: "what the check of a value throws is no BadMessage", file: RT, from: "throw new BadMessage(describeThrown(e)); }\n    });", to: "throw e; }\n    });" },
  { gate: "reads", name: "a read's arguments are not checked", file: RT, from: "this.wireValues(read, r.params, args).map(", to: "(args as Value[]).map(" },
  { gate: "walks", name: "a record is found by the id's conversation alone", file: RT, from: "if (x.reply) return { outcome: \"replayed\", reply: structuredClone(x.reply), ...none };", to: "if (x.reply) return { outcome: \"replayed\", reply: structuredClone([...inst.rr!.x.values()].filter((y) => y.reply).at(-1)!.reply!), ...none };" },
  { gate: "refusals", name: "the runtime takes a component that is the client", file: RT, from: "if (fp) throw new RuntimeErr(`port '${fp.name}' requires", to: "if (false) throw new RuntimeErr(`port '${fp!.name}' requires" },
  { gate: "refusals", name: "the adapters take a port that has senders alone", file: "lang/typecheck.ts", from: "p.contract.requests || p.contract.reads || p.from) ?? null", to: "p.contract.requests || p.contract.reads) ?? null" },
  { gate: "refusals", name: "serveHttp takes the request clauses", file: "runtime/http.ts", from: "  refusePairs(generated.service);\n", to: "" },
  { gate: "refusals", name: "the durable runtime takes the forms", file: "runtime/durable/index.ts", from: "    refuseClauses(generated.service, this.logs !== undefined);\n", to: "" },
  { gate: "stored", name: "a durable read without the check of the store (the fence)", file: DUR, from: "      this.checkX(x, D);\n      none = D.state === null;", to: "      none = D.state === null;" },
  { gate: "stored", name: "a durable read during a step", file: DUR, from: "    const release = this.enter(x);\n    let none = true;", to: "    const release = () => {};\n    let none = true;" },
  { gate: "stored", name: "a durable read that makes the instance owed", file: DUR, from: "      const D = asked(() => this.store.read(x));\n      none = false; // (a breach that the check finds is kept)\n", to: "      const { D } = this.readFor(x);\n      none = false;\n" },
  { gate: "stored", name: "a durable read that the store cannot answer stays in memory", file: DUR, from: "    const release = this.enter(x);\n    let none = true;", to: "    const release = this.enter(x);\n    let none = false;" },
  { gate: "stored", name: "a breach that a durable read finds is forgotten", file: DUR, from: "      none = false; // (a breach that the check finds is kept)\n", to: "" },
  { gate: "stored", name: "an onBreach that throws hides the breach of a sender", file: DUR, from: "this.guard({ first: null, x }, () => this.opts.onBreach?.(x, own.breach));", to: "this.opts.onBreach?.(x, own.breach);" },
  { gate: "stored", name: "a durable read that the store cannot answer drops what the run knows of the instance", file: DUR, from: "if (none && !known) this", to: "if (none) this" },
  { gate: "stored", name: "the error of an onBreach that throws at a sender is lost", file: DUR, from: "this.guard({ first: null, x }, () => this.opts.onBreach?.(x, own.breach));", to: "try { this.opts.onBreach?.(x, own.breach); } catch { /* lost */ }" },
  { gate: "stored", name: "a durable read of no instance stays in memory", file: DUR, from: "if (none && !known) this.mems.delete(x);", to: "" },
  { gate: "stored", name: "the version of a durable read is of the run", file: DUR, from: "version: D.state?.v ?? 0 };", to: "version: this.inner.version(x) };" },
  { gate: "stored", name: "a durable read's sender is not checked before the store", file: DUR, from: "    yield* this.authorizeSteps(x, port, read, sender);\n", to: "" },
  { gate: "stored", name: "a message's sender is not checked before the store", file: DUR, from: "    yield* this.admitSteps(x, port, [{ msg, values }], o.sender, o.key);\n    const ids", to: "    const ids" },
  { gate: "stored", name: "a unit's senders are not checked before the store", file: DUR, from: "    yield* this.admitSteps(x, port, msgs, o.sender, o.key);\n", to: "" },
  { gate: "stored", name: "the first message's sender alone is checked", file: DUR, from: "for (const m of msgs) yield* this.authorizeSteps(", to: "for (const m of msgs.slice(0, 1)) yield* this.authorizeSteps(" },
  { gate: "stored", name: "the sender is checked before the message's form", file: DUR, from: "    for (const m of msgs) this.inner.message(port, m.msg, m.values);\n", to: "" },
  { gate: "stored", name: "the breach of a sender is told to no one", file: DUR, from: "if (own.breach.length) this.guard({ first: null, x }", to: "if (false) this.guard({ first: null, x }" },
  { gate: "stored", name: "a sender asked about in a step takes the step's reports", file: DUR, from: "finally { if (going) this.cap.set(x, going); else this.cap.delete(x); }", to: "finally { this.cap.delete(x); }" },
  { gate: "stored", name: "the sender of a durable message is lost", file: DUR, from: "...(o.key !== undefined ? { key: o.key } : {}), ...(o.sender !== undefined ? { sender: o.sender } : {}), ...sentOf(o) }))],", to: "...(o.key !== undefined ? { key: o.key } : {}), ...sentOf(o) }))]," },
];
console.log("[the mutations: each must fail its gate]");
let run = 0;
await eachMutant(MUTANTS, async (x, _check, loadFile) => {
  const m = x as (typeof MUTANTS)[number];
  // the adapters' files are loaded for their gate alone
  const adapters = m.gate === null || m.gate === "refusals" || m.gate === "stored";
  const all = gates((await loadFile(RT)) as Rt, (adapters ? await loadFile("runtime/http-store.ts") : http) as typeof HttpT, (adapters ? await loadFile("runtime/durable/index.ts") : durable) as typeof DurableT, 60);
  const bad = async (g: Gate): Promise<string | null> => { try { await all[g](); return null; } catch (e) { return (e as Error).message; } };
  run++;
  if (m.gate === null) {
    const fails: string[] = [];
    for (const g of Object.keys(all) as Gate[]) { const b = await bad(g); if (b !== null) fails.push(`${g}: ${b}`); }
    line(!fails.length, `the control, a copy with no mutation, ${fails.length ? `fails ${fails.join("; ").slice(0, 400)}` : "passes every gate"}`);
    return;
  }
  const b = await bad(m.gate);
  line(b !== null, `the mutation '${m.name}' ${b !== null ? "fails" : "passes"} the gate ${m.gate}${b ? `: ${b.slice(0, 150)}` : ""}`);
}, true, false);
line(run === MUTANTS.length, `${run} copies played`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
