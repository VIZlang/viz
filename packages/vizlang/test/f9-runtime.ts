// F9' in the runtime (docs/design/f9-redelivery-proof.md, section 9), row by row: each script plays the broker and its adapter by hand, against the
// answers, the events, the breaches and the names on the answers to the broker that the section gives. On seven hosts: the runtime in process; the same,
// stored and read again after each move; `serveHttp` and `serveDurable` over HTTP; `serveDurable` started again from its store after each move; and the
// two adapters with `authenticate`, whose requests ../src/runtime/http-frontend.ts checks and answers.
//   tsx test/f9-runtime.ts [part of a script's name]
//   tsx test/f9-runtime.ts --mutations [name]      each on every host, until one finds it
// The walks of a broker against the model's states are those of durable-l0.ts, peer-worlds.ts and honest-peers.ts.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { DurableRuntime } from "../src/runtime/durable/index.js";
import { serveDurable, serveHttp } from "../src/runtime/http.js";
import { type InstanceData, type Outbound, Runtime } from "../src/runtime/index.js";
import { type Mutation, eachMutant } from "./mutant.js";

const MUTATE = process.argv[2] === "--mutations", ONLY = process.argv[MUTATE ? 3 : 2];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-f9rt-"));

// ---- the programs

const program = (o: { faults: string; max?: number; props?: string; back?: string; /** where the `Ack` leads, and the component waits 1 s at most (`late`) */ fin?: string; dedup?: boolean; /** the component waits 1 s at most in `back` */ late?: true; /** the component sends a More before its Ack */ more?: true; /** the queues keep no order */ loose?: true }) => ({
  svc: `type K = opaque
type B = opaque
contract Deliver { key m: K  message Job(b: B)  message Ack  message Nack${o.late ? "  message Late" : ""}${o.more ? "  message More" : ""}  queue 2${o.loose ? "  order none" : ""}  protocol { initial R  R ? Job -> W${o.more ? "  W ! More -> W" : ""}  W ! Ack -> ${o.fin ?? "D"}  W ! Nack -> ${o.back ?? "R"}${o.back ? `  ${o.back} ? Job -> W` : ""}${o.late ? `  ${o.fin ?? o.back} after 1s ? Late -> G` : ""} } }
contract Ctl { message Go(m: K)  message Ok  protocol { initial I  I ? Go -> A  A ! Ok -> I } }
service S { provides jobs: Deliver${o.dedup ? " dedup" : ""} max ${o.max ?? 2}  provides ctl: Ctl  external ack(m: K): bool  external nack(m: K): bool
  faults { ${o.faults} }
  ${o.late ? "time { timer lag 50ms }" : ""}
  ${o.props ?? ""} }`,
  comp: `component C for S {
  on jobs[m]?Job(b) { if ack(m) { ${o.more ? "send jobs[m]!More " : ""}send jobs[m]!Ack } else { if nack(m) { send jobs[m]!Nack } } }
${o.late ? "  on jobs[m]?Late { }\n" : ""}  on ctl?Go(m) { if ack(m) { send jobs[m]!Ack } else { send jobs[m]!Nack } send ctl!Ok }
}`,
});
type Program = Parameters<typeof program>[0];
const made = new Map<string, unknown>();
async function generated(p: Program): Promise<never> {
  const name = JSON.stringify(p);
  if (!made.has(name)) { const x = program(p); made.set(name, await loadGenerated(load(x.svc, x.comp), tmp, `p${made.size}`)); }
  return made.get(name) as never;
}

// ---- the hosts

type How = "taken" | "unknown" | "lost";
interface Got { status?: number; outcome: string; reason?: string; replayed?: boolean; violated?: string[]; inferred?: unknown; places?: string; events: string[] }
interface Answer { id: string; msg: string; key?: string; of?: string; enq?: string; nth?: string; stale?: string; places?: string }
interface Named { peer?: true; n?: number; key?: string; b?: string; enq?: string; reason?: string; msg?: string }
interface Host {
  /** the delivery `n` of the message `id` ("": without one) */
  send(id: string, o?: Named): Promise<Got>;
  report(id: string, o?: Named): Promise<Got>;
  /** the component answers later */
  go(key?: string): Promise<void>;
  /** the answers to the broker that have not settled, in order */
  answers: Answer[];
  settle(how?: How): Promise<void>;
  /** over HTTP: the first answer gets no reply, and the runtime sends it again */
  cut?(): Promise<void>;
  places(): Promise<string>;
  breaches: string[];
  violations: string[];
  /** the notices of the runtime about its broker */
  notices: string[];
  /** over HTTP, where a request may be answered from the record of its id */
  http?: true;
  /** the run starts again after each move */
  starts?: true;
  /** it takes requests with the fencing headers of a VIZ peer (`Named.peer`) */
  fences?: true;
  /** `serveDurable` only: a unit of one message */
  unit?(): Promise<number>;
  /** in process only: the stored instance, and one put in its place */
  data?(): InstanceData;
  put?(d: InstanceData): void;
  /** in process only: the contract timeout of the component, which waits (`late`) */
  expire?(): Promise<void>;
  close(): Promise<void>;
}
/** what the component's next steps do. (The hosts play a script one after the other: they share it) */
let next: "ack" | "nack" | "later" = "ack";
const externals = { ack: () => next === "ack", nack: () => next === "nack" };
const eventText = (e: { port: string; dir: string; msg: string }) => `${e.port}${e.dir}${e.msg}`;
const heads = (p?: { places: number; at: number }) => p && `${p.places}; at=${p.at}`;

/** the runtime under test: ours, or the copy that a mutation is in (its adapters, and not only its steps) */
interface Under { Runtime: typeof Runtime; DurableRuntime: typeof DurableRuntime; MemoryStore: typeof MemoryStore; serveHttp: typeof serveHttp; serveDurable: typeof serveDurable }
const OURS: Under = { Runtime, DurableRuntime, MemoryStore, serveHttp, serveDurable };

const ABOUT = /: (message_not_run|message_run_as_copy|dead_letter_after_ack|dead_letter_again): /;
async function inProcess({ Runtime: R }: Under, p: Program, stored: boolean): Promise<Host> {
  const notices: string[] = [], onNotice = (text: string) => { if (ABOUT.test(text)) notices.push(text); };
  const gen = await generated(p), breaches: string[] = [], violations: string[] = [], answers: Answer[] = [];
  let clock = 1000;
  const opts = {
    ...(p.late ? { clock: () => clock, schedule: () => {} } : {}), externals, onNotice, onBreach: (_e: string, b: string[]) => { breaches.push(...b); }, onViolation: (_e: string, v: { property?: string }) => { violations.push(v.property ?? "?"); },
    output: (o: Outbound) => {
      went.set(o.ref ?? o.id, o.msg);
      if (o.port === "jobs") answers.push({ id: o.ref ?? o.id, msg: o.msg, key: o.key as string, of: o.answers?.id, enq: o.answers?.enqueued, nth: o.answers && String(o.answers.delivery), stale: o.answers && String(o.answers.stale), places: heads(o.places) });
      else done.push(o.ref ?? o.id);
    },
  };
  const done: string[] = [], went = new Map<string, string>();
  let rt = new R(gen, opts as never);
  /** what goes out is read by its place in the state's queue: after each move the queue has the ids in flight, and the messages sent with them */
  const alike = () => {
    const d = rt.exportInstance("e"), ids = new Map(d?.inflight ?? []);
    for (const c of d?.state.cv![0] ?? []) {
      const at = ids.get(`0|${JSON.stringify(c.k)}`) ?? [], text = at.map((id) => went.get(id));
      if (JSON.stringify(text) !== JSON.stringify(c.co.map((m) => m.m))) throw new Error(`the state's queue is ${c.co.map((m) => m.m).join() || "empty"}, and in flight is ${text.join() || "nothing"}`);
    }
  };
  const again = () => {
    for (const id of done.splice(0)) rt.settle("e", "ctl", id);
    alike();
    if (!stored) return;
    const d = JSON.parse(JSON.stringify(rt.exportInstance("e")));
    rt = new R(gen, opts as never);
    rt.importInstance("e", d);
  };
  const ask = async (f: () => { outcome: string; reason?: string; replayed?: true; violated?: string[]; inferred?: unknown; places?: { places: number; at: number }; events: { port: string; dir: string; msg: string }[] }): Promise<Got> => {
    let d: ReturnType<typeof f>;
    try { d = f(); } catch (e) { if ((e as Error).name === "BadMessage" || e instanceof TypeError || /BadMessage/.test(String((e as Error).constructor.name))) return { outcome: "bad", events: [] }; throw e; }
    again();
    return { outcome: d.outcome, ...(d.reason ? { reason: d.reason } : {}), ...(d.replayed ? { replayed: true } : {}), ...(d.violated ? { violated: d.violated } : {}), ...(d.inferred ? { inferred: d.inferred } : {}), places: heads(d.places), events: d.events.map(eventText) };
  };
  return {
    answers, breaches, violations, notices,
    send: (id, o = {}) => ask(() => rt.receive("e", "jobs", o.msg ?? "Job", [o.b ?? "#b"], { ...(id ? { id } : {}), key: o.key ?? "#k", ...(o.n !== undefined ? { delivery: o.n } : {}), ...(o.enq ? { enqueued: o.enq } : {}) }) as never),
    report: (id, o = {}) => ask(() => rt.deadLetter("e", "jobs", o.msg ?? "Job", [o.b ?? "#b"], { ...(id ? { id } : {}), key: o.key ?? "#k", ...(o.n !== undefined ? { delivery: o.n } : {}), ...(o.enq ? { enqueued: o.enq } : {}), ...(o.reason ? { reason: o.reason } : {}) } as never) as never),
    async go(key = "#k") { rt.receive("e", "ctl", "Go", [key], {}); again(); },
    async settle(how = "taken") { const a = answers.shift(); if (!a) throw new Error("no answer to settle"); rt.settle("e", "jobs", a.id, how as never); again(); },
    async places() { const x = rt.places("e", "jobs"); return `${x.places}; at=${x.at}`; },
    data: () => JSON.parse(JSON.stringify(rt.exportInstance("e"))),
    put(d) { rt = new R(gen, opts as never); rt.importInstance("e", d); },
    async expire() {
      clock += 1000;
      const t = rt.exportInstance("e")!.due.map(([, x]) => x).find((x) => "msg" in x && x.msg === "Late") as { port: string; msg: string; generation: number; key?: string }, got = rt.timeout("e", t.port, t.msg, t.generation, t.key).outcome;
      if (got !== "received") throw new Error(`the timeout is ${got}`);
      again();
    },
    async close() {},
  };
}

/** what the runtime last gave for a delivery or a report */
let last: { events: unknown[]; inferred?: unknown } = { events: [] };
const watched = ({ Runtime: R }: Under): void => {
  const P = R.prototype as unknown as Record<string, (...a: unknown[]) => typeof last>;
  for (const m of ["receive", "deadLetter"]) { const f = P[m]; P[m] = function (...a) { return (last = f.apply(this, a)); }; }
};
watched(OURS);

async function overHttp(U: Under, p: Program, kind: "http" | "durable" | "restarted", asks = false): Promise<Host> {
  const gen = await generated(p), breaches: string[] = [], violations: string[] = [], notices: string[] = [];
  /** `res`: the request that waits for the broker's word; undefined, the runtime that made it is gone */
  const answers: (Answer & { res?: http.ServerResponse })[] = [];
  /** how many answers of each key the runtime owes the broker: of a queue it sends the first, and the next one once that has settled */
  const due = new Map<string, number>();
  const owe = (key: string, n: number) => { due.set(key, (due.get(key) ?? 0) + n); };
  const arrived = () => wait(() => [...due].every(([k, n]) => !n || answers.find((a) => a.key === k)?.res), "the answers to reach the broker");
  const peer = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const h = req.headers, one = (n: string) => h[n] as string | undefined, msg = req.url!.split("/").pop()!;
      if (req.url!.includes("/ctl/")) { res.writeHead(200).end(); return; }
      // (a run that starts again hands over what it does not know to be settled; this broker's connection to the old one is gone)
      const was = answers.findIndex((a) => a.id === one("message-id"));
      if (was >= 0) answers[was].res = res;
      else answers.push({ id: one("message-id")!, msg, key: one("conversation-key"), of: one("answers-id"), enq: one("answers-enqueue"), nth: one("answers-delivery"), stale: one("answers-stale"), places: one("places"), res });
    });
  });
  await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(peer.address() as AddressInfo).port}`, peers = { jobs: base, ctl: base };
  let asked = 0, posts = 0;
  const ids = new Set<string>();
  // (`serveDurable` has it among its options, which are one object; `serveHttp` among those of the adapter, its last)
  const auth = asks ? { authenticate: () => { asked++; return "broker"; } } : {};
  const hooks = { externals,
    // (a run that ends before it could note that it told one tells it again)
    onBreach: (_e: string, b: string[]) => { breaches.push(...b.filter((x) => !breaches.includes(x) && !OTHER.test(x))); }, onViolation: (_e: string, v: { property?: string }, _d: unknown, id?: string) => { if (id === undefined || !ids.has(id)) violations.push(v.property ?? "?"); if (id !== undefined) ids.add(id); }, onNotice: (text: string) => { if (ABOUT.test(text) && !notices.includes(text)) notices.push(text); }, onLost: () => {} };
  // (a run that starts again may hand over its reply on `ctl` once more, which is no broker's port: it counts that as a copy)
  const OTHER = /^the unit U:\d+:ctl:/, store = new U.MemoryStore();
  let generation = 0;
  const open = async () => (kind === "http" ? await U.serveHttp(gen, hooks as never, { ...auth, peers, retryDelay: 20, onLost: () => {} } as never)
    : await U.serveDurable(gen, { ...hooks, ...auth, store, generation: ++generation, peerAuth: "none", peers, attempts: 1000, retryDelay: 20, timeout: 30_000 } as never)) as { url: string; close(o?: { stop?: boolean }): Promise<void> };
  let rt = await open();
  async function wait(f: () => boolean | Promise<boolean>, what: string): Promise<void> { for (const t = Date.now(); !(await f()); await new Promise((r) => setTimeout(r, 2))) if (Date.now() - t > 5000) throw new Error(`waited 5 s for ${what}`); }
  const again = async () => {
    if (kind !== "restarted") return;
    await rt.close({ stop: false });
    for (const a of answers) delete a.res;
    rt = await open();
    // (a queue is sent in order: an answer that the new run leaves out, and sends a later one of its key, is over)
    await wait(() => {
      for (const [k, n] of due) {
        const at = answers.findIndex((a) => a.key === k && a.res), over = answers.filter((a, j) => j < at && a.key === k);
        if (n && at < 0) return false;
        for (const a of over) { answers.splice(answers.indexOf(a), 1); owe(k, -1); }
      }
      return true;
    }, "the answers to reach the broker again");
  };
  const post = async (where: string, id: string, o: Named): Promise<Got> => {
    posts++;
    // (a request that is refused for its form reaches no runtime)
    last = { events: [] };
    const res = await fetch(`${rt.url}/v0/e/jobs/${o.msg ?? "Job"}${where}`, { method: "POST", body: JSON.stringify({ b: o.b ?? "#b" }),
      headers: { "content-type": "application/json", ...(id ? { "message-id": id, "idempotency-key": id } : {}), "conversation-key": o.key ?? "#k", ...(o.n !== undefined ? { "delivery-count": String(o.n) } : {}), ...(o.enq ? { "enqueue-id": o.enq } : {}), ...(o.reason ? { reason: o.reason } : {}), ...(o.peer ? { "viz-store": "s", "viz-generation": "1" } : {}) } });
    const body = (await res.json()) as Got & { events?: { port: string; dir: string; msg: string }[] };
    // (behind `authenticate` an answer has no events: they are read where the runtime gave them)
    if (asks) { body.events = last.events as never; if (last.inferred) body.inferred = last.inferred; }
    const text = (body.events ?? []) as unknown as { port: string; dir: string; msg: string }[];
    const replayed = res.headers.get("idempotent-replayed") === "true";
    if (!replayed) owe(o.key ?? "#k", text.filter((e) => e.port === "jobs" && e.dir === "!").length);
    await arrived();
    await again();
    return { status: res.status, outcome: res.status === 400 || res.status === 404 ? "bad" : body.outcome, ...(body.reason ? { reason: body.reason } : {}), ...(replayed ? { replayed: true } : {}), ...(body.violated ? { violated: body.violated } : {}), ...(body.inferred ? { inferred: body.inferred } : {}), ...(res.headers.get("places") ? { places: res.headers.get("places")! } : {}), events: text.map(eventText) };
  };
  const places = async () => { const x = (await (await fetch(`${rt.url}/v0/e/jobs/~places`)).json()) as { places: number; at: number; error?: string }; if (x.error) throw new Error(x.error); return `${x.places}; at=${x.at}`; };
  return {
    answers: answers as Answer[], breaches, violations, notices, places, http: true, ...(kind !== "http" ? { fences: true } : {}), ...(kind === "restarted" ? { starts: true } : {}),
    send: (id, o = {}) => post("", id, o),
    report: (id, o = {}) => post("/~DeadLetter", id, o),
    async go(key = "#k") {
      const res = await fetch(`${rt.url}/v0/e/ctl/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ m: key }) });
      if (res.status !== 200) throw new Error(`Go: ${res.status} ${await res.text()}`);
      owe(key, 1);
      await arrived();
      await again();
    },
    async settle(how = "taken") {
      const a = answers.shift();
      if (!a) throw new Error("no answer to settle");
      owe(a.key!, -1);
      const res = a.res!;
      if (how === "lost") res.writeHead(410, { "content-type": "application/json" }).end("{}");
      else res.writeHead(200, { "content-type": "application/json" }).end(how === "unknown" ? '{"outcome":"unknown"}' : "{}");
      await wait(() => settled(rt, a.id), "the answer to settle");
      await arrived();
      await again();
    },
    async cut() {
      const a = answers[0], was = a.res!;
      delete a.res;
      was.destroy();
      await arrived();
    },
    ...(kind !== "http" ? { unit: async () => (await fetch(`${rt.url}/v0/e/jobs`, { method: "POST", headers: { "content-type": "application/json", "conversation-key": "#k" }, body: '{"messages":[{"message":"Job","id":"u","fields":{"b":"#b"}}]}' })).status } : {}),
    async close() {
      await rt.close({ stop: false }).catch(() => {});
      peer.closeAllConnections();
      await new Promise<void>((r) => peer.close(() => r()));
      if (asks && posts && !asked) throw new Error("the host's authenticate was never called");
    },
  };
}
function settled(rt: unknown, id: string): boolean {
  const s = (rt as { runtime: { snapshot(e: string): { in_flight: Record<string, string[]> } } }).runtime.snapshot("e");
  return !Object.values(s.in_flight).flat().includes(id);
}

// ---- the scripts

interface Script { name: string; p: Program; run(h: Host, is: (got: unknown, want: unknown, what: string) => void): Promise<void> }
/** what an answer says, in one line: outcome, reason, a record's answer, and what a dead letter broke */
const say = (g: Got) => [g.outcome, g.reason, g.replayed && "again", g.violated && `violated ${g.violated.join()}`, g.inferred && "inferred"].filter(Boolean).join(" ");
const kinds = (h: Host) => h.breaches.map((b) => b.split(":")[0]).join();
const N1 = "redeliver on jobs, dead_letter 1 on jobs", N2 = "redeliver on jobs, dead_letter 2 on jobs", N3 = "redeliver on jobs, dead_letter 3 on jobs";
const LETTER = "jobs~DeadLetter";
const scripts: Script[] = [
  { name: "L1, L2: a redelivery with a greater count goes to the step, one with the same count gets the first answer", p: { faults: N3 }, async run(h, is) {
    next = "nack";
    is(say(await h.send("j", { n: 1 })), "received", "the first");
    is(say(await h.send("j", { n: 1 })), "received again", "the same send again");
    is(h.answers.length, 1, "one answer to the broker");
    await h.settle();
    next = "ack";
    const g = await h.send("j", { n: 2 });
    is([say(g), g.events], ["received", ["jobs?Job", "jobs!Ack"]], "the second send");
    is(h.answers.map((a) => [a.msg, a.of, a.nth, a.stale]), [["Ack", "j", "2", "false"]], "the Ack names the second delivery");
    await h.settle();
    is(h.breaches, [], "no breach");
  } },
  { name: "holes: a send that reached no step is told past `loss`", p: { faults: N3 }, async run(h, is) {
    next = "nack";
    is(say(await h.send("j", { n: 2 })), "received", "the first that comes is the second send");
    is(kinds(h), "broker_sends_lost", "it is told");
    await h.settle();
    await h.send("j", { n: 3 });
    is(kinds(h), "broker_sends_lost", "no hole before the third");
    await h.send("j2", { n: 4, key: "#2" });
    is(kinds(h), "broker_sends_lost,broker_sends,broker_sends_lost", "a fourth send of dead_letter 3, and three that did not come");
  } },
  { name: "holes: `loss 1` allows one", p: { faults: `${N3}, loss 1 on jobs` }, async run(h, is) {
    next = "nack";
    await h.send("j", { n: 2 });
    is(h.breaches, [], "the first hole is the budget's");
    await h.send("j2", { n: 2, key: "#2" });
    is(kinds(h), "broker_sends_lost", "the second is past it");
  } },
  { name: "L4: a send that crosses the Ack is no breach, and what no crossing explains is one", p: { faults: N3 }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 });
    await h.settle();
    is(say(await h.send("j", { n: 1 })), h.http ? "received again" : "ignored acknowledged", "a late copy of the first send, which the record answers");
    is(say(await h.send("j", { n: 2 })), "ignored acknowledged", "the send that was on its way when the broker took the Ack");
    is(say(await h.send("j", { n: 2 })), "ignored acknowledged", "handed over again");
    is(h.breaches, [], "a sound broker is told nothing");
    is(say(await h.send("j", { n: 3 })), "ignored acknowledged", "a third send");
    is(kinds(h), "acknowledged_again", "a broker that took the Ack does not send again");
    is(h.answers.length, 0, "the job did not run again");
  } },
  { name: "L4: `loss 1` leaves room for one send more", p: { faults: `${N3}, loss 1 on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 });
    await h.settle();
    await h.send("j", { n: 3 });
    is(h.breaches, [], "one lost, and one that crossed");
    await h.send("j", { n: 4 });
    is(kinds(h), "acknowledged_again", "two lost");
  } },
  { name: "L4: with `dup` a late copy runs, and its answer is stale", p: { faults: `${N3}, dup 1 on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 });
    await h.settle();
    is(say(await h.send("j", { n: 2 })), h.http ? "received again" : "received", "the copy; over HTTP the record answers it");
    if (!h.http) is(h.answers.map((a) => [a.msg, a.stale]), [["Ack", "true"]], "its answer is stale");
    is(h.breaches, [], "no breach");
  } },
  { name: "L3: the next message waits while the Ack of one that may have been given up is not settled", p: { faults: N1 }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    const g = await h.send("j2", { n: 1 });
    is(say(g), "deferred acknowledgement", "j2 waits");
    if (g.status !== undefined) is(g.status, 503, "its status");
    await h.settle();
    is(say(await h.send("j2", { n: 1 })), "received", "the same delivery once the Ack has settled");
    is(h.breaches, [], "no breach");
  } },
  { name: "L3: the next message waits for the report too", p: { faults: N1 }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.send("j2", { n: 1 });
    is(say(await h.report("j1")), "dead_letter", "the report of j1, whose Ack is on its way");
    is(say(await h.send("j2", { n: 1 })), "received", "j2");
    is(h.breaches, [], "no breach");
  } },
  { name: "L3: the next message shows that the one before was given up", p: { faults: N1 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle();
    const g = await h.send("j2", { n: 1 });
    is(say(g), "received inferred", "j2, after the dead letter of j1");
    is(eventText((g.inferred as { event: { port: string; dir: string; msg: string } }).event), LETTER, "the event");
    is(say(await h.report("j1")), "ignored told", "the report comes late");
    is(h.breaches, [], "no breach");
  } },
  { name: "L3: a message replaced before its last send is a breach", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle();
    is(say(await h.send("j2", { n: 1 })), "received", "j2");
    is(kinds(h), "message_replaced", "told");
    is(say(await h.report("j1")), "dead_letter", "its report");
    is(kinds(h), "message_replaced", "and no second breach");
  } },
  { name: "L3: with a send left and no `loss`, the next message shows that the Ack was taken", p: { faults: N2 }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    is(say(await h.send("j2", { n: 1 })), "received", "j2");
    is(h.breaches, [], "no breach");
    is(h.answers.map((a) => a.of), h.starts ? ["j2"] : h.http ? ["j1"] : ["j1", "j2"], "the answers that the broker was sent: a new run sends that of j1 no more");
    is(say(await h.report("j1")), "ignored acknowledged", "it has its Ack, so no event is made after j2");
    is(kinds(h), "broker_sends_lost", "and its other sends are missing");
  } },
  { name: "the report in time, repeated, and after a settled Ack", p: { faults: N1, max: 4 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle();
    const g = await h.report("j1");
    is([say(g), g.events], ["dead_letter", [LETTER]], "in time");
    is(say(await h.report("j1")), "ignored told", "again");
    next = "ack";
    await h.send("j2", { n: 1, key: "#2" });
    await h.settle();
    is(h.breaches, [], "no breach so far");
    is(say(await h.report("j2", { key: "#2" })), "ignored acknowledged", "of a message whose Ack was taken");
    is(kinds(h), "acknowledged_dead", "a false report is told");
  } },
  { name: "the report while an answer is on its way: the answer is stale", p: { faults: N1 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    is(say(await h.report("j1")), "dead_letter", "the report");
    await h.settle();
    is(say(await h.report("j1")), "ignored told", "its settlement makes nothing");
    is(say(await h.send("j2", { n: 1 })), "received", "the next message");
    is(h.breaches, [], "no breach");
  } },
  { name: "the report while the component works: it stays there, and its answer is stale", p: { faults: N1, max: 1 }, async run(h, is) {
    next = "later";
    await h.send("j1", { n: 1 });
    is(say(await h.report("j1")), "dead_letter", "the report");
    is((await h.places()).split(";")[0], "0", "it frees no place");
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.stale]), [["Ack", "j1", "true"]], "the answer");
    is((await h.places()).split(";")[0], "1", "the answer frees it");
    await h.settle();
    is(say(await h.report("j1")), "ignored told", "the Ack of a dead message ends nothing");
    is(h.breaches, [], "no breach");
  } },
  { name: "the report that comes early, and of a message that never came: all the sends are holes", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle();
    is(say(await h.report("j1")), "dead_letter", "after one of two sends");
    is(kinds(h), "broker_sends_lost", "one is told");
    const g = await h.report("j9", { key: "#9", b: "#z" });
    is([say(g), g.events], ["dead_letter", [LETTER]], "of a message that never came");
    is(kinds(h), "broker_sends_lost,broker_sends_lost", "two are told");
    is(say(await h.report("j9", { key: "#9", b: "#z" })), "ignored told", "again");
  } },
  { name: "the other reasons end the message, with no event", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle();
    const g = await h.report("j1", { reason: "expired" });
    is([say(g), g.events], ["ended", []], "expired");
    is(kinds(h), "message_dropped", "the host is told");
    is(say(await h.report("j1", { reason: "expired" })), "ignored told", "again");
    is(say(await h.send("j2", { n: 1 })), "received", "the next message of the key");
    is(kinds(h), "message_dropped", "and nothing more");
  } },
  { name: "without `dead_letter` a report of the reason limit is refused, and the others are taken", p: { faults: "redeliver on jobs" }, async run(h, is) {
    next = "nack";
    is(say(await h.send("j1", {})), "received", "a delivery without a count");
    await h.settle();
    is(say(await h.report("j1")), "bad", "limit");
    is(say(await h.report("j1", { reason: "purged" })), "ended", "purged");
  } },
  { name: "what is no delivery and no report changes nothing", p: { faults: N1 }, async run(h, is) {
    next = "nack";
    is(say(await h.send("j1", {})), "bad", "with dead_letter, a delivery without a count");
    is(say(await h.send("", { n: 1 })), "bad", "and one without an id");
    await h.send("j1", { n: 1 });
    await h.settle();
    is(say(await h.report("")), "bad", "a report without an id");
    is(say(await h.report("j1", { b: "#other" })), "bad", "with other fields than the message");
    is(say(await h.report("j1", { reason: "bored" })), "bad", "with no reason of the four");
    is(say(await h.report("j1", { msg: "Ack" })), "bad", "of a message of the component");
    is(h.breaches, [], "no breach");
    is(say(await h.report("j1")), "dead_letter", "the right one is taken");
  } },
  { name: "a dead letter that breaks a property is a fact: it is told once, and the next messages are taken", p: { faults: N1, props: "property no_dead: never jobs~DeadLetter  property one: always count(jobs~DeadLetter) bound 9 <= 1" }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle();
    is(say(await h.report("j1")), "dead_letter violated no_dead", "the report");
    is(h.violations, ["no_dead"], "the host is told");
    is(say(await h.report("j1")), "ignored told", "again");
    is(h.violations, ["no_dead"], "once");
    is(say(await h.send("j2", { n: 1 })), "received", "the next message of the key");
    await h.settle();
    is(say(await h.report("j2")), "dead_letter violated no_dead,one", "the property that the first one did not break has counted it");
  } },
  { name: "a violated count stays as it was before the event", p: { faults: N1, max: 4, props: "property few: always count(jobs~DeadLetter) bound 9 <= 1" }, async run(h, is) {
    next = "nack";
    for (const [k, want] of [[1, "dead_letter"], [2, "dead_letter violated few"], [3, "dead_letter violated few"]] as const) {
      is(say(await h.send(`j${k}`, { n: 1, key: `#${k}` })), "received", `job ${k}`);
      await h.settle();
      is(say(await h.report(`j${k}`, { key: `#${k}` })), want, `its dead letter`);
    }
    is(h.violations, ["few", "few"], "each is told");
  } },
  { name: "9.6: a dead message sent again is new work", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    await h.send("j", { n: 1 }); await h.settle();
    await h.send("j", { n: 2 }); await h.settle();
    await h.report("j");
    is(say(await h.send("j", { n: 1 })), "received", "sent by an operator");
    await h.settle();
    await h.send("j", { n: 2 }); await h.settle();
    is(say(await h.report("j")), "dead_letter", "it is given up again");
    is(h.breaches, [], "no breach");
  } },
  { name: "9.6: a dead message sent again is new work, whatever the count of the send that comes first", p: { faults: `${N2}, loss 1 on jobs` }, async run(h, is) {
    next = "nack";
    for (const n of [1, 2]) { await h.send("j", { n }); await h.settle(); }
    await h.report("j");
    is(say(await h.send("j", { n: 2 })), "received", "the first send of the new enqueue was lost");
    await h.settle();
    is([say(await h.report("j")), h.breaches, h.notices], ["dead_letter", [], []], "given up again");
  } },
  { name: "9.6: a message that is held, and comes again with a smaller count, was sent again by an operator before its report", p: { faults: N2 }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 });
    next = "nack";
    await h.send("j", { n: 2 });
    next = "ack";
    is(say(await h.send("j", { n: 1 })), "deferred acknowledgement", "the Ack of the first enqueue may have been taken");
    await h.settle("unknown"); if (h.answers.length) await h.settle("unknown");
    is(say(await h.send("j", { n: 1 })), "received", "it settled: the new enqueue runs");
    is(h.breaches, [], "no breach");
  } },
  { name: "9.6: the same, where the first enqueue has no Ack: it was given up", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    for (const n of [1, 2]) { await h.send("j", { n }); await h.settle(); }
    is(say(await h.send("j", { n: 2 })), "received again", "the last count again is a retry");
    is(say(await h.send("j", { n: 1 })), "received inferred", "a smaller one is a new enqueue");
    await h.settle(); await h.send("j", { n: 2 }); await h.settle();
    is([say(await h.report("j")), h.breaches], ["dead_letter", []], "which can be given up too");
  } },
  ...([[N1, undefined], [`${N2}, loss 1 on jobs`, undefined], [`${N1}, loss 1 on jobs`, "e1"]] as const).map(([faults, enq]): Script => ({ name: `9.6: a second report of a dead message says nothing where it can only be a repeated one (${faults}${enq ? ", its enqueue named" : ""})`, p: { faults }, async run(h, is) {
    next = "nack";
    const by = enq ? { enq } : {};
    for (let n = 1; n <= (faults.startsWith(N2) ? 2 : 1); n++) { await h.send("j", { n, ...by }); await h.settle(); }
    is(say(await h.report("j", by)), "dead_letter", "the first");
    is([say(await h.report("j", by)), h.notices], ["ignored told", []], "the second");
  } })),
  { name: "9.6: a second report of a dead message is told, where the sends of a new enqueue can have been lost", p: { faults: `${N1}, loss 1 on jobs` }, async run(h, is) {
    next = "nack";
    await h.send("j", { n: 1 }); await h.settle();
    is([say(await h.report("j")), h.notices], ["dead_letter", []], "the first one");
    is([say(await h.report("j")), h.notices.map((t) => [/: (\w+): /.exec(t)?.[1], t.includes('Job("#b")')])], ["ignored told", [["dead_letter_again", true]]], "the second");
    is([say(await h.report("j")), h.notices.length, h.breaches], ["ignored told", 1, []], "once for an id");
  } },
  { name: "9.6: the first report after a dead letter that was inferred is told to no one", p: { faults: `${N1}, loss any on jobs`, max: 4 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 }); await h.settle();
    is(say(await h.send("j2", { n: 1 })), "received inferred", "j2");
    is([say(await h.report("j1")), h.notices], ["ignored told", []], "its report");
    is([say(await h.report("j1")), h.notices.length], ["ignored told", 1], "one more");
    is([say(await h.report("j2", { enq: "e2" })), say(await h.report("j2", { enq: "e2" })), h.notices.length], ["dead_letter", "ignored told", 1], "an enqueue that has its name is in no doubt");
  } },
  { name: "9.6: after an Ack that settled as unknown, a smaller count is new work, and what crossed the Ack is not", p: { faults: N3 }, async run(h, is) {
    next = "nack";
    await h.send("j", { n: 1 }); await h.settle();
    next = "ack";
    await h.send("j", { n: 2 }); await h.settle("unknown");
    is(say(await h.send("j", { n: 3 })), "ignored acknowledged", "the send that crossed the Ack");
    is(say(await h.send("j", { n: 2 })), h.http ? "received again" : "ignored acknowledged", "a retry of the last request");
    is([h.breaches, h.notices], [[], []], "neither can be a new enqueue: no send was lost");
    is(say(await h.send("j", { n: 1 })), "received", "one that an operator sent again");
    is([h.answers.length, h.breaches, h.notices], [1, [], []], "it is answered");
  } },
  { name: "9.6: with `loss` what crossed the Ack may be a new enqueue: it does not run, and the host is told", p: { faults: `${N2}, loss any on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 }); await h.settle("unknown");
    is(say(await h.send("j", { n: 2 })), "ignored acknowledged", "it does not run");
    is([h.answers.length, h.breaches.length, h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], [0, 0, ["message_not_run"]], "told");
  } },
  { name: "9.6: a new enqueue whose first send was answered as a retry does not end without a word", p: { faults: `${N2}, loss 1 on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 });
    is(say(await h.send("j", { n: 1 })), "received again", "the first enqueue was given up, its second send lost; this is the first of the new one");
    await h.settle("unknown");
    is([say(await h.send("j", { n: 2 })), h.notices.map((t) => /: (\w+): /.exec(t)?.[1]), h.breaches], ["ignored acknowledged", ["message_not_run"], []], "its second one");
  } },
  { name: "9.6: with `dup` a dead message that comes again runs as a copy, and the host is told", p: { faults: `${N1}, dup 1 on jobs` }, async run(h, is) {
    next = "nack";
    await h.send("j", { n: 1 }); await h.settle();
    await h.report("j");
    is(say(await h.send("j", { n: 1 })), "received", "it runs");
    is([h.answers[0]?.stale, h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["true", ["message_run_as_copy"]], "as a copy");
    await h.settle("unknown");
    is([say(await h.report("j")), h.breaches], ["ignored told", []], "no second dead letter");
  } },
  { name: "L3: the sends that did not come fit the `loss`: the message before was given up", p: { faults: `${N2}, loss 1 on jobs` }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 }); await h.settle();
    is(say(await h.send("j2", { n: 1 })), "received inferred", "j2");
    is([h.breaches, say(await h.report("j1"))], [[], "ignored told"], "and its report comes later");
    await h.settle();
    is(say(await h.send("j3", { n: 1 })), "received", "the loss is spent: the same once more");
    is(kinds(h), "message_replaced", "is a breach");
  } },
  { name: "L3: with `loss` the next message waits for the Ack, at any count", p: { faults: `${N2}, loss 1 on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    is(say(await h.send("j2", { n: 1 })), "deferred acknowledgement", "the Ack may be lost");
    await h.settle();
    is([say(await h.send("j2", { n: 1 })), h.breaches], ["received", []], "it settled");
  } },
  { name: "L3: the next message waits for an Ack that a contract timeout took off its queue", p: { faults: N1, fin: "P", late: true }, async run(h, is) {
    if (!h.expire) return;
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.expire();
    is(say(await h.send("j2", { n: 1 })), "deferred acknowledgement", "j2");
    await h.settle();
    is([say(await h.send("j2", { n: 1 })), h.breaches], ["received", []], "it settled");
  } },
  ...(["order none", "loss"] as const).map((why): Script => ({ name: `L3: with ${why} the next message shows no receipt of what was sent before the Ack`, p: { faults: `redeliver on jobs${why === "loss" ? ", loss 1 on jobs" : ""}`, more: true, ...(why === "loss" ? {} : { loose: true as const }) }, async run(h, is) {
    if (!h.data) return;
    next = "ack";
    await h.send("j1");
    next = "later";
    is(say(await h.send("j2")), "received", "j2");
    is(h.data().inflight.map(([, x]) => x.length), [2], "both are on their way");
  } })),
  ...([false, true] as const).map((loose): Script => ({ name: `9.4: the message after a dead letter shows no receipt of the last Nack${loose ? ", on queues with no order" : ""}`, p: { faults: N1, ...(loose ? { loose: true as const } : {}) }, async run(h, is) {
    if (!h.data) return;
    next = "nack";
    await h.send("j1", { n: 1 });
    is(say(await h.report("j1")), "dead_letter", "the broker gave up, and the Nack is on its way");
    next = "later";
    is(say(await h.send("j2", { n: 1 })), "received", "j2");
    is(h.data().inflight.map(([, x]) => x.length), [1], "the Nack is on its way still");
  } })),
  { name: "row 4: a report of a message whose Ack was sent, after the next one: no event, and the host is told", p: { faults: `${N2}, loss 1 on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1, b: "#b1" }); await h.settle("unknown");
    await h.send("j2", { n: 1 });
    const g = await h.report("j1", { b: "#b1" });
    is([say(g), g.events, h.breaches], ["ignored acknowledged", [], []], "no event");
    is(h.notices.map((t) => [/: (\w+): /.exec(t)?.[1], t.includes('Job("#b1")')]), [["dead_letter_after_ack", true]], "the notice has its fields");
  } },
  { name: "L5: an answer is about the message that it was made for, also without an id", p: { faults: "redeliver on jobs", fin: "P", late: true }, async run(h, is) {
    if (!h.data || !h.expire) return;
    next = "ack";
    await h.send("", { b: "#b1" });
    // (the first Ack leaves its queue here, its settlement still to come)
    await h.expire();
    next = "later";
    await h.send("", { b: "#b2" });
    await h.settle();
    is(h.data().broker!.kept.length, 1, "the late settlement of the first Ack leaves the second message");
    next = "ack";
    await h.go();
    is(h.answers.map((a) => a.stale), ["false"], "whose own Ack is not stale");
  } },
  { name: "L5: an Ack that is refused after a later answer settled has ended nothing", p: { faults: N3 }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j", { n: 1 });
    next = "nack"; await h.send("j", { n: 2 });
    h.answers.reverse();
    await h.settle(); await h.settle("lost");
    is(kinds(h), "ack_refused", "told");
    is(say(await h.send("j", { n: 3 })), "received", "the job comes again, and runs");
  } },
  ...([false, true] as const).map((loose): Script => ({ name: `L5: a last Nack that the broker does not know says nothing while an Ack is on its way${loose ? ", on queues with no order" : ""}`, p: { faults: `${N2}, loss 1 on jobs`, ...(loose ? { loose: true as const } : {}) }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 });
    next = "nack"; await h.send("j1", { n: 2 });
    h.answers.reverse();
    await h.settle("unknown"); await h.settle();
    is([say(await h.send("j2", { n: 1 })), h.breaches], ["received", []], "j1 had its Ack: no dead letter");
  } })),
  ...(["done", "dead", "held"] as const).map((was): Script => ({ name: `an id used for another message is a breach, and that message runs: the first one is ${was}`, p: { faults: N1 }, async run(h, is) {
    next = was === "done" ? "ack" : was === "dead" ? "nack" : "later";
    await h.send("j", { n: 1 });
    if (was !== "held") await h.settle();
    if (was === "dead") await h.report("j");
    next = "ack";
    is(say(await h.send("j", { n: 1, b: "#c", key: "#2" })), "received", "another key and other fields");
    is(kinds(h), "message_id_reused", "told");
  } })),
  ...([true, false] as const).map((byName): Script => ({ name: `9.7: the check of an adapter's author: the same Ack twice, by an adapter that goes by ${byName ? "the name" : "the key, which loses the next message"}`, p: { faults: N3 }, async run(h, is) {
    if (!h.data) return;
    const queue = ["j1", "j2"], ran: string[] = [];
    const hand = async () => { if (queue.length && say(await h.send(queue[0], { n: 1 })) === "received") ran.push(queue[0]); };
    /** the adapter: it gives the answer to the broker, and says what that said */
    const apply = (a: Answer): How => { if (!queue.length || (byName && queue[0] !== a.of)) return "unknown"; queue.shift(); return "taken"; };
    next = "ack";
    await hand();
    is([apply(h.answers[0]), apply(h.answers[0])], ["taken", byName ? "unknown" : "taken"], "the same Ack twice: its first reply was lost");
    await h.settle(byName ? "unknown" : "taken");
    await hand();
    is([ran, queue, h.breaches, h.notices], [byName ? ["j1", "j2"] : ["j1"], byName ? ["j2"] : [], [], []], byName ? "the next message is there, and runs" : "the next message is gone, and the runtime cannot see it");
  } })),
  { name: "9.6: with the identity of the enqueue there is no doubt", p: { faults: N1 }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1, enq: "e1" });
    is(h.answers.map((a) => a.enq), ["e1"], "the answer names it");
    await h.settle();
    is(say(await h.send("j", { n: 1, enq: "e1" })), h.http ? "received again" : "ignored acknowledged", "the same enqueue");
    is(say(await h.send("j", { n: 1, enq: "e2" })), "received", "another");
  } },
  { name: "the refusal past `max` at a broker's port is a breach of the broker, and no event", p: { faults: N2, max: 1 }, async run(h, is) {
    next = "later";
    is((await h.places()), "1; at=0", "one place");
    const a = await h.send("j1", { n: 1 }), at = (g?: string) => Number(/at=(\d+)/.exec(g ?? "")?.[1]);
    is(a.places?.split(";")[0], "0", "the answer says that none is free");
    const g = await h.send("j2", { n: 1, key: "#2" });
    is([say(g), g.events], ["refused", []], "the second");
    if (g.status !== undefined) is(g.status, 429, "its status");
    is(kinds(h), "broker_places", "told");
    await h.send("j2", { n: 1, key: "#2" });
    is(kinds(h), "broker_places", "once");
    next = "nack";
    await h.go();
    is([h.answers[0].places?.split(";")[0], at(h.answers[0].places) > at(a.places)], ["1", true], "the Nack says that a place is free, and its number is the greater");
    const b = await h.send("j2", { n: 1, key: "#2" });
    is(say(b), "received", "the same delivery then");
    is(kinds(h), "broker_places", "the refusal left no hole");
  } },
  { name: "9.2: the broker does not have the message any more, for an Ack", p: { faults: N2 }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.settle("unknown");
    is(say(await h.send("j2", { n: 1 })), "received", "the message is over");
    is(h.breaches, [], "no breach");
  } },
  { name: "9.2: and for the last Nack, which leaves only the dead letter", p: { faults: N1 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle("unknown");
    is(say(await h.report("j1")), "dead_letter", "the report");
    is(h.breaches, [], "no breach");
  } },
  { name: "an Ack that the broker does not take, with no `loss`, is a breach, and the message comes again", p: { faults: N2 }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.settle("lost");
    is(kinds(h), "ack_refused", "told");
    is(say(await h.send("j1", { n: 2 })), "received", "the next send");
  } },
  { name: "with `loss` it is none", p: { faults: `${N2}, loss 1 on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.settle("lost");
    is(h.breaches, [], "no breach");
    is(say(await h.send("j1", { n: 2 })), "received", "the next send");
  } },
  { name: "9.2: a refused answer is refused on each of its tries, also one that had no reply", p: { faults: `${N3}, loss 1 on jobs`, max: 1 }, async run(h, is) {
    for (const m of ["ack", "nack"] as const) {
      next = m;
      await h.send(m, { n: 1 });
      await h.cut?.();
      is(h.answers.length, 1, "one answer, sent again");
      await h.settle("lost");
      is(say(await h.send(m, { n: 2 })), "received", "the next send");
      is(h.answers.map((a) => a.nth), ["2"], "its answer waits for none before it");
      await h.settle();
      if (m === "nack") { next = "ack"; await h.send(m, { n: 3 }); await h.settle(); }
    }
    is(h.breaches, [], "no breach");
  } },
  { name: "L5: a lost Ack ends nothing: the next message shows that this one was given up", p: { faults: `${N1}, loss 1 on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.settle("lost");
    is(say(await h.send("j2", { n: 1 })), "received inferred", "j2");
    is(h.breaches, [], "no breach");
  } },
  { name: "L5: a stale Ack does not end the message that an operator sent again", p: { faults: N1 }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 });
    is(say(await h.report("j")), "dead_letter", "the report, with the Ack on its way");
    next = "later";
    is(say(await h.send("j", { n: 1 })), "received", "the message again");
    await h.settle();
    is(say(await h.report("j")), "dead_letter", "it is given up again");
    is(h.breaches, [], "no breach");
  } },
  { name: "L5: the Nack of an earlier delivery, settled late, leaves the last one alone", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    next = "later";
    is(say(await h.send("j1", { n: 2 })), "received", "the last send, before the first Nack settled");
    await h.settle();
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.msg, a.nth, a.stale]), [["Ack", "2", "false"]], "the answer to it counts");
    await h.settle();
    is(say(await h.report("j1")).replace(/^ignored acknowledged$/, "acknowledged"), "acknowledged", "the message was acknowledged");
  } },
  { name: "L5: a late Nack of an earlier delivery is not the last", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.send("j1", { n: 2 });
    await h.settle();
    next = "ack";
    is(h.answers.length, 1, "the second Nack is on its way");
    await h.settle();
    is(say(await h.report("j1")), "dead_letter", "the report");
    is(h.breaches, [], "no breach");
  } },
  { name: "the conversations that only the broker is in take no place, and each comes back", p: { faults: N2, max: 1 }, async run(h, is) {
    next = "nack";
    for (let k = 0; k < 20; k++) { is(say(await h.send(`j${k}`, { n: 1, key: `#${k}` })), "received", `job ${k}`); await h.settle(); }
    is((await h.places()).split(";")[0], "1", "the place is free");
    if (h.data) is(h.data().state.cv![0].length, 0, "a step of another key does not copy them");
    next = "ack";
    for (let k = 0; k < 20; k++) { is(say(await h.send(`j${k}`, { n: 2, key: `#${k}` })), "received", `job ${k} again`); await h.settle(); }
    is(h.breaches, [], "no breach");
  } },
  { name: "9.9: an instance from before the ledger", p: { faults: N2, max: 4 }, async run(h, is) {
    if (!h.data) return;
    next = "nack";
    await h.send("j1", { n: 1 });
    await h.settle();
    const old = h.data();
    // what that version stored: the message in the state, one count for its Nacks, and its id at the peer's side
    const rest = old.broker!.rest.map(([, c]) => c);
    old.state.cv![0].push(...rest);
    delete old.broker;
    h.put!(old);
    is(say(await h.report("j7", { key: "#7" })), "ignored before_upgrade", "the report of a message that is not known");
    is(kinds(h), "report_before_upgrade", "told");
    is(say(await h.send("j1", { n: 2 })), "received", "the last send");
    await h.settle();
    is(say(await h.report("j1")), "dead_letter", "its report");
    is(kinds(h), "report_before_upgrade", "and no hole");
    is(h.data().broker!.from, 0, "the mark stays");
  } },
];

scripts.push(
  { name: "L1: a message that the contract rejects is the one that the broker holds", p: { faults: N1 }, async run(h, is) {
    next = "later";
    await h.send("j1", { n: 1 });
    is(say(await h.send("j2", { n: 1 })).replace(" protocol", ""), "rejected inferred", "j2, while the component works on j1, whose sends are over");
    is(say(await h.report("j2")), "dead_letter", "its report");
    is(h.breaches, [], "its one send came");
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.of, a.stale]), [["j1", "true"]], "the answer is to j1");
  } },
  { name: "9.7: a delivery and a report with the headers of a VIZ peer are what the same ones without them are", p: { faults: N2 }, async run(h, is) {
    if (!h.fences) return;
    next = "nack";
    is(say(await h.send("a", { n: 1, peer: true })), "received", "the delivery");
    is([h.answers[0].of, h.answers[0].nth], ["a", "1"], "what its answer names");
    await h.settle();
    is(say(await h.send("a", { n: 2, peer: true })), "received", "the second delivery");
    await h.settle();
    is(say(await h.report("a", { peer: true })), "dead_letter", "the report");
    is(say(await h.report("b", { peer: true, reason: "purged" })), "ended", "the report of a message that never came");
    is(h.answers.length, 0, "the answers to the reports");
  } },
  { name: "9.3: what a contract timeout takes off is on its way no more, and what the component sends next is what goes out", p: { faults: N3, back: "P", late: true }, async run(h, is) {
    if (!h.expire) return;
    next = "nack";
    await h.send("j", { n: 1 });
    await h.expire();
    next = "ack";
    is(say(await h.send("j", { n: 2 })), "received", "the second delivery");
    is(h.answers.map((a) => [a.msg, a.nth]), [["Nack", "1"], ["Ack", "2"]], "the answers that go out");
    await h.settle();
    is(h.data!().state.cv![0].flatMap((c) => c.co.map((m) => m.m)), ["Ack"], "what is on its way once the first has settled");
    await h.settle();
    is([h.data!().state.cv![0].length, h.data!().broker!.done.length], [0, 1], "conversations left, and messages acknowledged");
    is(h.breaches, [], "no breach");
  } },
  { name: "L3: the next message takes off the Ack of the one before, and one that is sent again does not", p: { faults: "redeliver on jobs" }, async run(h, is) {
    if (!h.data) return;
    const flight = () => h.data!().inflight.flatMap(([, ids]) => ids).length;
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.send("j1", { n: 2 });
    is(flight(), 2, "two Acks of one message");
    await h.send("j2", { n: 1 });
    is(flight(), 2, "the broker took the first of them, and nothing says that it took the second");
    is(h.breaches, [], "no breach");
  } },
  { name: "the messages given up and those acknowledged each have a list of 256", p: { faults: N1 }, async run(h, is) {
    if (!h.data) return;
    next = "nack";
    await h.send("dead", { n: 1 });
    await h.settle();
    await h.report("dead");
    next = "ack";
    for (let k = 0; k < 260; k++) { await h.send(`j${k}`, { n: 1 }); await h.settle(); }
    is(say(await h.report("dead")), "ignored told", "a report repeated after 260 messages that were acknowledged");
    is([h.data().broker!.done.length, h.data().broker!.dead.length], [256, 1], "what is kept");
  } },
);

scripts.push(
  { name: "9.9: a unit on a port with dead_letter is not found, with authenticate and without", p: { faults: N1 }, async run(h, is) {
    next = "ack";
    is(say(await h.send("j", { n: 1 })), "received", "a delivery");
    if (h.unit) is(await h.unit(), 404, "the unit");
  } },
  { name: "an Ack that settles as unknown leaves the message to be reported, and one that was taken does not", p: { faults: N1 }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1 });
    await h.settle("unknown");
    const g = await h.report("j");
    is([say(g), g.events], ["dead_letter", [LETTER]], "it was given up while its Ack was on its way");
    is(h.breaches, [], "no breach");
  } },
);

scripts.push(
  { name: "L5: an Ack that a contract timeout took off its queue ends the message when it settles", p: { faults: N3, fin: "P", late: true }, async run(h, is) {
    if (!h.expire) return;
    next = "ack";
    await h.send("j1", { n: 1 });
    await h.expire();
    await h.settle();
    is(say(await h.send("j1", { n: 2 })), "ignored acknowledged", "a send that crossed it");
    is(say(await h.send("j2", { n: 1 })), "received", "the next message");
    is(h.breaches, [], "no breach");
  } },
  { name: "9.4: a message that expired leaves the broker at the start: the next one is no receipt of the answer to it", p: { faults: "redeliver on jobs", fin: "P", back: "P" }, async run(h, is) {
    if (!h.data) return;
    next = "ack";
    await h.send("j1");
    is(say(await h.report("j1", { reason: "expired" })), "ended", "expired, with its Ack on its way");
    await h.go();
    is(say(await h.send("j2")), "received", "the next message");
    is([h.answers.length, h.data().inflight.find(([q]) => q.startsWith("0|"))?.[1].length], [h.answers.length, h.answers.length], "the answers on their way");
  } },
  { name: "9.4: once a message is over, the broker may be back at the start, whatever became of the answer to it", p: { faults: N2 }, async run(h, is) {
    next = "nack";
    await h.send("j1", { n: 1 });
    is(say(await h.report("j1", { reason: "expired" })), "ended", "expired, with the Nack on its way");
    is(say(await h.send("j2", { n: 1 })), "received", "the next message");
    next = "later";
    await h.send("j3", { n: 1, key: "#3" });
    is(say(await h.report("j3", { key: "#3", reason: "purged" })), "ended", "purged, with the component at work");
    next = "ack";
    await h.go("#3");
    is(say(await h.send("j4", { n: 1, key: "#3" })), "received", "the next message, with the stale Ack on its way");
    is(kinds(h), "message_dropped,message_dropped", "nothing else is told");
  } },
);

const HOSTS = ["in process", "stored", "serveHttp", "serveDurable", "serveDurable, started again after each move", "serveHttp, with authenticate", "serveDurable, with authenticate"] as const;
async function play(U: Under, x: Script, host: (typeof HOSTS)[number]): Promise<string[]> {
  const wrong: string[] = [];
  let checks = 0;
  const h = host === "in process" || host === "stored" ? await inProcess(U, x.p, host === "stored") : await overHttp(U, x.p, host.startsWith("serveHttp") ? "http" : host.includes("started again") ? "restarted" : "durable", host.endsWith("authenticate"));
  try {
    await x.run(h, (got, want, what) => { checks++; const [g, w] = [got, want].map((y) => JSON.stringify(y)); if (g !== w) wrong.push(`${what}: ${g}, and not ${w}`); });
  } catch (e) { wrong.push(`threw ${(e as Error).stack?.split("\n").slice(0, 4).join(" | ")}`); }
  try { await h.close(); } catch (e) { wrong.push((e as Error).message); }
  made0.checks += checks;
  return wrong;
}
// ---- random walks: a sound broker of one key, its adapter, which keeps the duties of 9.7, an operator, and the component, each at its own pace

interface Walk { name: string; N: number; /** how many sends are lost */ loss?: number | "any"; /** the network makes copies, which come at any time */ dup?: true; reorder?: true; /** a delivery's reply is lost, and the adapter hands it over again */ resent?: true;
  /** the reply to an answer is lost: the runtime sends the answer again, and the broker does not have the message */ unheard?: true; /** the component answers when it likes */ slow?: true; /** the next message may come before the report of the last */ late?: true;
  /** the broker takes the answers in their order, and the host settles them in any: some are refused, which with no `loss` is told */ mixed?: true;
  /** the operator moves a message that was given up back to its queue, before its report or after it */ back?: true; /** the broker names each enqueue */ named?: true }
const WALKS: Walk[] = [
  { name: "no fault", N: 2 },
  { name: "every lost reply", N: 2, resent: true, unheard: true, slow: true, late: true },
  { name: "reorder", N: 3, reorder: true, resent: true, unheard: true, slow: true, late: true },
  { name: "settled in any order, no loss", N: 3, slow: true, late: true, mixed: true },
  { name: "settled in any order, loss any", N: 2, loss: "any", slow: true, late: true, mixed: true },
  { name: "dup", N: 3, dup: true, late: true, back: true, slow: true },
  { name: "dup, with loss", N: 2, dup: true, loss: 1, late: true, back: true },
  { name: "dup, each enqueue named", N: 2, dup: true, late: true, back: true, slow: true, named: true },
  ...[1, 2, 3].flatMap((N) => ([0, 1, 2, "any"] as const).map((loss): Walk => ({ name: `sent again, dead_letter ${N}, loss ${loss}`, N, ...(loss ? { loss } : {}), resent: true, unheard: true, slow: true, late: true, back: true }))),
  { name: "sent again, each enqueue named", N: 2, loss: "any", resent: true, unheard: true, slow: true, late: true, back: true, named: true },
];
/** one enqueue of a message at the broker: `n`, its sends */
interface Enqueue { id: string; e: number; n: number; over?: "acknowledged" | "given up"; ran?: true; /** the runtime was told so */ known?: true; /** it was reported */ said?: true }
/** What is wrong in one walk: a breach of a sound broker; a dead letter of a message that was not given up, or one more than it was; one that nobody is told of; a job that runs again after its `Ack` settled; an enqueue that ends as
 *  acknowledged and never ran, without a notice */
async function walk(U: Under, c: Walk, seed: number): Promise<string | null> {
  let s = seed * 7919;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, pick = (n: number) => Math.floor(rnd() * n);
  const faults = [`redeliver on jobs, dead_letter ${c.N} on jobs`, c.loss && `loss ${c.loss} on jobs`, c.dup && "dup 9 on jobs", c.reorder && "reorder 9 on jobs"].filter(Boolean).join(", ");
  const h = await inProcess(U, { faults }, seed % 2 === 0), { notices } = h, log: string[] = [];
  let made = 0, held: Enqueue | null = null, wrong: string | null = null, loss = c.loss === "any" ? Infinity : c.loss ?? 0, unanswered = false, copies = 0;
  const all: Enqueue[] = [], sends: { q: Enqueue; n: number; copy?: true }[] = [], reports: Enqueue[] = [], letters = new Map<string, number>(), at: Enqueue[] = [];
  const took = new Map<Answer, How>();
  let refused = false;
  const bad = (what: string) => { wrong ??= `${what}: ${log.join("; ")}`; };
  const of = (id: string) => all.filter((q) => q.id === id), noticed = (id: string, ...kinds: string[]) => notices.some((t) => t.includes(`id "${id}"`) && kinds.some((k) => t.includes(`: ${k}: `)));
  const event = (id: string) => {
    letters.set(id, (letters.get(id) ?? 0) + 1);
    if (letters.get(id)! > of(id).filter((q) => q.over === "given up").length) bad(`a dead letter of ${id} that the broker did not give up`);
  };
  const enqueue = (id: string) => { held = { id, e: all.length + 1, n: 1 }; all.push(held); sends.push({ q: held, n: 1 }); };
  const ended = (how: "acknowledged" | "given up") => { held!.over = how; if (how === "given up") reports.push(held!); held = null; };
  /** the answers that the component has made are about the delivery that it took last */
  let work: Enqueue | null = null;
  const answered = () => { while (at.length < h.answers.length) at.push(work!); };
  const turn = async (last: boolean): Promise<boolean> => {
    const can: (() => Promise<void>)[] = [], quiet = !unanswered;
    if (!held && !last && made < 4 && (c.late || !reports.length)) can.push(async () => { enqueue(`j${++made}`); });
    // (moved from the dead-letter queue: the adapter does not see it there; or put back once it was reported)
    if (c.back && !held && !last) for (const q of all) if (q.over === "given up" && q === of(q.id).at(-1) && of(q.id).length < 3) can.push(async () => {
      const k = reports.indexOf(q);
      if (k >= 0) reports.splice(k, 1);
      log.push(`${q.id} sent again ${k >= 0 ? "and not reported" : "after its report"}`);
      enqueue(q.id);
    });
    // (the model's `redeliver`, and the end of the sends: no other send of the message is on its way)
    if (held && !sends.some((x) => x.q === held && !x.copy)) can.push(async () => { if (held!.n < c.N) { held!.n++; sends.push({ q: held!, n: held!.n }); } else { log.push(`${held!.id} given up`); ended("given up"); } });
    if (sends.length) can.push(async () => {
      const k = unanswered || !c.reorder ? 0 : pick(sends.length), x = sends[k], { id } = x.q;
      if (loss > 0 && !unanswered && !x.copy && rnd() < 0.3) { loss--; sends.splice(k, 1); log.push(`${id}#${x.n} lost`); return; }
      next = (["ack", "nack", "later"] as const)[pick(c.slow ? 3 : 2)];
      const does = next, g = await h.send(id, { n: x.n, b: `#${id}`, ...(c.named ? { enq: `e${x.q.e}` } : {}) });
      log.push(`${id}#${x.n}${x.copy ? " (copy)" : ""} comes, ${does}: ${say(g)}`);
      if (g.inferred) event(String((g.inferred as { event: { values: unknown[] } }).event.values.find((v) => /^#j\d/.test(String(v)))).slice(1));
      if (!g.replayed && g.outcome === "received") {
        if (x.q.over === "acknowledged" && x.q.known && !c.dup) bad(`${id} runs after its Ack settled`);
        x.q.ran = true;
        work = x.q;
      }
      // (the broker holds the message, so it took no Ack of it; one that an operator sent again is judged at the end)
      if (g.outcome === "ignored" && held === x.q && !c.back && !c.dup) bad(`${id} is taken for one that had its Ack`);
      answered();
      // (turned down: the same delivery again; its reply lost: again before anything else of the key)
      if (g.outcome === "deferred" || g.outcome === "refused") return;
      if (c.resent && rnd() < 0.3) { unanswered = true; if (k) sends.unshift(...sends.splice(k, 1)); return; }
      unanswered = false;
      sends.splice(k, 1);
      if (c.dup && copies < 9 && rnd() < 0.3) { copies++; sends.splice(pick(sends.length + 1), 0, { ...x, copy: true }); }
      // (9.4: the adapter acknowledges a message that is answered so)
      if (g.outcome === "ignored" && held === x.q) { log.push(`${id} acknowledged by the adapter`); ended("acknowledged"); }
    });
    if (c.mixed) {
      const first = h.answers.find((a) => !took.has(a)), q = first && at[h.answers.indexOf(first)];
      if (first) can.push(async () => {
        const has = held === q;
        // (its lease was over: the broker has the message, and does not take the answer)
        if (has && rnd() < 0.25) { took.set(first, "lost"); refused ||= first.msg === "Ack"; log.push(`${first.msg} of ${first.of}#${first.nth} refused`); return; }
        // (the try that it took had no reply, and the next one finds nothing)
        const how: How = !has || rnd() < 0.3 ? "unknown" : "taken";
        if (has && first.msg === "Ack") ended("acknowledged"); else if (has && Number(first.nth) >= c.N) ended("given up");
        took.set(first, how === "unknown" && has && held === q ? "taken" : how);
        log.push(`${first.msg} of ${first.of}#${first.nth} ${has ? "taken" : "not known"}`);
      });
      const over = h.answers.filter((a) => took.has(a));
      if (over.length) can.push(async () => {
        const a = over[pick(over.length)], k = h.answers.indexOf(a), [o] = at.splice(k, 1), how = took.get(a)!;
        h.answers.unshift(...h.answers.splice(k, 1));
        log.push(`${a.msg} of ${a.of}#${a.nth} settles ${how}`);
        await h.settle(how);
        if (a.msg === "Ack" && how !== "lost") o.known = true;
      });
    } else if (h.answers.length) can.push(async () => {
      const a = h.answers[0], q = at[0], has = held === q;
      if (c.loss === "any" && has && rnd() < 0.2) { log.push(`${a.msg} of ${a.of}#${a.nth} refused`); at.shift(); await h.settle("lost"); return; }
      if (has && a.msg === "Ack") { ended("acknowledged"); if (c.unheard && rnd() < 0.5) { log.push(`Ack of ${a.of}#${a.nth} taken, no reply`); return; } } else if (has && Number(a.nth) >= c.N) ended("given up");
      log.push(`${a.msg} of ${a.of}#${a.nth} ${has ? "taken" : "unknown"}`);
      at.shift();
      await h.settle(has ? "taken" : "unknown");
      if (a.msg === "Ack") q.known = true;
    });
    if (reports.length && quiet) can.push(async () => { const q = reports.shift()!, { id, e } = q, g = await h.report(id, { b: `#${id}`, ...(c.named ? { enq: `e${e}` } : {}) }); log.push(`report of ${id}: ${say(g)}`); q.said = true; if (g.outcome === "dead_letter") event(id); });
    if (c.slow && h.data!()?.state.cv![0].some((x) => x.o === 1)) can.push(async () => { next = pick(2) ? "ack" : "nack"; await h.go(); log.push(`answers ${next}`); answered(); });
    if (!can.length) return false;
    await can[pick(can.length)]();
    // (a refused Ack is a breach where nothing may be lost, and the walk goes on)
    const told = h.breaches.find((b) => !(refused && !c.loss && b.startsWith("ack_refused:")));
    if (told) bad(told.split(":")[0]);
    return !wrong;
  };
  for (let k = 0; k < 50 && !wrong; k++) await turn(false);
  for (let k = 0; k < 400 && !wrong && (await turn(true)); k++);
  // (a notice stands for what it says, and for no more)
  if (!wrong) for (const id of new Set(all.map((q) => q.id))) {
    // (one that the operator moved before it was reported is one that nobody said was given up)
    const gone = of(id).filter((q) => q.said).length;
    if ((letters.get(id) ?? 0) < gone && !noticed(id, "dead_letter_again", "dead_letter_after_ack", "message_run_as_copy")) bad(`${gone} reports of ${id}, and ${letters.get(id) ?? 0} dead letters`);
    if (of(id).some((q) => q.over === "acknowledged" && !q.ran) && !noticed(id, "message_not_run")) bad(`an enqueue of ${id} acknowledged that never ran, and no notice`);
  }
  return wrong;
}

// ---- the durable runtime alone: a stop at each point of a run, and a store from before the ledger

interface Run { rt: DurableRuntime; hands: { done(how: string): void }[] }
/** A run of the same moves, stopped at the `k`-th point of its first life and started again from its store: what the host was told in all */
async function stopped(U: Under, k: number): Promise<{ told: string[]; over: boolean }> {
  const gen = await generated({ faults: `${N2}`, props: "property nd: never jobs~DeadLetter" }), store = new U.MemoryStore(), told: string[] = [];
  let left = k, g = 0, w!: Run;
  class Stop extends Error {}
  const stop = (e: unknown): boolean => { for (let x = e as { cause?: unknown } | undefined; x; x = x.cause as never) if (x instanceof Stop) return true; return false; };
  const start = (): void => {
    const mine = ++g, hands: Run["hands"] = [];
    w = { hands, rt: new U.DurableRuntime(gen, { externals, store, generation: g, copies: () => false, transport: (h: never) => { hands.push(h); }, onNotice: () => {}, onUnknown: () => {},
      onViolation: (_e: string, v: { property?: string }) => { told.push(`violated ${v.property}`); }, onBreach: (_e: string, b: string[]) => { told.push(...b.map((x) => x.split(":")[0])); },
      hook: () => { if (mine === 1 && --left === 0) throw new Stop("stopped"); } } as never) };
    w.rt.start();
    w.rt.wake("e");
  };
  const until = (f: () => void): void => { for (;;) { try { f(); return; } catch (e) { if (!stop(e)) throw e; for (;;) { try { start(); break; } catch (x) { if (!stop(x)) throw x; } } } } };
  const o = { key: "#k" };
  until(start);
  const send = (id: string, n: number) => until(() => { next = "nack"; w.rt.receive("e", "jobs", "Job", ["#b"], { ...o, id, delivery: n, ack: () => {} } as never); });
  const settle = () => { for (let n = 0; n < 3; n++) { until(() => { const h = w.hands.shift(); if (h) h.done("taken"); else w.rt.wake("e"); }); } };
  // j is given up by its report, and j2 by the message after it
  send("j", 1); settle(); send("j", 2); settle();
  until(() => { w.rt.deadLetter("e", "jobs", "Job", ["#b"], { ...o, id: "j", ack: () => {} } as never); });
  send("j2", 1); settle(); send("j2", 2); settle(); send("j3", 1); settle();
  until(() => { w.rt.deadLetter("e", "jobs", "Job", ["#b"], { ...o, id: "j9", key: "#9", ack: () => {} } as never); });
  return { told, over: left > 0 };
}
/** what is wrong with the durable runtime, or null */
async function durableAlone(U: Under): Promise<string | null> {
  const whole = (await stopped(U, Infinity)).told, count = (told: string[], x: string) => told.filter((y) => y === x).length, kindsOf = [...new Set(whole)];
  if (count(whole, "violated nd") !== 3 || count(whole, "broker_sends_lost") !== 1) return `a run with no stop tells ${whole.join()}`;
  for (let k = 1; ; k++) {
    const { told, over } = await stopped(U, k);
    if (over) { if (k < 40) return `only ${k - 1} points`; made0.checks += k; break; }
    for (const x of new Set([...kindsOf, ...told])) if (count(told, x) < count(whole, x) || !kindsOf.includes(x)) return `a stop at the point ${k}: the host is told ${x} ${count(told, x)} times, and not ${count(whole, x)} at least`;
  }
  // 9.9: what the version before the ledger stored after the step of the last Nack, whose event it made then: no message, and the delivery in the index
  const gen = await generated({ faults: N1 }), told: string[] = [], hands: Run["hands"] = [], store = new U.MemoryStore();
  const open = (generation: number) => { const rt = new U.DurableRuntime(gen, { externals, store, generation, copies: () => false, transport: (h: never) => { hands.push(h); }, onNotice: () => {}, onBreach: (_e: string, b: string[]) => { told.push(...b); } } as never); rt.start(); return rt; };
  const old = open(1);
  next = "nack";
  old.receive("e", "jobs", "Job", ["#b"], { id: "j", key: "#k", delivery: 1 } as never);
  hands.shift()!.done("taken");
  old.deadLetter("e", "jobs", "Job", ["#b"], { id: "j", key: "#k" });
  const S = store.read("e").state!, p = S.payload as unknown as { inst: string; needs?: string[] }, d = JSON.parse(p.inst) as { broker?: unknown };
  delete d.broker;
  delete p.needs;
  p.inst = JSON.stringify(d);
  store.write("e", S);
  const rt = open(2);
  for (const [id, key, want] of [["j", "#k", "told"], ["j8", "#k", "before_upgrade"], ["j", "#8", "before_upgrade"]]) {
    const got = rt.deadLetter("e", "jobs", "Job", ["#b"], { id, key }), at = `9.9: the report of ${id} of ${key} after the upgrade`;
    made0.checks++;
    if (got.outcome !== "ignored" || got.reason !== want) return `${at} is ${got.outcome} ${got.reason}, and not ignored ${want}`;
    if ((want === "told") !== (told.length === 0)) return `${at}: the host is told ${told.join() || "nothing"}`;
  }
  return null;
}

// ---- one name for two requests (9.8), on the four ways to a broker's port over HTTP

/** a request of a broker's port whose name came before: `J`, its Message-Id; `K`, its Idempotency-Key; both. The values are 12.5, the same in another form, and 13 */
const NAMES: [names: "J" | "K" | "JK", value: string, http: string, durable: string][] = [
  ["J", "12.5", "200", "200"], ["J", "\"12.50\"", "200 replayed", "200 replayed"], ["J", "13", "200 message_id_reused", "200 message_id_reused"],
  ["K", "12.5", "200", "200"], ["K", "\"12.50\"", "200 replayed", "200 replayed"], ["K", "13", "409 runtime.id_reuse", "200 message_id_reused"],
  ["JK", "12.5", "200", "200"], ["JK", "\"12.50\"", "200 replayed", "200 replayed"], ["JK", "13", "200 message_id_reused", "200 message_id_reused"],
];
/** what is wrong with the answers, or null */
async function oneName(U: Under): Promise<string | null> {
  if (!made.has("names")) made.set("names", await loadGenerated(load(`type K = opaque
type P = ordered
contract Deliver { key m: K  message Job(p: P)  message Ack  message Nack  queue 9  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R } }
service S { provides jobs: Deliver max 1  faults { redeliver on jobs } }`, "component C for S { on jobs[m]?Job(p) { send jobs[m]!Nack } }"), tmp, "names"));
  // (the broker never says that it has a Nack)
  const broker = http.createServer(() => {});
  await new Promise<void>((r) => broker.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${(broker.address() as AddressInfo).port}`;
  const gen = made.get("names") as never;
  try {
    for (const kind of ["serveHttp", "serveDurable"] as const) for (const asks of [false, true]) {
      const told: string[] = [], hooks = { onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: () => {}, ...(asks ? { authenticate: () => "broker" } : {}), peers: { jobs: at } };
      const s = (kind === "serveHttp" ? await U.serveHttp(gen, hooks as never, hooks as never) : await U.serveDurable(gen, { ...hooks, store: new U.MemoryStore(), generation: 1, peerAuth: "none" } as never)) as { url: string; close(o?: { stop?: boolean }): Promise<void> };
      try {
        for (const [names, value, ofHttp, ofDurable] of NAMES) {
          told.length = 0;
          const r = await fetch(`${s.url}/v0/${names}/jobs/Job`, { method: "POST", headers: { "content-type": "application/json", "conversation-key": "#k", ...(names.includes("J") ? { "message-id": "n", "delivery-count": "1" } : {}), ...(names.includes("K") ? { "idempotency-key": "n" } : {}) }, body: `{"p":${value}}` });
          const { code } = await r.json() as { code?: string }, reused = told.some((x) => x.startsWith("message_id_reused")), want = kind === "serveHttp" ? ofHttp : ofDurable;
          const got = [r.status, code, r.headers.get("idempotent-replayed") && "replayed", reused && "message_id_reused"].filter(Boolean).join(" ");
          made0.checks++;
          if (got !== want) return `${kind}${asks ? " with authenticate" : ""}, a job named by ${[...names].map((x) => (x === "J" ? "Message-Id" : "Idempotency-Key")).join(" and ")} with the value ${value}: ${got}, and not ${want}`;
        }
      } finally { broker.closeAllConnections(); await s.close({ stop: true }); }
    }
    return null;
  } finally { broker.closeAllConnections(); broker.close(); }
}
const made0 = { checks: 0 };

// ---- the mutations

const I = "runtime/index.ts" as Mutation["file"], DU = "runtime/durable/index.ts";
const m = (name: string, from: string, to: string, file: string = I): Mutation => ({ name, file: file as Mutation["file"], from, to });
const MUTATIONS: Mutation[] = [
  m("L1 sets nothing for a rejected message", "  private arrived(c: Conv, i: number, head: Msg, a: Arrival): void {\n", "  private arrived(c: Conv, i: number, head: Msg, a: Arrival): void {\n    if (a.is === \"new\" && c.o === 1) return;\n"),
  m("a hole is not counted: it spends no loss", "    if (a.holes) this.holes(L, i, a.holes, true);\n", ""),
  m("a hole is not told", "    if (missed) this.tell(inst, fresh, \"broker_sends_lost\"", "    if (missed < 0) this.tell(inst, fresh, \"broker_sends_lost\""),
  m("L2: a count that is not greater is a new send", "d !== undefined && kept?.d !== undefined && d <= kept.d) {", "d !== undefined && kept?.d !== undefined && d < kept.d) {"),
  m("L3 reads an unsettled Ack as taken after the last send", "      if (ack && N !== undefined && (c.nk! >= N || this.hasFault(i, \"loss\"))) return", "      if (ack && N !== undefined && this.hasFault(i, \"loss\")) return"),
  m("L3 infers a dead letter with a send left", "      else if (N !== undefined && !this.holes(L, i, lost, false)) {", "      else if (N !== undefined) {"),
  m("L3 infers no dead letter", "      else if (N !== undefined && !this.holes(L, i, lost, false)) {", "      else if (N !== undefined && c.nk! > N + 1) {"),
  m("L3: the sends that were lost before a dead letter spend no loss", "        this.holes(L, i, lost, true);\n        inferred", "        inferred"),
  m("L3: the next message waits only where all the sends came", "(c.nk! >= N || this.hasFault(i, \"loss\"))) return", "c.nk! >= N) return"),
  m("L3: an Ack that is off its queue is forgotten", " || [...L.ans.values()].some((a) => a.off === qk && a.ack && this.isHeld(kept, a)), old", ", old"),
  m("L3: the next message shows a receipt on any port", "id !== undefined && held?.id !== undefined && this.exact(i)", "id !== undefined && held?.id !== undefined"),
  m("L4 runs the job again without dup", "      if (done && !dup) return answer({ outcome: \"ignored\", reason: \"acknowledged\" });\n", ""),
  m("L4 tells a breach of a send that crossed the Ack", "this.holes(L, i, d - done.d - 1, false))", "this.holes(L, i, d - done.d, false))"),
  m("L4 tells no false count", "this.holes(L, i, d - done.d - 1, false))", "this.holes(L, i, 0, false))"),
  m("L4 lets two sends cross", "this.holes(L, i, d - done.d - 1, false))", "this.holes(L, i, d - done.d - 2, false))"),
  m("the state keeps what a contract timeout took off", "      if (this.redelivers(i)) this.outQueue(r.state, i, key).splice(0, gone.length);\n", ""),
  m("L3: the Ack of a message that is over stays on its way", "    if (over !== undefined) after.splice(", "    if (over === null) after.splice("),
  m("L5: a Nack of an earlier delivery is the last", "    if (N === undefined || a.d < N) return null;", "    if (N === undefined || c.nk! < N) return null;"),
  m("L5: a lost Ack ends the message", "    if (how === \"lost\") return null;\n    if (a.ack) {", "    if (a.ack) {"),
  m("L5: a stale Ack ends the message", "      if (!a || m.g || (a.ack && x !== xs[xs.length - 1])) continue;", "      if (!a || (a.ack && x !== xs[xs.length - 1])) continue;"),
  m("L5: a later answer that settled says that an earlier Ack was taken", "      if (!a || m.g || (a.ack && x !== xs[xs.length - 1])) continue;", "      if (!a || m.g) continue;"),
  m("L5: a last Nack that is not known does not wait for an Ack on its way", "    if (how === \"unknown\" && [...L.ans.values()]", "    if (how === null && [...L.ans.values()]"),
  m("an answer is about whatever message has its names", "    if (kept?.e !== undefined && a.e !== undefined) return kept.e === a.e;\n", ""),
  m("the answer names the message, and not the delivery", "        const a = inst.broker!.work.get(qk) ?? { d: 1 };", "        const a = { ...(inst.broker!.work.get(qk) ?? {}), d: 1 };"),
  m("L6 makes the event twice", "    if (was && (was.how === \"dead\" ||", "    if (was && (was.how === \"dropped\" ||"),
  m("a false report is believed", "    if (!twice && overOf(L.done, i, id, enq)) {", "    if (!twice && overOf(L.done, i, id, enq) && reason !== \"limit\") {"),
  m("a report that comes after the next message makes its event", "    if (was?.how === \"presumed\" && was.q === undefined) {", "    if (was?.how === \"ack\" && was.q === undefined) {"),
  m("a report that comes after the next message is not told", "      else this.note(inst, fresh, \"dead_letter_after_ack\"", "      else if (fresh === null) this.note(inst, fresh, \"dead_letter_after_ack\""),
  m("a report before all the sends leaves no hole", "      const n = kept?.d === undefined ? 0 : Math.max(0, N! - kept.d);", "      const n = 0;"),
  m("the monitor of a violated property moves", "{ all.push(pr.name); s.mon[i] = mon; if (s.tc) s.tc[i] = tc!; }", "all.push(pr.name);", "run/step.ts"),
  m("the other monitors do not move", "all.push(pr.name); s.mon[i] = mon; if (s.tc) s.tc[i] = tc!; }", "all.push(pr.name); s.mon[i] = mon; if (s.tc) s.tc[i] = tc!; } else s.mon[i] = mon;", "run/step.ts"),
  m("those given up share the list of those acknowledged", "those = x.how === \"ack\" ? l.done : l.dead;", "those = x.how === \"ack\" ? l.done : l.dead;\n  if (l.done.size + l.dead.size > OVER_KEEP) for (const o of l.dead.keys()) { l.dead.delete(o); break; }", "runtime/broker.ts"),
  m("a dead message sent again is a late copy", "      arrival = done || copy ? {", "      if (dead) return first(dead.first);\n      arrival = done || copy ? {"),
  m("no smaller count is new work while the message is held", "    return d !== undefined && kept.d !== undefined && d < kept.d &&", "    return d === null && kept.d !== undefined && d < kept.d &&"),
  m("the last count again is new work while the message is held", "    return d !== undefined && kept.d !== undefined && d < kept.d &&", "    return d !== undefined && kept.d !== undefined && d <= kept.d &&"),
  m("a second report of a dead message is not told", "      else if (enq === undefined && !this.holes(L, i, N!, false)) this.note(", "      else if (enq === null && !this.holes(L, i, N!, false)) this.note("),
  m("a second report is told where no send can have been lost", "      else if (enq === undefined && !this.holes(L, i, N!, false)) this.note(", "      else if (enq === undefined) this.note("),
  m("a report that names its enqueue is told", "      else if (enq === undefined && !this.holes(L, i, N!, false)) this.note(", "      else if (!this.holes(L, i, N!, false)) this.note("),
  m("the first report after an inferred dead letter is told", "        if (gone) gone.inferred = 1;\n", ""),
  m("no smaller count is new work after an Ack", "    if (d < x.d && !this.hasFault(i, \"dup\")) return \"new\";\n", ""),
  m("what crossed the Ack is new work", "    if (d < x.d && !this.hasFault(i, \"dup\")) return", "    if (!this.hasFault(i, \"dup\")) return"),
  m("a send that was answered as a retry counts as lost", "d - 1 - (x.d < d ? 1 : 0), false)", "d - 1, false)"),
  m("what may be a new enqueue is not told", "? \"maybe\" : \"over\";", "? \"over\" : \"over\";"),
  m("a copy of a dead message is new work", "      const copy = !!dead && dup && is !== \"new\";", "      const copy = false;"),
  m("a copy of a dead message is not told", "      if (copy && is === undefined &&", "      if (copy && is === null &&"),
  m("one id for two messages is not seen", "    if (over?.c !== undefined && over.c !== c) return true;\n", ""),
  m("one id for two messages is not seen while the first is held", "    for (const [k, x] of L.kept) if (x.c !== undefined && x.c !== c &&", "    for (const [k, x] of L.kept) if (x.c === null &&"),
  m("the enqueue is not read", "  const x = those.get(overKey(i, id, enq)) ?? ", "  const x = (enq !== undefined ? overOf(those, i, id) : undefined) ?? those.get(overKey(i, id, enq)) ?? ", "runtime/broker.ts"),
  m("the refusal past `max` is not told", "      this.tell(inst, fresh, \"broker_places\"", "      if (key === null) this.tell(inst, fresh, \"broker_places\""),
  m("no refusal past `max`", "&& this.placesOf(inst, i).places === 0) {", "&& this.placesOf(inst, i).places < 0) {"),
  m("a dead letter frees the place", "    return { places: Math.max(0, this.sem.max(i) - inst.state.cv![i].filter((c) => c.o === 1).length)", "    return { places: Math.max(0, this.sem.max(i) - inst.state.cv![i].filter((c) => c.o === 1 && !!c.rd).length)"),
  m("a conversation at rest is left out of its own key's step", "    const c = inst.broker!.rest.get(qk);\n    if (!c) return;", "    const c = inst.broker!.rest.get(qk);\n    if (c) return;"),
  m("the conversations at rest stay in the state", "    this.toRest(inst);\n  }", "  }"),
  m("9.9: no mark of the time before", "    L.from = 0;\n", ""),
  m("9.9: a converted message has a hole", "        L.kept.set(qk, id !== undefined ? { id } : {});", "        L.kept.set(qk, { ...(id !== undefined ? { id } : {}), d: 0 });"),
  m("9.2: an Ack that settles as unknown was taken", "{ how: how === \"taken\" ? \"ack\" : \"presumed\", d: kept!.d", "{ how: \"ack\", d: kept!.d"),
  m("L5: what settles off its queue does nothing", "    const got = c && this.settles(inst, i, qk, c, a, how);", "    const got = null as \"over\" | null;"),
  m("9.4: a message that expired leaves the broker where it was", "        this.atStart(inst, i, qk);\n        dropped();", "        dropped();"),
  m("9.9: the response index is not read", "      if (indexed) return", "      if (indexed && fresh === null) return"),
  m("9.9: the index is read for another conversation", " && canonical(e.conv) === canonical(this.convOf(port, o.key)))", ")", DU),
  m("what a dead letter broke is told once at most", "...brokenIn(c, o.broke ?? [])];", "];", DU),
  m("9.7: an answer that is sent again to a broker is counted as a copy", "      if (again && !this.opts.copies && this.fromBroker(u.queue.port)) asked = false;\n", "", DU),
  m("9.8: one name for two jobs: the record of the first answers, over serveHttp", "if (was && !(broker && mid !== undefined &&", "if (was && !(broker && mid === \"\" &&", "runtime/http.ts"),
  m("9.8: one name for two jobs: the record of the first answers, with authenticate", "if (was && !(send && named !== undefined &&", "if (was && !(send && named === \"\" &&", "runtime/http-frontend.ts"),
  m("9.8: one name for two jobs: the response index refuses the second", "      if (!again) { if (inp?.content)", "      if (inp) { if (inp.content)", DU),
  m("9.8: a report is answered from the record of the delivery, over serveHttp", "kept(JSON.stringify([entity, port]), report ? {} : names,", "kept(JSON.stringify([entity, port]), names,", "runtime/http.ts"),
  m("9.8: a report is answered from the record of the delivery, with authenticate", "ended ? {} : { idem, retry }", "{ idem, retry }", "runtime/http-frontend.ts"),
  m("9.8: the answer of a delivery that made no step is kept, over serveHttp", "if (!(broker && noStep(d))) keep(", "keep(", "runtime/http.ts"),
  m("9.8: the answer of a delivery that made no step is kept, with authenticate", "if (!(send && noStep(d))) keep(", "keep(", "runtime/http-frontend.ts"),
  m("9.9: a unit is refused by the runtime", "      if (unit && runtime.inner.service.broker", "      if (!unit && runtime.inner.service.broker", "runtime/http.ts"),
];

/** the walks of each kind */
const RUNS = 150;
let failures = 0;
const list = scripts.filter((x) => MUTATE || !ONLY || x.name.includes(ONLY));
try {
  if (!MUTATE) {
   for (const x of list) {
    const bad: string[] = [];
    for (const host of HOSTS) { const w = await play(OURS, x, host); if (w.length) bad.push(`       ${host}: ${w.slice(0, 3).join("; ")}`); }
    if (bad.length) failures++;
    console.log(`  ${bad.length ? "FAIL" : "ok  "} ${x.name}${bad.length ? `\n${bad.join("\n")}` : ""}`);
   }
    for (const c of WALKS.filter((x) => !ONLY || `walk: ${x.name}`.includes(ONLY))) {
      const all: string[] = [];
      for (let k = 1; k <= RUNS; k++) { const w = await walk(OURS, c, k); if (w) all.push(`run ${k}: ${w}`); }
      made0.checks += RUNS;
      if (all.length) failures++;
      console.log(`  ${all.length ? "FAIL" : "ok  "} walk: ${c.name}${all.length ? `: ${all.length} of ${RUNS} runs\n       ${all[0].slice(0, 1500)}` : ""}`);
    }
    const alone = ONLY && !"durable alone".includes(ONLY) ? null : await durableAlone(OURS);
    if (alone) failures++;
    if (alone !== null || !ONLY || "durable alone".includes(ONLY)) console.log(`  ${alone ? "FAIL" : "ok  "} the durable runtime alone: a stop at each point, and a store from before the ledger${alone ? `\n       ${alone}` : ""}`);
    const names = ONLY && !"one name for two requests".includes(ONLY) ? null : await oneName(OURS);
    if (names) failures++;
    if (names !== null || !ONLY || "one name for two requests".includes(ONLY)) console.log(`  ${names ? "FAIL" : "ok  "} one name for two requests, over HTTP${names ? `\n       ${names}` : ""}`);
  } else {
    // (a script that fails without a mutation would say that each one is found)
    for (const x of scripts) for (const host of HOSTS) { const [w] = await play(OURS, x, host); if (w) throw new Error(`without a mutation, ${x.name}, ${host}: ${w}`); }
    await eachMutant(MUTATIONS.filter((m) => !ONLY || m.name.includes(ONLY)), async (m, _c, loadFile) => {
      const from = async (f: string) => (await loadFile(f)) as Under, U: Under = { ...(await from("runtime/http.ts")), ...(await from("runtime/store/memory.ts")), ...(await from("runtime/durable/index.ts")), ...(await from(I)) };
      watched(U);
      let why = "";
      // (every script in process first: that finds most of them, and takes no network)
      for (const hosts of [HOSTS.slice(0, 2), HOSTS.slice(2)]) for (const x of scripts) for (const host of hosts) if (!why) { const [w] = await play(U, x, host); if (w) why = `${host}, ${x.name}: ${w}`; }
      why ||= (await oneName(U)) ?? "";
      why ||= (await durableAlone(U)) ?? "";
      for (const c of WALKS) for (let k = 1; !why && k <= RUNS; k++) why = (await walk(U, c, k)) ?? "";
      if (!why) failures++;
      console.log(`  ${why ? "ok  " : "FAIL"} mutation "${m.name}": ${why.slice(0, 260) || "every script passes"}`);
    }, true, false);
  }
  if (!list.length && !["durable alone", "one name for two requests"].includes(ONLY) && !WALKS.some((x) => `walk: ${x.name}`.includes(ONLY))) { failures++; console.log(`  FAIL no script is named ${ONLY}`); }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} FAILED` : MUTATE ? `\n${MUTATIONS.filter((m) => !ONLY || m.name.includes(ONLY)).length} mutations each fail a script` : `\nthe runtime answers its broker by section 9: ${list.length} scripts, ${made0.checks} checks`);
process.exit(failures ? 1 : 0);
