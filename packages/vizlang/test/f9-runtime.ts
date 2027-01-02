// F9' in the runtime (docs/design/f9-redelivery-proof.md, section 9), row by row: each script plays the broker and its adapter by hand, against the
// answers, the events, the breaches and the names on the answers to the broker that the section gives. On seven hosts: the runtime in process; the same,
// stored and read again after each move; `serveHttp` and `serveDurable` over HTTP; `serveDurable` started again from its store after each move; and the
// two adapters with `authenticate`, whose requests ../src/runtime/http-frontend.ts checks and answers.
//   tsx test/f9-runtime.ts [part of a script's name]
//   tsx test/f9-runtime.ts --mutations [name]      each on every host, until one finds it
//   --shard K/N    with either: the K-th of N parts of the scripts, or of the mutations; what is no script (the walks, the durable runtime alone) is in the first
// The walks of a broker against the model's states are those of durable-l0.ts, peer-worlds.ts and honest-peers.ts.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { Engine } from "../src/runtime/store/engine/index.js";
import { DurableRuntime } from "../src/runtime/durable/index.js";
import { serveDurable, serveHttp } from "../src/runtime/http-store.js";
import { type InstanceData, type Outbound, Runtime } from "../src/runtime/index.js";
import { partOf } from "./durable-args.js";
import { type Mutation, eachMutant } from "./mutant.js";
import { Emu } from "./durable-engine-fs.js";

const args = process.argv.slice(2), sharded = args.indexOf("--shard"), SHARD = sharded < 0 ? null : args.splice(sharded, 2)[1] ?? "";
const MUTATE = args[0] === "--mutations", ONLY = args[MUTATE ? 1 : 0];
if (SHARD !== null && ONLY) throw new Error("--shard takes a part of all the scripts, or of all the mutations, and no name");
/** the part `--shard K/N` of a list, or all of it */
const part = <T>(all: T[]): T[] => (SHARD === null ? all : partOf(all, SHARD).list);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-f9rt-"));

// ---- the programs

const program = (o: { faults: string; max?: number; props?: string; back?: string; /** where the `Ack` leads, and the component waits 1 s at most (`late`) */ fin?: string; dedup?: boolean; /** the component waits 1 s at most in `back` */ late?: true; /** the component sends a More before its Ack */ more?: true; /** the queues keep no order */ loose?: true; /** after a Nack, which leads to `back`, the component may send an Ack */ regret?: true; /** (with `regret`) it sends a Nack before its Ack, in one step */ both?: true; /** (with `both`) and a More between them */ mid?: true; /** in one step it sends its Ack and then a Nack */ undo?: true; /** after the Ack the broker waits for a More, and then another message comes, and not a Job; "fin": it comes at once */ two?: true | "fin"; /** the host has no `onViolation` */ mute?: true; /** the component can open the conversation, and `Go` does it */ opens?: true }) => ({
  svc: `type K = opaque
type B = opaque
contract Deliver { key m: K  message Job(b: B)  message Ack  message Nack${o.late ? "  message Late" : ""}${o.more || o.mid || o.two === true ? "  message More" : ""}${o.two ? "  message Fin(b: B)" : ""}${o.opens ? "  message Hello" : ""}  queue ${o.regret ? 20 : 2}${o.loose ? "  order none" : ""}  protocol { initial R  R ? Job -> W${o.opens ? "  R ! Hello -> O  O ? Job -> W" : ""}${o.more ? "  W ! More -> W" : ""}${o.mid ? "  P ! More -> P" : ""}${o.undo ? "  U ! Nack -> R" : ""}  W ! Ack -> ${o.undo ? "U" : o.two ? `F  ${o.two === "fin" ? "F ? Fin -> E" : "F ! More -> H  H ? Fin -> E"}  E ! Ack -> R` : o.fin ?? "D"}  W ! Nack -> ${o.back ?? "R"}${o.back ? `  ${o.back} ? Job -> W` : ""}${o.regret ? `  ${o.back} ! Ack -> R` : ""}${o.late ? `  ${o.fin ?? o.back} after 1s ? Late -> G` : ""} } }
contract Ctl { message Go(m: K)  message Ok  protocol { initial I  I ? Go -> A  A ! Ok -> I } }
service S { provides jobs: Deliver${o.dedup ? " dedup" : ""} max ${o.max ?? 2}  provides ctl: Ctl  external ack(m: K): bool  external nack(m: K): bool
  faults { ${o.faults} }
  ${o.late ? "time { timer lag 50ms }" : ""}
  ${o.props ?? ""} }`,
  comp: `component C for S {
  on jobs[m]?Job(b) { if ack(m) { ${o.more ? "send jobs[m]!More " : ""}${o.both ? "send jobs[m]!Nack " : ""}${o.mid ? "send jobs[m]!More " : ""}send jobs[m]!Ack${o.undo ? " send jobs[m]!Nack" : ""} } else { if nack(m) { send jobs[m]!Nack } } }
${o.late ? "  on jobs[m]?Late { }\n" : ""}${o.two ? "  on jobs[m]?Fin(b) { if ack(m) { send jobs[m]!Ack } }\n" : ""}  on ctl?Go(m) { ${o.opens ? "send jobs[m]!Hello" : "if ack(m) { send jobs[m]!Ack } else { send jobs[m]!Nack }"} send ctl!Ok }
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
interface Answer { id: string; msg: string; key?: string; of?: string; enq?: string; rec?: string; nth?: string; stale?: string; places?: string }
interface Named { peer?: true; /** how many answers its record has, of a message that is answered from it: they are sent again */ again?: number; n?: number; key?: string; b?: string; enq?: string; /** the broker's receipt of the delivery */ rec?: string; reason?: string; msg?: string }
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
  http?: true; /** its answers have no events (`authenticate`), so no `inferred`: the notice that says so is read as part of the answer */ hides?: true;
  /** the run starts again after each move */
  starts?: true;
  /** it takes requests with the fencing headers of a VIZ peer (`Named.peer`) */
  fences?: true;
  /** `serveDurable` only: a unit of one message */
  unit?(): Promise<number>;
  /** in process only: the stored instance, and one put in its place */
  data?(): InstanceData;
  /** in process only: what the trace has in `losses`: a message of the component, or what the broker calls one of its own */
  lost?(): string[];
  put?(d: InstanceData): void;
  /** the run ends, and the next one on what it stored has another version of the program */
  becomes?(p: Program): Promise<void>;
  /** in process only: the contract timeout of the component, which waits (`late`) */
  expire?(): Promise<void>;
  close(): Promise<void>;
}
/** what the component's next steps do. (The hosts play a script one after the other: they share it) */
let next: "ack" | "nack" | "later" | "throw" | /** its external gives no boolean: the step is refused */ "refuse" = "ack";
const externals = { ack: () => { if (next === "throw") throw new Error("the database is down"); return next === "refuse" ? 7 as never : next === "ack"; }, nack: () => next === "nack" };
const eventText = (e: { port: string; dir: string; msg: string }) => `${e.port}${e.dir}${e.msg}`;
const heads = (p?: { places: number; at: number }) => p && `${p.places}; at=${p.at}`;

/** the runtime under test: ours, or the copy that a mutation is in (its adapters, and not only its steps) */
interface Under { Runtime: typeof Runtime; DurableRuntime: typeof DurableRuntime; MemoryStore: typeof MemoryStore; Engine: typeof Engine; serveHttp: typeof serveHttp; serveDurable: typeof serveDurable }
const OURS: Under = { Runtime, DurableRuntime, MemoryStore, Engine, serveHttp, serveDurable };

const ABOUT = /: (message_not_run|message_run_as_copy|dead_letter_after_ack|dead_letter_again|dead_letter_out_of_order|dead_letter_inferred|acknowledged_dead|answer_in_time|broker_sends_lost|broker_sends|broker_places|message_id_reused|message_replaced|message_dropped|acknowledged_again|ack_refused|nack_refused|report_before_upgrade): |broke the property/;
async function inProcess({ Runtime: R }: Under, p: Program, stored: boolean): Promise<Host> {
  const notices: string[] = [], onNotice = (text: string) => { if (ABOUT.test(text)) notices.push(text); };
  const breaches: string[] = [], violations: string[] = [], answers: Answer[] = [], lines: string[] = [], /** the entries of the trace that count a loss past the budget, and have no breach of it */ silent: string[] = [];
  let gen = await generated(p), clock = 1000;
  const opts = {
    ...(p.late ? { clock: () => clock, schedule: () => {} } : {}), externals, onNotice, trace: (l: string) => { lines.push(l); const e = JSON.parse(l) as { losses?: { over?: number; finding?: string }[]; notes?: string[] }; if (e.losses?.some((x) => x.over && !x.finding) && !e.notes?.some((x) => x.includes("This breach was told before"))) silent.push(l); }, onBreach: (_e: string, b: string[]) => { breaches.push(...b); }, ...(p.mute ? {} : { onViolation: (_e: string, v: { property?: string }) => { violations.push(v.property ?? "?"); } }),
    output: (o: Outbound) => {
      went.set(o.ref ?? o.id, o.msg);
      if (o.port === "jobs") answers.push({ id: o.ref ?? o.id, msg: o.msg, key: o.key as string, of: o.answers?.id, enq: o.answers?.enqueued, ...(o.answers?.receipt !== undefined ? { rec: o.answers.receipt } : {}), nth: o.answers && String(o.answers.delivery), stale: o.answers && String(o.answers.stale), places: heads(o.places) });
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
  const again = (now = stored) => {
    for (const id of done.splice(0)) rt.settle("e", "ctl", id);
    alike();
    if (!now) return;
    const d = JSON.parse(JSON.stringify(rt.exportInstance("e")));
    rt = new R(gen, opts as never);
    rt.importInstance("e", d);
  };
  const ask = async (f: () => { outcome: string; reason?: string; replayed?: true; violated?: string[]; inferred?: unknown; places?: { places: number; at: number }; events: { port: string; dir: string; msg: string }[] }): Promise<Got> => {
    let d: ReturnType<typeof f>;
    try { d = f(); } catch (e) { if (next === "throw") { again(); return { outcome: "error", events: [] }; } if ((e as Error).name === "BadMessage" || e instanceof TypeError || /BadMessage/.test(String((e as Error).constructor.name))) return { outcome: "bad", events: [] }; throw e; }
    again();
    return { outcome: d.outcome, ...(d.reason ? { reason: d.reason } : {}), ...(d.replayed ? { replayed: true } : {}), ...(d.violated ? { violated: d.violated } : {}), ...(d.inferred ? { inferred: d.inferred } : {}), places: heads(d.places), events: d.events.map(eventText) };
  };
  return {
    answers, breaches, violations, notices,
    send: (id, o = {}) => ask(() => rt.receive("e", "jobs", o.msg ?? "Job", [o.b ?? "#b"], { ...(id ? { id } : {}), key: o.key ?? "#k", ...(o.n !== undefined ? { delivery: o.n } : {}), ...(o.enq ? { enqueued: o.enq } : {}), ...(o.rec ? { receipt: o.rec } : {}) }) as never),
    report: (id, o = {}) => ask(() => rt.deadLetter("e", "jobs", o.msg ?? "Job", [o.b ?? "#b"], { ...(id ? { id } : {}), key: o.key ?? "#k", ...(o.n !== undefined ? { delivery: o.n } : {}), ...(o.enq ? { enqueued: o.enq } : {}), ...(o.reason ? { reason: o.reason } : {}) } as never) as never),
    async go(key = "#k") { rt.receive("e", "ctl", "Go", [key], {}); again(); },
    async settle(how = "taken") { const a = answers.shift(); if (!a) throw new Error("no answer to settle"); rt.settle("e", "jobs", a.id, how as never); again(); },
    async places() { const x = rt.places("e", "jobs"); return `${x.places}; at=${x.at}`; },
    data: () => JSON.parse(JSON.stringify(rt.exportInstance("e"))),
    lost: () => lines.flatMap((l) => ((JSON.parse(l) as { losses?: { id?: string }[] }).losses ?? []).map((x) => went.get(x.id!) ?? x.id ?? "?")),
    put(d) { rt = new R(gen, opts as never); rt.importInstance("e", d); },
    async becomes(other) { gen = await generated(other); again(true); },
    async expire() {
      clock += 1000;
      const t = rt.exportInstance("e")!.due.map(([, x]) => x).find((x) => "msg" in x && x.msg === "Late") as { port: string; msg: string; generation: number; key?: string }, got = rt.timeout("e", t.port, t.msg, t.generation, t.key).outcome;
      if (got !== "received") throw new Error(`the timeout is ${got}`);
      again();
    },
    async close() { if (silent.length) throw new Error(`a loss past the budget is counted, and told to nobody: ${silent[0].slice(0, 400)}`); },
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
  const breaches: string[] = [], violations: string[] = [], notices: string[] = [];
  let gen = await generated(p);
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
      else answers.push({ id: one("message-id")!, msg, key: one("conversation-key"), of: one("answers-id"), enq: one("answers-enqueue"), ...(one("answers-receipt") !== undefined ? { rec: one("answers-receipt") } : {}), nth: one("answers-delivery"), stale: one("answers-stale"), places: one("places"), res });
    });
  });
  await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(peer.address() as AddressInfo).port}`, peers = { jobs: base, ctl: base };
  let asked = 0, posts = 0;
  const ids = new Set<string>();
  // (a run tells at its start what the one before could not note that it told. Any other notice of the same text is another one)
  let starting = false;
  const every: string[] = [];
  // (`serveDurable` has it among its options, which are one object; `serveHttp` among those of the adapter, its last)
  const auth = asks ? { authenticate: () => { asked++; return "broker"; } } : {};
  const hooks = { externals,
    // (a run that ends before it could note that it told one tells it again)
    onBreach: (_e: string, b: string[]) => { breaches.push(...b.filter((x) => !breaches.includes(x) && !OTHER.test(x))); }, ...(p.mute ? {} : { onViolation: (_e: string, v: { property?: string }, _d: unknown, id?: string) => { if (id === undefined || !ids.has(id)) violations.push(v.property ?? "?"); if (id !== undefined) ids.add(id); } }), onNotice: (text: string) => { if (ABOUT.test(text) && !(starting && every.includes(text))) { notices.push(text); every.push(text); } }, onLost: () => {} };
  // (a run that starts again may hand over its reply on `ctl` once more, which is no broker's port: it counts that as a copy)
  const OTHER = /^the unit U:\d+:ctl:/, store = new U.MemoryStore();
  let generation = 0;
  const open = async () => { starting = true; try { return await opened(); } finally { starting = false; } };
  const opened = async () => (kind === "http" ? await U.serveHttp(gen, hooks as never, { ...auth, peers, retryDelay: 20, onLost: () => {} } as never)
    : await U.serveDurable(gen, { ...hooks, ...auth, store, generation: ++generation, peerAuth: "none", peers, attempts: 1000, retryDelay: 20, timeout: 30_000 } as never)) as { url: string; close(o?: { stop?: boolean }): Promise<void> };
  let rt = await open();
  /** gives up after 5 s and 500 turns: a machine that stood still for the 5 s has given its answers few turns to come in */
  async function wait(f: () => boolean | Promise<boolean>, what: string): Promise<void> { for (let t = Date.now(), turns = 0; !(await f()); turns++, await new Promise((r) => setTimeout(r, 2))) if (Date.now() - t > 5000 && turns > 500) throw new Error(`waited 5 s for ${what}`); }
  const again = async (now = kind === "restarted") => {
    if (!now) return;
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
    const had = notices.length;
    // (a request that is refused for its form reaches no runtime)
    last = { events: [] };
    const res = await fetch(`${rt.url}/v0/e/jobs/${o.msg ?? "Job"}${where}`, { method: "POST", body: JSON.stringify({ b: o.b ?? "#b" }),
      headers: { "content-type": "application/json", ...(id ? { "message-id": id, "idempotency-key": id } : {}), "conversation-key": o.key ?? "#k", ...(o.n !== undefined ? { "delivery-count": String(o.n) } : {}), ...(o.enq ? { "enqueue-id": o.enq } : {}), ...(o.rec ? { "delivery-receipt": o.rec } : {}), ...(o.reason ? { reason: o.reason } : {}), ...(o.peer ? { "viz-store": "s", "viz-generation": "1" } : {}) } });
    const body = (await res.json()) as Got & { events?: { port: string; dir: string; msg: string }[] };
    // (behind `authenticate` an answer has no events: they are read where the runtime gave them)
    if (asks) body.events = last.events as never;
    const text = (body.events ?? []) as unknown as { port: string; dir: string; msg: string }[];
    const replayed = res.headers.get("idempotent-replayed") === "true";
    // (a step that is refused sends nothing, and its answer has its events)
    if (!replayed && body.outcome !== "violation") owe(o.key ?? "#k", text.filter((e) => e.port === "jobs" && e.dir === "!").length + (body.outcome === "replayed" ? o.again ?? 0 : 0));
    await arrived();
    await again();
    if (asks && last.inferred) {
      // (the event that this answer leaves out is told by a notice, of the step that was taken or of the one that was not)
      const at = notices.findIndex((t, k) => k >= had && t.includes(": dead_letter_inferred: "));
      if (at >= 0) { body.inferred = last.inferred; if (notices[at].includes("the step of that next message was taken")) notices.splice(at, 1); }
    }
    return { status: res.status, outcome: res.status === 400 || res.status === 404 ? "bad" : body.outcome, ...(body.reason ? { reason: body.reason } : {}), ...(replayed ? { replayed: true } : {}), ...(body.violated ? { violated: body.violated } : {}), ...(body.inferred ? { inferred: body.inferred } : {}), ...(res.headers.get("places") ? { places: res.headers.get("places")! } : {}), events: text.map(eventText) };
  };
  const places = async () => { const x = (await (await fetch(`${rt.url}/v0/e/jobs/~places`)).json()) as { places: number; at: number; error?: string }; if (x.error) throw new Error(x.error); return `${x.places}; at=${x.at}`; };
  return {
    answers: answers as Answer[], breaches, violations, notices, places, http: true, ...(asks ? { hides: true as const } : {}), ...(kind !== "http" ? { fences: true } : {}), ...(kind === "restarted" ? { starts: true } : {}),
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
      // (an answer that the record gives again has the id of the first, and waits behind it: when it comes, the first has settled)
      await wait(() => answers.some((x) => x !== a && x.id === a.id && x.res) || settled(rt, a.id), "the answer to settle");
      await arrived();
      await again();
    },
    async cut() {
      const a = answers[0], was = a.res!;
      delete a.res;
      was.destroy();
      await arrived();
    },
    ...(kind !== "http" ? { becomes: async (other: Program) => { gen = await generated(other); await again(true); }, unit: async () => (await fetch(`${rt.url}/v0/e/jobs`, { method: "POST", headers: { "content-type": "application/json", "conversation-key": "#k" }, body: '{"messages":[{"message":"Job","id":"u","fields":{"b":"#b"}}]}' })).status } : {}),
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
/** the same with no reason, which not every host gives for a message that its protocol rejects */
const short = (g: Got) => say({ ...g, reason: undefined });
const kinds = (h: Host) => h.breaches.map((b) => b.split(":")[0]).join();
const N1 = "redeliver on jobs, dead_letter 1 on jobs", N2 = "redeliver on jobs, dead_letter 2 on jobs", N3 = "redeliver on jobs, dead_letter 3 on jobs";
const LETTER = "jobs~DeadLetter";
/** A script written as its moves, each with what the host is told at it (`>`, breaches and notices; else nothing; `*`, a notice of a breach that was told before). `j#2:ack@e`: the send 2 of j, of the enqueue e, whose step sends an Ack, or fails (`throw`);
 *  `go`, `goNack`: a later step sends an Ack, or a Nack; `!j/purged@e`: a report; `taken`, `unknown`, `lost`: how the first answer settles */
/** (`waits`: the moves over HTTP, where the second answer waits behind the first: the broker does not have it, and it cannot be why the broker does not know the first) */
const scene = (name: string, p: Program, all: string, waits = all): Script => ({ name, p, async run(h, is) {
  const moves = h.http ? waits : all;
  const kind = (x: string) => `${/(?:^|: )(\w+): /.exec(x)![1]}${x.includes("This breach was told before") ? "*" : ""}`;
  let b = h.breaches.length, n = h.notices.length;
  for (const [k, x] of moves.split(" ").entries()) {
    const [move, want = ""] = x.split(">"), [mv, enq] = move.split("@"), of = enq ? { enq } : {}, m = /^(\w+)#(\d+):(\w+)$/.exec(mv);
    if (m) { next = m[3] as typeof next; await h.send(m[1], { n: +m[2], ...of }); }
    else if (mv[0] === "!") { const [id, reason] = mv.slice(1).split("/"); await h.report(id, { ...of, ...(reason ? { reason } : {}) }); }
    else if (mv === "go" || mv === "goNack") { next = mv === "go" ? "ack" : "nack"; await h.go(); }
    else await h.settle(mv as How);
    is([...h.breaches.slice(b).map(kind), ...h.notices.slice(n).map(kind)].join(), want, `the move ${k + 1} of ${moves}`);
    b = h.breaches.length; n = h.notices.length;
  }
} });
/** the moves `all`, at which nothing is told, and then `rest` on the next version of the program. (`serveHttp` keeps nothing that a later run could have) */
const swap = (name: string, p: Program, all: string, then: Program, rest: string): Script => ({ name, p, async run(h, is) {
  if (!h.becomes) return;
  await scene("", p, all).run(h, is);
  await h.becomes(then);
  await scene("", then, rest).run(h, is);
} });
const N5 = "redeliver on jobs, dead_letter 5 on jobs";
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
    is(kinds(h), "answer_in_time", "the Ack of the step that took the last delivery did not come in time (9.4)");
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
  { name: "each message has its own count: the first Nack of a job, after another job of the key had a Nack, is not its last", p: { faults: N2 }, async run(h, is) {
    // (j2 after a Nack of j1 alone, and j3 after one of j2, which the broker of the model does not do: a breach each time. And j4 after a Nack and an Ack of j3, as it does)
    next = "nack";
    is(say(await h.send("j1", { n: 1 })), "received", "j1");
    await h.settle();
    is(say(await h.send("j2", { n: 1 })), "received", "j2");
    await h.settle();
    is(say(await h.send("j3", { n: 1 })), "received", "j3: the broker gave nothing up, so no dead letter is told with it");
    await h.settle();
    next = "ack";
    is(say(await h.send("j3", { n: 2 })), "received", "j3 again: its first Nack was not its last");
    await h.settle();
    next = "nack";
    is(say(await h.send("j4", { n: 1 })), "received", "j4, after a job with a Nack and an Ack");
    await h.settle();
    next = "ack";
    is(say(await h.send("j4", { n: 2 })), "received", "and j4 again");
    await h.settle();
    is(new Set(h.breaches.map((b) => b.split(":")[0])).size, 1, "no breach but that of the jobs that another one replaced");
  } },
  { name: "L3: with a send left and no `loss`, the next message shows that the Ack was taken", p: { faults: N2 }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1 });
    is(say(await h.send("j2", { n: 1 })), "received", "j2");
    is(h.breaches, [], "no breach");
    is(h.answers.map((a) => a.of), h.starts ? ["j2"] : h.http ? ["j1"] : ["j1", "j2"], "the answers that the broker was sent: a new run sends that of j1 no more");
    is(say(await h.report("j1")), "ignored acknowledged", "it has its Ack, so no event is made after j2");
    is(kinds(h), "broker_sends_lost,answer_in_time", "its other sends reached no step, and the Ack of its step came too late");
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
    is([kinds(h), h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["", ["dead_letter_again", "acknowledged_dead"]], "it is a false report, or one of an enqueue before: a notice");
  } },
  { name: "9.5: a report of a message whose Ack was taken is a breach where it names that enqueue", p: { faults: N1, max: 4 }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1, enq: "e2" }); await h.settle();
    is([say(await h.report("j", { enq: "e2" })), kinds(h), h.notices], ["ignored acknowledged", "acknowledged_dead", []], "of the one that was acknowledged");
  } },
  { name: "9.5: a report of an enqueue that was given up, after a later one had its Ack, blames no broker", p: { faults: N1, max: 4 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1 }); await h.settle();
    next = "ack"; is(say(await h.send("j2", { n: 1 })), "received inferred", "the next message shows its dead letter"); await h.settle();
    is(say(await h.send("j", { n: 1 })), "received", "an operator sent it again"); await h.settle();
    is([say(await h.report("j")), kinds(h), h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["ignored acknowledged", "", ["acknowledged_dead"]], "the report of the first");
  } },
  { name: "9.7: a receipt that a header does not carry is refused at the entry", p: { faults: N1 }, async run(h, is) {
    if (h.http) return;
    next = "ack";
    for (const rec of ["r\n1", "r\u0100", " r", "r ", "r\u0000", "r".repeat(8193)]) is([(await h.send("j", { n: 1, rec })).outcome, h.answers.length], ["bad", 0], `the receipt ${JSON.stringify(rec.slice(0, 9))} of ${rec.length} characters`);
    is([say(await h.send("j", { n: 1, rec: `a b\t\u00ff/+=${"r".repeat(8000)}` })), h.answers.length], ["received", 1], "nothing was taken before, and one that a header carries is");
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
  ...[[], ["k"], ["k", "l"]].flatMap((others) => [false, true].map((named): Script => ({ name: `9.6: on a port with dedup a dead message that is sent again has an answer of its own, ${others.length} after it${named ? ", each enqueue named" : ""}`, p: { faults: N1, dedup: true, max: 4 }, async run(h, is) {
    const of = (n: number) => ({ n: 1, rec: `r${n}`, ...(named ? { enq: `e${n}` } : {}) });
    next = "nack";
    is(say(await h.send("j", of(1))), "received", "the first enqueue");
    await h.settle();
    is(say(await h.report("j", named ? { enq: "e1" } : {})), "dead_letter", "it is given up");
    next = "ack";
    for (const k of others) { is(say(await h.send(k, { n: 1, enq: k, rec: k })), "received", k); await h.settle(); }
    // (a step that fails, and one that is refused, leaves the ids and the record as they were)
    next = "throw";
    await h.send("j", of(2));
    next = "refuse";
    is(say(await h.send("j", of(2))), "violation", "a step that is refused");
    next = "ack";
    is(say(await h.send("j", of(3))), "received", "the next enqueue runs");
    is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Ack", "j", "r3", "false"]], "its answer");
    await h.settle();
    next = "nack";
    is(say(await h.send("m", { n: 1, enq: "m", rec: "m" })), "received", "and so does a message after it");
    is(h.answers.map((a) => [a.msg, a.of, a.rec]), [["Nack", "m", "m"]], "with its own answer");
    is(h.breaches.filter((b) => !b.startsWith("broker_sends_lost")), [], "no breach");
    if (h.data) { const d = h.data(), ids = new Map(d.seen[0].map(([id, n]) => [n, id])); is([ids.size, d.state.dd!.filter((x) => x.p === 0 && !ids.has(x.id))], [others.length + 2, []], "each id has its number, and each record its id"); }
  } }))),
  // (a message that ended as `replaced`, on a port with `dedup`: the owner's rule of 2026-12-28)
  { name: "9.6: a log reads its batch again before the first job of it is done: each job runs once, and has its Ack", p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    const ran: string[] = [], at = async (id: string, n: number) => { next = "later"; const g = say(await h.send(id, { n, rec: `${id}${n}` })); if (g === "received") ran.push(id); return g; }, asked = () => h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]);
    await at("j", 1);
    is((await at("k", 1)).split(" ")[0], "rejected", "k, while the component is at j");
    is(await at("j", 2), "replayed", "j again");
    next = "ack";
    await h.go();
    is(asked(), [["Ack", "j", "j2", "false"]], "the Ack is of the delivery that the log waits for, which holds j");
    await h.settle();
    for (const [id, want] of [["k", "received"], ["j", "ignored acknowledged"]]) is(await at(id, 3), want, id);
    next = "ack";
    await h.go();
    is(asked().map((a) => a.slice(0, 3)), [["Ack", "k", "k3"]], "and the Ack of k");
    await h.settle();
    is(ran, ["j", "k"], "each ran once");
  } },
  { name: "9.6: the same, and the log sends the next job before each Ack", p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    const ran: string[] = [], at = async (id: string, n: number, again = 0) => { next = "later"; const g = say(await h.send(id, { n, rec: `${id}${n}`, ...(again ? { again } : {}) })); if (g === "received") ran.push(id); };
    for (const n of [1, 2]) { await at("j", n); await at("k", n); }
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.rec]), [["Ack", "j", "j2"]], "the Ack of j");
    await h.settle();
    // (j ended as `replaced`, since k came before its Ack settled: it comes again, and the record gives its Ack once more, by rule 12. Then it is done)
    await at("j", 3, 1);
    is(h.answers.map((a) => [a.msg, a.of, a.rec]), [["Ack", "j", "j3"]], "the Ack of j again");
    await h.settle();
    await at("k", 3);
    await at("j", 4);
    is(h.answers.length, 0, "and not a third time");
    await at("k", 4);
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.rec]), [["Ack", "k", "k4"]], "the Ack of k");
    await h.settle();
    is(ran, ["j", "k"], "each ran once");
  } },
  // (rule 12, B18: the `Ack` of a later step is in the record. The owner's rule of 2026-12-28)
  { name: "rule 12: the Ack of a later step that the broker refused is given again, for each delivery that comes after it", p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    const asked = () => h.answers.map((a) => [a.msg, a.of, a.nth, a.rec, a.stale]);
    next = "later";
    is(say(await h.send("j", { n: 1, rec: "j1" })), "received", "the job");
    is([say(await h.send("j", { n: 2, rec: "j2" })), asked()], ["replayed", []], "before the Ack there is nothing to give");
    next = "ack";
    await h.go();
    is(asked(), [["Ack", "j", "2", "j2", "false"]], "the Ack names the last delivery");
    const first = h.answers[0].id;
    await h.settle("lost");
    is(kinds(h), "", "a sound broker may refuse it");
    for (const n of [3, 4]) {
      is(say(await h.send("j", { n, rec: `j${n}`, again: 1 })), "replayed", `the delivery ${n}`);
      is(asked(), [["Ack", "j", String(n), `j${n}`, "false"]], "the same Ack, and the delivery that it answers");
      is([h.answers[0].id.startsWith(first), h.answers[0].id === first], [true, !!h.http], "with the id of the first (in process, and a name of its own to settle by)");
      await h.settle(n === 3 ? "lost" : "taken");
    }
    is(kinds(h), "ack_refused,answer_in_time", "the one that is given again is sent in the step that took the delivery");
    is(say(await h.send("j", { n: 5, rec: "j5" })), "ignored acknowledged", "the job is done");
    is(say(await h.send("k", { n: 1, rec: "k1" })), "received", "and the next one runs");
    await h.settle();
  } },
  { name: "rule 12: the message comes again while the Ack of a later step is on its way", p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    next = "later";
    await h.send("j", { n: 1, rec: "j1" });
    next = "ack";
    await h.go();
    is(say(await h.send("j", { n: 2, rec: "j2", again: 1 })), "replayed", "j again");
    // (over HTTP a queue is sent in order, and the second waits for the word on the first)
    for (const [rec, how] of [["j1", "lost"], ["j2", "taken"]] as const) { is([h.answers[0].msg, h.answers[0].of, h.answers[0].rec, h.answers[0].stale], ["Ack", "j", rec, "false"], `the Ack for the delivery ${rec}`); await h.settle(how); }
    is(h.answers.length, 0, "and no other");
    is(say(await h.send("j", { n: 3, rec: "j3" })), "ignored acknowledged", "the second one counted");
  } },
  { name: "rule 12: the step that took the message sent an Ack, and a later one sends another: the record has the first alone", p: { faults: "redeliver on jobs", dedup: true, fin: "V  V ! Ack -> D" }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1, rec: "j1" });
    const first = h.answers[0].id;
    await h.settle("lost");
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Ack", "j", "j1", "false"]], "the second Ack");
    await h.settle("lost");
    is(say(await h.send("j", { n: 2, rec: "j2", again: 1 })), "replayed", "j again");
    is(h.answers.map((a) => [a.msg, a.of, a.rec, a.id.startsWith(first)]), [["Ack", "j", "j2", true]], "one Ack, that of the first step");
    await h.settle();
    is(say(await h.send("j", { n: 3, rec: "j3" })), "ignored acknowledged", "it counts");
  } },
  { name: "rule 12: a Nack of a later step is not given again", p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    next = "later";
    await h.send("j", { n: 1 });
    next = "nack";
    await h.go();
    is(h.answers.map((a) => a.msg), ["Nack"], "the Nack");
    await h.settle();
    is([say(await h.send("j", { n: 2 })), h.answers.length], ["replayed", 0], "nothing is given");
  } },
  { name: "rule 12: a job that another one replaced has its Ack from a later step, and comes again: once with the Ack, and done", p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    next = "later";
    await h.send("j", { n: 1, rec: "j1" });
    is(say(await h.send("k", { n: 1, rec: "k1" })).split(" ")[0], "rejected", "k, while the component is at j");
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Ack", "j", "j1", "true"]], "the Ack of j, which the ledger has as replaced");
    await h.settle("lost");
    is(say(await h.send("j", { n: 2, rec: "j2", again: 1 })), "replayed", "j again");
    is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Ack", "j", "j2", "false"]], "its Ack, for this delivery");
    await h.settle();
    is([say(await h.send("k", { n: 2, rec: "k2" })), h.answers.map((a) => [a.msg, a.of])], ["received", [["Ack", "k"]]], "and k runs");
    await h.settle();
  } },
  { name: "rule 12: the Ack of a job that the broker gave up is in no record: a copy of the job does not bring it again", p: { faults: `${N2}, dup 1 on jobs`, dedup: true, max: 4 }, async run(h, is) {
    next = "later";
    await h.send("j", { n: 1, rec: "j1" });
    await h.send("j", { n: 2, rec: "j2" });
    is(say(await h.report("j")), "dead_letter", "given up, while the component is at it");
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.stale]), [["Ack", "j", "true"]], "its Ack is stale");
    await h.settle("lost");
    is([say(await h.send("j", { n: 3, rec: "j3" })), h.answers.map((a) => a.msg)], ["replayed", []], "a copy of the job");
  } },
  ...(["after the Ack", "before the Ack"] as const).map((when): Script => ({ name: `rule 12: an instance that was stored before the rule, ${when}`, p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    if (!h.put) return;
    next = "later";
    await h.send("j", { n: 1 });
    next = "ack";
    if (when === "after the Ack") { await h.go(); await h.settle("lost"); }
    const d = h.data!(), had = d.state.dd!.map((r) => r.r.length);
    is([had, d.replies.map(([, ids]) => ids.length)], when === "after the Ack" ? [[1], [1]] : [[0], [0]], "the record, and the ids of its answers");
    h.put({ ...d, state: { ...d.state, dd: d.state.dd!.map((r) => ({ ...r, r: [] })) }, replies: d.replies.map(([k]) => [k, []]) });
    if (when === "before the Ack") { await h.go(); await h.settle("lost"); }
    is(say(await h.send("j", { n: 2 })), "replayed", "j again");
    is(h.answers.map((a) => [a.msg, a.nth]), when === "after the Ack" ? [] : [["Ack", "2"]], when === "after the Ack" ? "as before: nobody knows of the Ack" : "the Ack that came after goes in");
  } })),
  ...([[undefined, undefined, true], ["e1", undefined, true], [undefined, "e2", true], ["e1", "e1", true], ["e1", "e2", false]] as const).map(([was, is2, same]): Script => ({ name: `9.6: a job that another one replaced comes again, on a port with dedup, ${was ?? "no name"} and then ${is2 ?? "no name"}`, p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    next = "nack";
    await h.send("j", { n: 1, rec: "j1", ...(was ? { enq: was } : {}) }); await h.settle();
    next = "later";
    is(say(await h.send("k", { n: 1, rec: "k1", enq: "k" })), "received", "the next job, while the broker holds j");
    next = "ack";
    const g = say(await h.send("j", { n: 2, rec: "j2", again: same ? 1 : 0, ...(is2 ? { enq: is2 } : {}) }));
    is(g.split(" ")[0], same ? "replayed" : "rejected", same ? "it is the same one: its record answers it, with the Nack" : "another enqueue is new work, which the component does not take while it is at k");
    if (same) { is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Nack", "j", "j2", "false"]], "the answer names this delivery"); await h.settle(); }
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Ack", "k", "k1", "true"]], "the next answer is about k all the same");
    await h.settle();
    if (same) return;
    is(say(await h.send("j", { n: 3, rec: "j3", enq: "e2" })), "received", "and then it runs");
    is(h.answers.map((a) => [a.msg, a.of, a.rec]), [["Ack", "j", "j3"]], "with its own answer");
    await h.settle();
    // (the id has one record, that of the enqueue that came last)
    is(say(await h.send("j", { n: 4, rec: "j4", enq: "e1" })), "received", "the first enqueue is not answered from the record of the second");
  } })),
  { name: "a late copy of a job that is done is answered from its record while the component is at another one, on a port with dup and dedup", p: { faults: "redeliver on jobs, dup 1 on jobs", dedup: true }, async run(h, is) {
    next = "ack";
    await h.send("j", { n: 1, rec: "j1" }); await h.settle();
    next = "later";
    is(say(await h.send("k", { n: 1, rec: "k1" })), "received", "the next job, whose answer comes later");
    is(say(await h.send("j", { n: 2, rec: "j2", again: h.http ? 0 : 1 })), h.http ? "received again" : "replayed", "the late copy");
    // (over HTTP the record of the answer is before the step, and sends nothing)
    if (!h.http) { is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Ack", "j", "j2", "true"]], "its answer"); await h.settle(); }
    next = "ack";
    await h.go();
    is(h.answers.map((a) => [a.msg, a.of, a.rec, a.stale]), [["Ack", "k", "k1", "false"]], "the Ack of k names k");
  } },
  ...(["the record is there", "the record left with the retention", "the entry has no number"] as const).map((how): Script => ({ name: `9.6: a job that another one replaced comes again, in an instance that was stored before: ${how}`, p: { faults: "redeliver on jobs", dedup: true }, async run(h, is) {
    if (!h.put) return;
    next = "nack";
    await h.send("j", { n: 1 }); await h.settle();
    await h.send("k", { n: 1 }); await h.settle();
    const d = h.data!(), n = d.seen[0].find(([id]) => id === "j")![1];
    is(d.broker!.dead.map(([, x]) => x.how), ["replaced"], "how j ended");
    if (how === "the record left with the retention") h.put({ ...d, state: { ...d.state, dd: d.state.dd!.filter((x) => x.id !== n) }, dropped: [`0|"#k"|${n}`] });
    if (how === "the entry has no number") h.put({ ...d, broker: { ...d.broker!, dead: d.broker!.dead.map(([k, { e: _e, ...x }]) => [k, x]) } });
    is(say(await h.send("j", { n: 2 })), how === "the record left with the retention" ? "received" : "replayed", "j again");
    is(h.data!().seen[0].find(([id]) => id === "j")![1], how === "the record left with the retention" ? 3 : 1, "its number: a new one where it ran again");
  } })),
  { name: "9.6: a message has a number of its own in an instance that was stored with one number for two", p: { faults: N1, dedup: true, max: 4 }, async run(h, is) {
    if (!h.put) return;
    next = "ack";
    for (const k of ["j", "k"]) { await h.send(k, { n: 1 }); await h.settle(); }
    const d = h.data!();
    h.put({ ...d, seen: d.seen.map((ids) => ids.map(([id, n]) => [id, id === "j" ? 2 : n])) });
    next = "throw";
    await h.send("l", { n: 1 });
    next = "refuse";
    is(say(await h.send("l", { n: 1 })), "violation", "a step that is refused");
    next = "ack";
    is(say(await h.send("l", { n: 1 })), "received", "it is not answered from the record of another");
    is(h.data!().seen[0], [["j", 2], ["k", 2], ["l", 3]], "the numbers");
  } },
  { name: "9.6: a dead message sent again is new work, whatever the count of the send that comes first", p: { faults: `${N2}, loss 1 on jobs` }, async run(h, is) {
    next = "nack";
    for (const n of [1, 2]) { await h.send("j", { n }); await h.settle(); }
    await h.report("j");
    is(say(await h.send("j", { n: 2 })), "received", "the first send of the new enqueue was lost");
    await h.settle();
    is([say(await h.report("j")), h.breaches, h.notices], ["dead_letter", [], []], "given up again");
  } },
  ...(["ack", "nack"] as const).map((how): Script => ({ name: `9.6: a message that is held comes with a smaller count, and no identity of the enqueue: it is answered as before, and the host is told (${how})`, p: { faults: N2 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1, rec: "a1" });
    next = how; await h.send("j", { n: 2, rec: "a2" });
    next = "ack";
    for (const [when, told] of [["once", ["message_not_run"]], ["and again", ["message_not_run", "message_not_run"]]] as const) is([say(await h.send("j", { n: 1, rec: "b1" })), h.breaches, h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["received again", [], told], `a late request of an adapter, or a new enqueue, ${when}`);
    is(h.answers.map((a) => [a.msg, a.nth, a.rec]).at(-1), h.http ? ["Nack", "1", "a1"] : [how === "ack" ? "Ack" : "Nack", "2", "a2"], "no answer has the receipt of that send");
    await h.settle(); if (h.answers.length) { is([h.answers[0].nth, h.answers[0].rec], ["2", "a2"], "the last answer"); await h.settle(how === "ack" ? "unknown" : "taken"); }
    is(h.answers.length, 0, "and none is made for it");
  } })),
  { name: "9.6: a message that is held comes with a smaller count, and the identity says which enqueue it is", p: { faults: N2 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1, enq: "e1" }); await h.send("j", { n: 2, enq: "e1" });
    next = "ack";
    is([say(await h.send("j", { n: 1, enq: "e1" })), h.notices], ["received again", []], "the same one: a late request");
    await h.settle(); await h.settle();
    is([say(await h.send("j", { n: 1, enq: "e2" })), h.breaches, h.notices], ["received inferred", [], []], "another one: new work, which shows that the first one was given up");
    is([say(await h.send("j", { n: 1, enq: "e1" })), say(await h.send("j", { n: 2, enq: "e1" })), h.answers.length, h.notices], ["ignored told", "ignored told", 1, []], "the first one is over, and does not come back");
    is([h.answers[0].enq, h.breaches], ["e2", []], "the answer is of the second");
  } },
  { name: "9.7: an answer gives back the receipt of the delivery that it is about, and not that of a later request", p: { faults: N2 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1, rec: "r1" });
    is([say(await h.send("j", { n: 1, rec: "r1b" })), h.answers.map((a) => a.rec)], ["received again", ["r1"]], "a retry");
    if (h.cut) { await h.cut(); is(h.answers.map((a) => a.rec), ["r1"], "the answer is sent again"); }
    await h.settle();
    next = "later"; await h.send("j", { n: 2, rec: "r2" });
    next = "ack"; await h.go();
    is(h.answers.map((a) => [a.msg, a.nth, a.rec]), [["Ack", "2", "r2"]], "the component answers later");
  } },
  { name: "9.4: answer_in_time: the message is given up while the Ack of the step that took its last delivery is on its way", p: { faults: N2, max: 4 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1 }); await h.settle();
    next = "ack"; await h.send("j", { n: 2 });
    is([say(await h.report("j")), kinds(h)], ["dead_letter", "answer_in_time"], "the event is made, and the breach names the assumption");
    await h.settle("unknown");
    is([say(await h.report("j")), kinds(h)], ["ignored told", "answer_in_time"], "once");
  } },
  ...([["before the next message", false], ["after the next message", true]] as const).map(([when, after]): Script => ({ name: `9.4: answer_in_time: the Ack settled as unknown, and the report comes ${when}`, p: { faults: N1, max: 4 }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 }); await h.settle("unknown");
    if (after) is(say(await h.send("j2", { n: 1 })), "received", "the next message");
    is([say(await h.report("j")), kinds(h), h.notices], [after ? "ignored acknowledged" : "dead_letter", "answer_in_time", []], "the assumption is named");
  } })),
  ...([["it was sent in a later step", {}, "later"], ["a Nack of that delivery went out before it", { back: "P", regret: true }, "nack"], ["the port has `loss`", { faults: `${N1}, loss 1 on jobs` }, "ack"], ["the port has `dup`", { faults: `${N1}, dup 1 on jobs` }, "ack"]] as const).map(([why, o, how]): Script => ({ name: `9.4: answer_in_time is not named where the broker may have had another reason: ${why}`, p: { faults: N1, ...o } as Program, async run(h, is) {
    next = how; await h.send("j", { n: 1 });
    if (how !== "ack") { next = "ack"; await h.go(); }
    is([say(await h.report("j")), h.breaches], ["dead_letter", []], "the event, and no breach");
  } })),
  { name: "9.4: answer_in_time: the Ack settled as lost, since the time of the delivery was over when it came", p: { faults: N1, max: 4 }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 }); await h.settle("lost");
    is(kinds(h), "ack_refused", "the refusal");
    is([say(await h.report("j")), kinds(h)], ["dead_letter", "ack_refused,answer_in_time"], "and what a proof assumes");
  } },
  { name: "9.4: answer_in_time is not named of an Ack that follows a Nack of the same delivery in one step: the broker may have taken the Nack", p: { faults: N1, max: 4, back: "P", regret: true, both: true }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 });
    is([say(await h.report("j")), h.breaches], ["dead_letter", []], "the event, and no breach");
  } },
  ...(["does not settle", "settles as unknown after the next delivery", "is refused"] as const).map((what): Script => ({ name: `9.4: answer_in_time: the Ack of the step that took a delivery before the last ${what}`, p: { faults: N2, max: 4 }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 });
    if (what === "is refused") await h.settle("lost");
    next = "nack"; is(say(await h.send("j", { n: 2 })), "received", "the broker sends it again");
    if (what === "settles as unknown after the next delivery") await h.settle("unknown");
    is([say(await h.report("j")), kinds(h)], ["dead_letter", what === "is refused" ? "ack_refused,answer_in_time,answer_in_time" : "answer_in_time,answer_in_time"], "the event is made, and the assumption is named at the delivery and at the event");
  } })),
  { name: "9.4: answer_in_time at a delivery, without `dead_letter`: it comes after the step that sent the Ack, and then the broker takes that Ack and sends the next one", p: { faults: "redeliver on jobs", max: 4 }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 });
    is([say(await h.send("j", { n: 1 })), h.breaches], ["received again", []], "a retry says nothing");
    is([say(await h.send("j", { n: 2 })), kinds(h)], ["received", "answer_in_time"], "the broker sends it again");
    is(/delivery 2\)/.test(h.breaches[0]) && h.breaches[0].includes("the broker sent the message again"), true, "which delivery, and what the broker did");
    await h.settle(); await h.settle("unknown");
    is([say(await h.send("j2", { n: 1 })), kinds(h)], ["received", "answer_in_time"], "the next message of the key");
  } },
  { name: "9.4: answer_in_time at a delivery, without `dead_letter`: the broker refuses the Ack each time", p: { faults: "redeliver on jobs", max: 4 }, async run(h, is) {
    for (const n of [1, 2, 3]) { next = "ack"; await h.send("j", { n }); await h.settle("lost"); }
    is(kinds(h).split(",").filter((x) => x === "answer_in_time").length, 1, "once for a message, however often it comes");
    is(kinds(h).startsWith("ack_refused,answer_in_time"), true, "the refusal first, and the assumption at the next delivery");
  } },
  ...([["the Ack was sent in a later step", "redeliver on jobs", "later", true], ["the deliveries have no count", "redeliver on jobs", "ack", false], ["the port has `loss`", "redeliver on jobs, loss 1 on jobs", "ack", true], ["the port has `dup`", "redeliver on jobs, dup 1 on jobs", "ack", true]] as const).map(([why, faults, how, counted]): Script => ({ name: `9.4: answer_in_time is not named at a delivery: ${why}`, p: { faults, max: 4 }, async run(h, is) {
    next = how; await h.send("j", counted ? { n: 1 } : {});
    if (how === "later") { next = "ack"; await h.go(); }
    next = "ack"; await h.send("j", counted ? { n: 2 } : {});
    is(kinds(h), "", "nothing is told");
  } })),
  { name: "9.4: answer_in_time is not named where the queue has no order and a Nack follows the Ack: the broker may have taken the Nack first", p: { faults: N1, max: 4, undo: true, loose: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j", { n: 1 });
    is(h.answers.map((a) => a.msg), ["Ack", "Nack"], "one step sends both");
    is([say(await h.report("j")), h.breaches], ["dead_letter", []], "the event, and no breach");
  } },
  { name: "9.4: answer_in_time is named where the queue has an order and a Nack follows the Ack", p: { faults: N1, max: 4, undo: true }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 });
    is([say(await h.report("j")), kinds(h)], ["dead_letter", "answer_in_time"], "the Ack comes first");
  } },
  { name: "L5: the Nack of a delivery before the last is refused, and the Ack of the same delivery is taken: no breach", p: { faults: N2, max: 4, back: "P", regret: true, both: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j", { n: 1 }); await h.settle("lost"); await h.settle();
    is(h.breaches, [], "the broker sends it again, and the late Ack is taken");
    next = "ack"; await h.send("i", { n: 1 }); h.answers.reverse(); await h.settle(); await h.settle("lost");
    is(h.breaches, [], "nor in the other order");
  } },
  { name: "9.4: answer_in_time of a message that had been given up once: only where the report names the enqueue", p: { faults: N1 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1 }); await h.settle(); await h.report("j");
    next = "ack"; await h.send("j", { n: 1 });
    is([say(await h.report("j")), h.breaches], ["dead_letter", []], "without a name the report may be that of the first enqueue");
  } },
  { name: "9.4: answer_in_time of a message that had been given up once, each enqueue named", p: { faults: N1 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1, enq: "e1" }); await h.settle(); await h.report("j", { enq: "e1" });
    next = "ack"; await h.send("j", { n: 1, enq: "e2" });
    is([say(await h.report("j", { enq: "e2" })), kinds(h)], ["dead_letter", "answer_in_time"], "it is of the second");
  } },
  { name: "9.4: answer_in_time: the Ack followed a Nack of the same delivery, which is not the last, in one step: a proof excludes the dead letter", p: { faults: N2, max: 4, back: "P", regret: true, both: true, props: `property nd: never ${LETTER}` }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 }); await h.settle(); await h.settle("lost");
    next = "nack"; await h.send("j", { n: 2 });
    is([say(await h.report("j")), kinds(h), h.violations], ["dead_letter violated nd", "ack_refused,answer_in_time,answer_in_time", ["nd"]], "the event, what it breaks, and the assumption");
  } },
  { name: "9.5: the sends that came after the end, and did not run, are not lost", p: { faults: N2, max: 4 }, async run(h, is) {
    next = "later"; await h.send("j", { n: 1 });
    next = "ack"; await h.go(); await h.settle("unknown");
    is(say(await h.send("j", { n: 2 })), "ignored acknowledged", "the send that crossed it");
    is([say(await h.report("j")), h.breaches], ["dead_letter", []], "the event, and no send is missing");
  } },
  ...([["the report of the one before it comes later", {}, "rejected inferred", "ignored told", ["", ""]], ["the dead letter breaks a property", { props: `property nd: never ${LETTER}` }, "rejected inferred", "ignored told", ["", "nd"]]] as const).map(([what, o, came, said, [b, v]]): Script => ({ name: `9.4, L3: a next message that only a broker at the start can send shows that the one before it was given up: ${what}`, p: { faults: N1, max: 4, two: true, ...o }, async run(h, is) {
    next = "later"; await h.send("j", { n: 1 });
    next = "ack"; await h.go(); await h.settle("unknown");
    is([short(await h.send("j2", { n: 1 })), kinds(h), h.violations.join()], [came, b, v], "the next message");
    is([say(await h.report("j")), h.notices], [said, []], "the report");
  } })),
  ...(["dead", "purged"] as const).map((why): Script => ({ name: `9.4, L3: the next message shows nothing of one whose Ack was sent in the step that took it, and the report says what it was (${why})`, p: { faults: N1, max: 4, two: true }, async run(h, is) {
    next = "ack"; await h.send("j", { n: 1 }); await h.settle("unknown");
    is([short(await h.send("j2", { n: 1 })), h.breaches], ["rejected", []], "the next message");
    is([say(await h.report("j", why === "purged" ? { reason: why } : {})), kinds(h), h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], why === "purged" ? ["ignored told", "", ["dead_letter_again"]] : ["ignored acknowledged", "answer_in_time", []], "the report");
  } })),
  ...([["the broker can send the message after the Ack", { two: "fin" }, "Fin", "unknown", 1, "received"], ["the broker can send another message after the Ack, which can have made no step", { two: "fin" }, "Job", "unknown", 1, "rejected"], ["the Ack leads to the start", {}, "Job", "unknown", 1, "received"], ["the port has `loss`", { two: true, faults: `${N1}, loss 1 on jobs` }, "Job", "unknown", 1, "rejected"], ["the port has `dup`", { two: true, faults: `${N1}, dup 1 on jobs` }, "Job", "unknown", 1, "rejected"], ["the queue has no order", { two: true, loose: true }, "Job", "unknown", 1, "rejected"],
    ["a send of the message did not come", { two: true, faults: N2 }, "Job", "unknown", 1, "rejected"], ["the next message comes with its second send", { two: true, faults: N2 }, "Job", "unknown", 2, "rejected"]] as const).map(([why, o, m, how, n, came]): Script => ({ name: `9.4, L3: the next message shows nothing of the one before it where ${why}`, p: { faults: N1, max: 4, ...o } as Program, async run(h, is) {
    next = "later"; await h.send("j", { n: 1 });
    if (n === 2) { next = "nack"; await h.go(); await h.settle(); next = "later"; await h.send("j", { n: 2 }); }
    next = "ack"; await h.go(); await h.settle(how);
    is(short(await h.send("j2", { n, msg: m })), came, "the next message");
    is([say(await h.report("j")), kinds(h).includes("broker_sends_lost"), h.notices.length], ["ignored acknowledged", why.includes("did not come") || n === 2, 1], "the report, which is told of");
  } })),
  { name: "9.4, L3: the broker took the Ack, and gave up on the message after it, whose step failed: the one that had its Ack has no dead letter", p: { faults: N1, max: 4, two: "fin" }, async run(h, is) {
    next = "later"; await h.send("j", { n: 1 }); // (an Ack in this step would show nothing by itself: B15)
    next = "ack"; await h.go(); await h.settle("unknown");
    next = "throw"; is((await h.send("f", { n: 1, msg: "Fin" })).outcome, "error", "the step of the message after it");
    next = "ack"; is([short(await h.send("j2", { n: 1 })), h.breaches], ["rejected", []], "the next message");
  } },
  { name: "9.5: a dead letter that a delivery showed, whose own step breaks a property, is told by a notice too, since that answer is not on record", p: { faults: N1, max: 4, props: "property na: never jobs!Ack" }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1 }); await h.settle();
    const kinds2 = () => h.notices.map((x) => /: (\w+): /.exec(x)?.[1]);
    next = "ack"; const g = await h.send("j2", { n: 1 });
    is([g.outcome, !!g.inferred, kinds2()], ["violation", true, ["dead_letter_inferred"]], "the step is refused");
    next = "nack";
    is([say(await h.send("j2", { n: 1 })), say(await h.report("j")), kinds2()], ["received", "ignored told", ["dead_letter_inferred"]], "the retry, and the report");
  } },
  { name: "9.5: the report of a message that never came, while the broker holds a later one of its key, is out of order", p: { faults: `${N1}, loss any on jobs`, max: 4 }, async run(h, is) {
    next = "later"; await h.send("j2", { n: 1 });
    is([say(await h.report("j")), h.breaches, h.notices.map((x) => /: (\w+): /.exec(x)?.[1])], ["dead_letter", [], ["dead_letter_out_of_order"]], "the event at once, and a notice");
    is([say(await h.report("j", { enq: "e" })), h.notices.map((x) => /: (\w+): /.exec(x)?.[1])], ["ignored told", ["dead_letter_out_of_order", "dead_letter_again"]], "once; and the second one names an enqueue, as the first did not, so it may be of another");
    is([say(await h.report("j3", { key: "#3" })), h.notices.length], ["dead_letter", 2], "one of a key that has no message");
  } },
  ...([["another message of the key showed it", {}, "nack", "inferred"], ["the next message can only come from the start", { two: true }, "later", "presumed"]] as const).flatMap(([why, o, how, end]) => [false, true].map((mute): Script => ({ name: `9.5: a dead letter that a delivery showed, whose own step throws, is told once (${why}${mute ? "; the host has no onViolation" : ""})`, p: { faults: N1, max: 4, props: `property nd: never ${LETTER}`, ...o, ...(mute ? { mute } : {}) }, async run(h, is) {
    next = how; await h.send("j", { n: 1 });
    if (end === "presumed") { next = "ack"; await h.go(); await h.settle("unknown"); } else await h.settle();
    next = end === "presumed" ? "ack" : "throw";
    const g = await h.send("j2", { n: 1 }), broke = mute ? ["broke"] : [], about = () => h.notices.map((x) => /broke the property|dead_letter_inferred/.exec(x)?.[0].split(" ")[0]);
    // (a message that the protocol rejects calls no external: its answer has the event)
    if (end === "presumed") { is([short(g), h.violations.length, about()], ["rejected inferred", mute ? 0 : 1, broke], "the next message"); return; }
    is([g.outcome, h.violations.length, about(), h.notices.at(-1)?.includes('("#b")')], ["error", mute ? 0 : 1, [...broke, "dead_letter_inferred"], true], "the step throws");
    next = "ack";
    is([say(await h.send("j2", { n: 1 })), say(await h.report("j")), h.violations.length, about()], ["received", "ignored told", mute ? 0 : 1, [...broke, "dead_letter_inferred"]], "and nothing is told again");
  } }))),
  { name: "9.6: a second report of a dead message says nothing where it names its enqueue", p: { faults: `${N1}, loss 1 on jobs` }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1, enq: "e1" }); await h.settle();
    is([say(await h.report("j", { enq: "e1" })), say(await h.report("j", { enq: "e1" })), h.notices], ["dead_letter", "ignored told", []], "the first and the second");
  } },
  { name: "9.6: a second report of a dead message is told where no send can have been lost: the steps of a new enqueue can have failed", p: { faults: N1 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1 }); await h.settle();
    is(say(await h.report("j")), "dead_letter", "the first");
    next = "throw"; is((await h.send("j", { n: 1 })).outcome, "error", "sent again, and its step fails");
    is([say(await h.report("j")), h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["ignored told", ["dead_letter_again"]], "it is given up too");
  } },
  { name: "9.8: a send with the last count of a message that is presumed: the record answers it, so a new enqueue is not acknowledged, and its report makes the event", p: { faults: N1, max: 4 }, async run(h, is) {
    next = "later"; await h.send("j", { n: 1 }); next = "ack"; await h.go(); await h.settle("unknown");
    // (the broker had given j up, and an operator sends it again: with no record the answer is that of a late send, with the notice)
    is([say(await h.send("j", { n: 1 })), h.notices.length, h.answers.length], h.http ? ["received again", 0, 0] : ["ignored acknowledged", 1, 0], "the new enqueue");
    if (h.http) is(say(await h.report("j")), "dead_letter", "it is given up too");
  } },
  ...([N1, N2] as const).map((faults): Script => ({ name: `9.8: the answer that has the dead letter of the message before is lost, and the Ack settles as unknown: the retry gets that answer (${faults})`, p: { faults, max: 4 }, async run(h, is) {
    next = "nack"; for (const n of faults === N1 ? [1] : [1, 2]) { await h.send("j", { n }); await h.settle(); }
    next = "ack"; const g = await h.send("k", { n: 1 }); await h.settle("unknown");
    is([g.outcome, !!g.inferred], ["received", true], "the next message shows the dead letter");
    // (in process an answer is not lost, and there is no record)
    if (h.http) { const x = await h.send("k", { n: 1 }); is([x.outcome, !!x.replayed, h.hides || JSON.stringify(x.inferred) === JSON.stringify(g.inferred), h.notices.length], ["received", true, true, 0], "the retry"); }
    is([say(await h.report("j")), h.breaches], ["ignored told", []], "its report");
  } })),
  scene("9.6: each notice is told: the report comes twice, and then the step of a new enqueue fails", { faults: N1, max: 4 }, "j#1:nack taken !j !j>dead_letter_again j#1:throw !j>dead_letter_again"),
  scene("9.6: each notice is told: the second and the fourth enqueue fail, and the third runs", { faults: N1, max: 4 }, "j#1:nack taken !j j#1:throw !j>dead_letter_again j#1:nack taken !j j#1:throw !j>dead_letter_again"),
  scene("9.6: each notice is told: two enqueues are given up after their Ack", { faults: N1, max: 4 }, "j#1:later go unknown k#1:ack !j>dead_letter_after_ack taken j#1:later go unknown m#1:ack !j>dead_letter_after_ack"),
  scene("9.6: each notice is told: one is given up after its Ack, and the step of the next one fails", { faults: N1, max: 4 }, "j#1:later go unknown k#1:ack !j>dead_letter_after_ack taken j#1:throw !j>dead_letter_again"),
  scene("9.6: each notice is told: a purge, and then the step of a new enqueue fails", { faults: N1, max: 4 }, "j#1:later go unknown !j/purged>dead_letter_again k#1:ack !j>dead_letter_after_ack taken !j/purged>dead_letter_again"),
  scene("9.6: each notice is told: two reports of a message whose Ack was taken", { faults: N1, max: 4 }, "j#1:ack taken !j>acknowledged_dead !j>acknowledged_dead"),
  scene("9.6: a breach that was told of an enqueue before leaves the notice", { faults: N1, max: 4 }, "j#1:ack@e1 unknown k#1:ack@k !j@e1>answer_in_time taken j#1:ack@e2 unknown m#1:ack@m !j@e2>dead_letter_after_ack"),
  scene("9.4: a broker that goes on sending after the Ack is told of, and each send that does not run too", { faults: N5, max: 4 }, "j#1:ack unknown j#2:ack>message_not_run j#3:ack>acknowledged_again,message_not_run j#4:ack>acknowledged_again,message_not_run"),
  scene("9.4: the same, and its next send is the last one", { faults: N5, max: 4 }, "j#1:ack unknown j#5:ack>acknowledged_again,message_not_run"),
  scene("9.4: the same, on a port with loss", { faults: `${N5}, loss 1 on jobs`, max: 4 }, "j#1:ack unknown j#2:ack>message_not_run j#3:ack>message_not_run j#4:ack>acknowledged_again,message_not_run"),
  scene("L5: a held message that the broker does not have any more: each send that does not run is told, on each host", { faults: N5, max: 4, back: "P", regret: true, loose: true }, "j#1:nack go unknown j#2:ack>message_not_run j#3:throw>acknowledged_again,message_not_run j#4:ack>acknowledged_again,message_not_run", "j#1:nack go unknown j#2:ack"),
  scene("L5: the same, on a port with loss", { faults: `${N5}, loss 1 on jobs`, max: 4, back: "P", regret: true, loose: true }, "j#1:nack go unknown j#2:ack>message_not_run j#3:throw>message_not_run j#4:ack>acknowledged_again,message_not_run", "j#1:nack go unknown j#2:ack"),
  scene("9.6: a breach that was told of an enqueue before is told as a notice: a message is purged twice", { faults: N1, max: 4 }, "j#1:later !j/purged>message_dropped j#1:later !j/purged>message_dropped*"),
  scene("9.6: a breach that was told of an enqueue before is told as a notice: a send of each enqueue is lost", { faults: N2, max: 4 }, "j#2:ack@e1>broker_sends_lost taken j#2:nack@e2>broker_sends_lost* taken !j@e2 j#1:nack@e3 !j/expired@e3>message_dropped j#1:nack@e4 !j/expired@e4>message_dropped*"),
  scene("9.6: a report of the message, which had no name: the adapter gives Enqueue-Id from now on", { faults: N1, max: 4 }, "j#1:later go unknown !j !j@e2>dead_letter_again"),
  scene("9.6: the same, and the step of the named enqueue failed", { faults: N1, max: 4 }, "j#1:nack taken !j j#1:throw@e2 !j@e2>dead_letter_again"),
  scene("9.6: the same, and the first one was purged", { faults: N1, max: 4 }, "j#1:nack taken !j/purged>message_dropped j#1:throw@e2 !j@e2>dead_letter_again"),
  scene("9.6: a report with no name of a message that had one", { faults: N1, max: 4 }, "j#1:nack@e1 taken !j@e1 j#1:throw !j>dead_letter_again"),
  scene("9.6: with a name on both there is no doubt: one report again says nothing, and the next enqueue has its event", { faults: N1, max: 4 }, "j#1:nack@e1 taken !j@e1 !j@e1 j#1:throw@e2 !j@e2>broker_sends_lost"),
  scene("9.6: a named enqueue that was given up is not the one with no name that had its Ack later", { faults: N1, max: 4 }, "j#1:nack@e2 taken !j@e2 j#1:ack taken !j@e2"),
  scene("9.6: a breach that was told of an enqueue before is told as a notice: two named enqueues are purged, and none of their sends came", { faults: N2, max: 4 }, "!j/purged@e1>message_dropped !j/purged@e2>message_dropped*"),
  scene("9.6: a breach that was told of an enqueue before is told as a notice: two named enqueues are reported after their Ack was taken", { faults: N1, max: 4 }, "j#1:ack@e1 taken !j@e1>acknowledged_dead j#1:ack@e2 taken !j@e2>acknowledged_dead*"),
  scene("ack_refused: the Ack of a later step may come after the time of its delivery: a sound broker refuses it", { faults: N2, max: 4 }, "j#1:later go lost j#2:ack lost>ack_refused"),
  scene("ack_refused: not on a port with `dup`, whose broker may have sent the message again past the Ack, which came after its time then", { faults: `${N2}, dup 1 on jobs`, max: 4 }, "j#1:ack lost"),
  scene("ack_refused: the same, for the Ack of the last delivery", { faults: N1, max: 4 }, "j#1:later go lost !j k#1:ack lost>ack_refused"),
  { name: "ack_refused: the Ack of a later step, after the next delivery came: only that of the step that took one is the assumption's", p: { faults: N3, max: 4 }, async run(h, is) {
    if (!h.data) return;
    next = "later"; await h.send("j", { n: 1 });
    next = "ack"; await h.go();
    await h.send("j", { n: 2 });
    is(h.answers.map((a) => a.nth), ["1", "2"], "two are on their way");
    await h.settle("lost");
    is(h.breaches, [], "the first came too late");
    await h.settle("lost");
    is(kinds(h), "ack_refused", "the second is of the step that took delivery 2");
  } },
  ...(["taken", "unknown"] as const).map((how): Script => ({ name: `9.8: a signed delivery that makes no step does not become the answer on record: the Ack settled as ${how}`, p: { faults: N2, max: 4 }, async run(h, is) {
    // (a request with the headers of a VIZ store is a unit of one message)
    if (!h.fences) return;
    next = "ack"; is(say(await h.send("j", { n: 1, peer: true })), "received", "the first");
    await h.settle(how);
    const g = await h.send("j", { n: 2, peer: true });
    is([g.status, say(g)], [200, "ignored acknowledged"], "the send that crossed the Ack");
    is(h.notices.length, how === "taken" ? 0 : 1, "its notice");
    is(say(await h.send("j", { n: 1, peer: true })), "received again", "the first count again: the answer of its step, as for a request that is not signed");
    is(say(await h.send("j", { n: 1 })), "received again", "and for one that is not");
    is([h.answers.length, h.breaches], [0, []], "nothing ran again");
  } })),
  scene("9.6: each notice is told, where the network makes copies and a step fails", { faults: `${N1}, dup 9 on jobs`, max: 4 }, "j#1:nack taken !j j#1:throw>message_run_as_copy j#1:nack>message_run_as_copy taken !j>dead_letter_again j#1:nack>message_run_as_copy"),
  // (no send was lost, and the runtime cannot tell that the first enqueue was given up: j comes again before its report)
  ...([["the Nack is not known, and the Ack is on its way", true], ["the Ack is not known", false]] as const).map(([why, both]): Script => ({ name: `9.6: a message that was given up after its step failed, and sent again before its report, does not run, and the host is told (${why})`, p: { faults: N2, max: 4, ...(both ? { undo: true as const } : {}) }, async run(h, is) {
    if (both && !h.data) return;
    next = "ack"; await h.send("j", { n: 1 });
    next = "throw"; is((await h.send("j", { n: 2 })).outcome, "error", "the step of its last send");
    if (both) h.answers.reverse();
    await h.settle("unknown");
    next = "ack"; await h.send("j", { n: 1 });
    is([say(await h.send("j", { n: 2 })), h.answers.length, h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["ignored acknowledged", both ? 1 : 0, both || h.http ? ["message_not_run"] : ["message_not_run", "message_not_run"]], "the second enqueue, each of whose sends is told of (but one that a record answers)");
  } })),
  { name: "9.6: a second report of a dead message is told, where the sends of a new enqueue can have been lost", p: { faults: `${N1}, loss 1 on jobs` }, async run(h, is) {
    next = "nack";
    await h.send("j", { n: 1 }); await h.settle();
    is([say(await h.report("j")), h.notices], ["dead_letter", []], "the first one");
    is([say(await h.report("j")), h.notices.map((t) => [/: (\w+): /.exec(t)?.[1], t.includes('Job("#b")')])], ["ignored told", [["dead_letter_again", true]]], "the second");
    is([say(await h.report("j")), h.notices.length, h.breaches], ["ignored told", 2, []], "and the third, which can be one of another enqueue");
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
    is(say(await h.send("j", { n: 2 })), h.http ? "received again" : "ignored acknowledged", "a retry of the last request, which the record answers where there is one");
    is([h.breaches, h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], [[], h.http ? ["message_not_run"] : ["message_not_run", "message_not_run"]], "each can be of a new enqueue, whose other sends made no step");
    is(say(await h.send("j", { n: 1 })), "received", "one that an operator sent again");
    is([h.answers.length, h.breaches, h.notices.length], [1, [], h.http ? 1 : 2], "it is answered");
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
  // (a copy of a message whose `Ack` was not known makes a step, so its send did not get lost)
  scene("9.5: with `dup` a send that runs as a copy before the report is none that was lost", { faults: `${N2}, dup 1 on jobs` }, "j#1:later go unknown j#2:ack>message_not_run !j"),
  scene("9.5: with `dup` a send between two that ran is told at the second, and once", { faults: `${N3}, dup 1 on jobs` }, "j#1:later go unknown j#3:ack>broker_sends_lost,message_not_run !j"),
  scene("9.5: with `dup` the sends after the copy are told at the report", { faults: `${N3}, dup 1 on jobs` }, "j#1:later go unknown j#2:ack>message_not_run !j>broker_sends_lost"),
  // (with a `dup` the broker sends a message again past what is on its way, and with no order the later send can come first)
  ...([["reorder", { faults: `${N3}, dup 1 on jobs, reorder 1 on jobs` }], ["order none", { faults: `${N3}, dup 1 on jobs`, loose: true }]] as [string, Program][]).flatMap(([what, p]): Script[] => [
    scene(`holes: \`dup\` and \`${what}\`: the third send comes before the second, of a message that is \`presumed\``, p, "j#1:later go unknown j#3:ack>message_not_run j#2:ack>message_not_run !j"),
    scene(`holes: \`dup\` and \`${what}\`: the third send comes before the second, of a message that is held`, p, "j#1:nack taken j#3:nack j#2:nack !j"),
    scene(`holes: \`dup\` and \`${what}\`: the second send comes first`, p, "j#2:nack taken j#1:nack taken j#3:nack taken !j"),
    scene(`holes: \`dup\` and \`${what}\`: a send that never came is told at the report, of a message that is \`presumed\``, p, "j#1:later go unknown j#3:ack>message_not_run !j>broker_sends_lost"),
    scene(`holes: \`dup\` and \`${what}\`: a send that never came is told at the report, of a message that is held`, p, "j#1:nack taken j#3:nack taken !j>broker_sends_lost"),
    scene(`holes: \`dup\` and \`${what}\`: a next message comes before the last send, which is not lost`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 2") }, "j#1:nack taken j2#1:later j#2:ack>message_run_as_copy !j"),
    scene(`holes: \`dup\` and \`${what}\`: a next message comes, and the last send never does: it is told at the report`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 2") }, "j#1:nack taken j2#1:later !j>broker_sends_lost"),
    scene(`holes: \`dup\` and \`${what}\`: the send before the first that came is told at the report`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 2") }, "j#2:nack taken !j>broker_sends_lost"),
    // (while a send is on its way, each one after it needs a `dup`: with more of them than the port has, it was lost)
    scene(`holes: \`dup\` and \`${what}\`: one send more was made after the first than the \`dup\` explains: that send tells it, and the report says nothing more`, p, "j#2:nack taken j#3:nack>broker_sends_lost taken !j"),
    scene(`holes: \`dup\` and \`${what}\`: a greater \`dup\` explains more sends`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4").replace("dup 1", "dup 2") }, "j#2:nack taken j#3:nack taken j#4:nack>broker_sends_lost taken !j"),
    scene(`holes: \`dup\` and \`${what}\`: two sends are missing, and each is told where the \`dup\` explains it no more`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 5") }, "j#3:nack>broker_sends_lost taken j#4:nack>broker_sends_lost taken j#5:nack taken !j"),
    scene(`holes: \`dup\` and \`${what}\`: a later send spends the \`loss\` too, and once`, { ...p, faults: `${p.faults.replace("dead_letter 3", "dead_letter 6")}, loss 1 on jobs` }, "j#2:nack taken j#3:nack taken j#5:nack taken j#6:nack>broker_sends_lost taken !j"),
    scene(`holes: \`dup\` and \`${what}\`: a later send tells it of a message that is \`presumed\` too, and once`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4") }, "j#1:nack taken j#3:later go unknown j#4:ack>broker_sends_lost,message_not_run !j"),
    // (the message ended by that `Ack`, so the broker need not have made the last send: what counts is the greatest count that came)
    scene(`holes: \`dup\` and \`${what}\`: the \`Ack\` has no word, the next message comes, and a send that is still on its way is not lost`, p, "j#2:later go unknown j2#1:later j#1:ack>message_not_run"),
    scene(`holes: \`dup\` and \`${what}\`: a send that never came is told at the report, past a next message`, p, "j#1:nack taken j#3:nack taken j2#1:later !j>broker_sends_lost"),
    scene(`holes: \`dup\` and \`${what}\`: the \`loss\` is spent at the report, and not at the next message too`, { ...p, faults: `${p.faults.replace("dead_letter 3", "dead_letter 4")}, loss 2 on jobs` }, "j#1:nack taken j2#1:later j#3:ack>message_run_as_copy !j"),
    scene(`holes: \`dup\` and \`${what}\`: with no \`dead_letter\` a later send tells what was lost, and once`, { ...p, faults: p.faults.replace(", dead_letter 3 on jobs", "") }, "j#2:nack taken j#3:nack>broker_sends_lost taken j#4:nack"),
    scene(`holes: \`dup\` and \`${what}\`: with no \`dead_letter\` a send that comes late is none that was lost`, { ...p, faults: p.faults.replace(", dead_letter 3 on jobs", "") }, "j#2:nack taken j#1:nack taken j#3:nack taken j#4:nack"),
    { name: `holes: \`dup\` and \`${what}\`: with no \`dead_letter\` a send that comes late makes its step, also where a record has the answer of a later one`, p: { ...p, faults: p.faults.replace(", dead_letter 3 on jobs", "").replace("dup 1", "dup 2") }, async run(h, is) {
      next = "later"; await h.send("j", { n: 1 }); next = "ack"; await h.go(); await h.settle("unknown");
      for (const n of [3, 2, 5]) is([say(await h.send("j", { n })), kinds(h)], ["received", ""], `the send ${n}`);
    } },
    { name: `holes: \`dup\` and \`${what}\`: with no \`dead_letter\` the ledger keeps the last counts alone, and none of a message whose \`Ack\` was taken`, p: { ...p, faults: p.faults.replace(", dead_letter 3 on jobs", "").replace("dup 1", "dup 4") }, async run(h, is) {
      if (!h.data) return;
      next = "nack";
      for (let n = 2; n <= 40; n += 2) { await h.send("j", { n }); await h.settle(); }
      is(h.data().broker!.kept[0][1].gaps, [[37, 37], [39, 39]], "of twenty sends that are missing");
      next = "ack"; await h.send("j", { n: 42 }); await h.settle();
      is(JSON.stringify(h.data().broker!.done).includes("gaps"), false, "the message is over");
    } },
    { name: `holes: \`dup\` and \`${what}\`: a later send that finds no place tells it, once, and another that comes late is not lost`, p: { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4"), max: 1 }, async run(h, is) {
      next = "later"; await h.send("j", { n: 1 }); next = "ack"; await h.go(); await h.settle("unknown");
      next = "later"; await h.send("x", { n: 1, key: "#2" });
      is([say(await h.send("j", { n: 4 })), kinds(h)], ["ignored acknowledged", "broker_sends_lost"], "the fourth send: the second was lost");
      is([say(await h.send("j", { n: 3 })), kinds(h)], ["ignored acknowledged", "broker_sends_lost"], "the third");
      is([say(await h.report("j")), kinds(h)], ["dead_letter", "broker_sends_lost"], "the report");
    } },
    { name: `holes: \`dup\` and \`${what}\`: the next message waits for the \`Ack\`, since the last send may be on its way`, p: { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 2") }, async run(h, is) {
      next = "later"; await h.send("j", { n: 1 }); next = "ack"; await h.go();
      is(say(await h.send("j2", { n: 1 })), "deferred acknowledgement", "the broker may have given the message up");
      await h.settle("lost");
      is([say(await h.send("j2", { n: 1 })), kinds(h)], ["received inferred", ""], "its Ack came too late");
    } },
    ...[false, true].map((more): Script => ({ name: `holes: \`dup\` and \`${what}\`: a send that comes late finds no place, after the next message showed the dead letter${more ? ", and is handed over again" : ""}: it is not lost`, p: { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 2"), max: 1 }, async run(h, is) {
      next = "nack";
      await h.send("j", { n: 1 });
      await h.settle();
      is(say(await h.send("j2", { n: 1 })), "received inferred", "the next message shows the dead letter");
      await h.settle();
      next = "later";
      await h.send("x", { n: 1, key: "#2" });
      is(short(await h.send("j", { n: 2 })), "refused", "another key has the only place");
      if (more) {
        next = "ack";
        await h.go("#2");
        await h.settle();
        next = "nack";
        is(short(await h.send("j", { n: 2 })), "received", "the place is free: it runs, as a copy");
      }
      await h.report("j");
      is(kinds(h), "", "each send of the message came");
    } })),
    ...([["held", "j#1:nack@e taken j#3:nack@e taken"], ["whose dead letter a next message showed", "j#1:nack@e taken j#3:nack@e taken j2#1:later"], ["that is `presumed`", "j#1:nack@e taken j#3:later@e go unknown"]] as const).map(([of, all]) =>
      swap(`holes: \`dup\` and \`${what}\`, and no \`dup\` from the next version on: a send that comes late, of a message ${of}, is not lost`, p, all, { faults: N3 }, "j#2:nack@e !j@e")),
    // (the next message left the sends of the one before it to the report, and the next version, whose own sends do not pass each other, leaves them there)
    ...([["and in order, with no `dup`,", { faults: N3.replace("dead_letter 3", "dead_letter 4") }], ["and no `dup`", { faults: N3.replace("dead_letter 3", "dead_letter 4"), loose: true }], ["and in order", { faults: `${N3.replace("dead_letter 3", "dead_letter 4")}, dup 3 on jobs` }]] as [string, Program][]).map(([v, q]) =>
      swap(`holes: \`dup\` and \`${what}\`, ${v} from the next version on: the last send comes after the next message, and the report tells the two between that never came`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4").replace("dup 1", "dup 3") }, "j#1:nack@e taken j2#1:later", q, "j#4:nack@e !j@e>broker_sends_lost")),
    swap(`holes: \`dup\` and \`${what}\`, and no \`dup\` from the next version on: the last send comes after the next message, and the two between after it`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4").replace("dup 1", "dup 3") }, "j#1:nack@e taken j2#1:later", { ...p, faults: N3.replace("dead_letter 3", "dead_letter 4") }, "j#4:nack@e j#3:nack@e j#2:nack@e !j@e"),
    swap(`holes: \`dup\` and \`${what}\`, and no \`dup\` from the next version on: the sends that never came spend the \`loss\``, { ...p, faults: `${p.faults.replace("dead_letter 3", "dead_letter 4").replace("dup 1", "dup 3")}, loss 2 on jobs` }, "j#1:nack@e taken j2#1:nack@f taken", { ...p, faults: `${N3.replace("dead_letter 3", "dead_letter 4")}, loss 2 on jobs` }, "j#4:nack@e !j@e j2#4:nack@f>broker_sends_lost taken !j2@f"),
    swap(`holes: \`dup\` and \`${what}\`, and a greater \`dup\` from the next version on: what was told is not told again`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4") }, "j#2:nack@e taken j#3:nack@e>broker_sends_lost taken", { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4").replace("dup 1", "dup 3") }, "j#4:nack@e taken !j@e"),
    { name: `holes: \`dup\` and \`${what}\`: the greatest limit there is, and each send that is missing is counted`, p: { ...p, faults: p.faults.replace("dead_letter 3", `dead_letter ${Number.MAX_SAFE_INTEGER}`) }, async run(h, is) {
      next = "nack";
      // (a `Delivery-Count` has fifteen digits at most)
      const last = h.http ? 999_999_999_999_999 : Number.MAX_SAFE_INTEGER;
      for (const n of [4, last]) { await h.send("j", { n }); await h.settle(); }
      await h.report("j");
      is(h.breaches.map((b) => /: (\d+) sends? of the message reached no step, (\d+) more/.exec(b)?.slice(1).map(Number)), [[2, 2], [last - 5, last - 5], [Number.MAX_SAFE_INTEGER - last + 1, Number.MAX_SAFE_INTEGER - last + 1]], "at each that came, those before the one below it; and the others at the report");
    } },
    // (at the second gap the count so far and its end are together more than a number holds exactly)
    { name: `holes: \`dup\` and \`${what}\`: the greatest limit there is, and two gaps below it that only the report counts`, p: { ...p, faults: p.faults.replace("dead_letter 3", `dead_letter ${Number.MAX_SAFE_INTEGER}`).replace("dup 1", "dup 5") }, async run(h, is) {
      next = "nack";
      const last = h.http ? 999_999_999_999_999 : Number.MAX_SAFE_INTEGER, N = Number.MAX_SAFE_INTEGER;
      for (const n of [last - 2, last]) { await h.send("j", { n }); await h.settle(); }
      await h.report("j");
      is(h.breaches.map((b) => /: (\d+) sends? of the message reached no step, (\d+) more/.exec(b)?.slice(1).map(Number)), [[last - 8, last - 8], [2, 2], [N - last + 4, N - last + 4]], "the sends that the `dup` explains no more, and at the report the three and the one that were left");
    } },
    scene(`holes: \`dup\` and \`${what}\`: the third send comes before the second, of a message that is \`presumed\`, each enqueue named`, p, "j#1:nack@e taken j#3:later@e go unknown j#2:ack@e !j@e"),
    { name: `holes: \`dup\` and \`${what}\`: a send that comes late finds no place, of a message that is held`, p: { ...p, max: 1 }, async run(h, is) {
      next = "nack"; await h.send("j", { n: 1 }); await h.settle(); await h.send("j", { n: 3 }); await h.settle();
      next = "later"; await h.send("x", { n: 1, key: "#2" });
      next = "nack"; is([say(await h.send("j", { n: 2 })), kinds(h)], ["received again", ""], "the second send: no place");
      is([say(await h.report("j")), kinds(h)], ["dead_letter", ""], "no send is missing");
    } },
    // (rule 6: the broker takes the `Nack` of the first send after its last one, and gives the message up with two on their way, of which only the third needed the `dup`)
    scene(`holes: \`dup\` and \`${what}\`: a next message comes before two sends, for one \`dup\`: the first had its \`Nack\` after the last was made`, p, "j#1:later goNack taken j2#1:later j#3:ack>message_run_as_copy j#2:ack>message_run_as_copy !j"),
    scene(`holes: \`dup\` and \`${what}\`: a next message comes, and two sends never do: both are told at the report`, p, "j#1:nack taken j2#1:later !j>broker_sends_lost"),
    // (more than the `dup` lets be made after a send that is on its way: the broker did not make them, and replaced the message)
    scene(`holes: \`dup\` and \`${what}\`: more sends are missing at a next message than the \`dup\` lets be on their way`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 4") }, "j#1:nack taken j2#1:later>message_replaced"),
    // (a broker that ended the message for another reason made no more sends)
    ...["expired", "purged", "rejected"].map((r) => scene(`holes: \`dup\` and \`${what}\`: a next message shows the dead letter, and the report says ${r}: the last send was never made, and is not lost`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 2") }, `j#1:nack taken j2#1:later !j/${r}`)),
    scene(`holes: \`dup\` and \`${what}\`: a next message shows the dead letter, and the report says purged: that spends no \`loss\``, { ...p, faults: `${p.faults.replace("dead_letter 3", "dead_letter 2")}, loss 1 on jobs` }, "j#1:nack taken j2#1:nack taken !j/purged !j2"),
    // (the next version of the program has other faults, or another order. What it stored says whether the sends were counted at the next message)
    swap(`holes: \`dup\`, and \`${what}\` from the next version on: the \`loss\` that the next message spent is not spent again at the report`, { faults: `${N2}, dup 1 on jobs, loss 1 on jobs` }, "j#1:nack taken j2#1:later", { ...p, faults: `${p.faults.replace("dead_letter 3 on jobs, dup 1 on jobs", "dead_letter 2 on jobs, dup 1 on jobs, loss 1 on jobs")}` }, "!j"),
    swap(`holes: \`dup\` and \`${what}\`, and in order from the next version on: a send that never came is told at the report all the same`, { ...p, faults: p.faults.replace("dead_letter 3", "dead_letter 2") }, "j#1:nack taken j2#1:later", { faults: `${N2}, dup 1 on jobs` }, "!j>broker_sends_lost"),
    swap(`holes: \`dup\` and \`${what}\`, and in order from the next version on: a send that comes late is not lost`, p, "j#1:nack taken j#3:nack taken", { faults: `${N3}, dup 1 on jobs` }, "j#2:nack taken !j"),
    swap(`holes: \`dup\` and \`${what}\`, and in order from the next version on: a send that comes late, after the next message, is not lost`, p, "j#1:nack taken j#3:nack taken j2#1:later", { faults: `${N3}, dup 1 on jobs` }, "j#2:nack>message_run_as_copy !j"),
  ]),
  // (the copy makes no step, and its send came all the same)
  ...([["the report", N2, false], ["a later send that runs", N3, true]] as const).map(([what, faults, more]): Script => ({ name: `9.5: with \`dup\` a copy of a message that is \`presumed\` finds no place, and its send is not lost: ${what}`, p: { faults: `${faults}, dup 1 on jobs`, max: 1 }, async run(h, is) {
    next = "later"; await h.send("j", { n: 1 }); next = "ack"; await h.go(); await h.settle("unknown");
    next = "later"; is(say(await h.send("x", { n: 1, key: "#2" })), "received", "a message of another key has the place");
    is([say(await h.send("j", { n: 2 })), kinds(h)], ["ignored acknowledged", ""], "the second send: no place");
    next = "ack"; await h.go("#2"); await h.settle();
    if (more) { is([say(await h.send("j", { n: 3 })), kinds(h)], ["received", ""], "the third send runs as a copy"); await h.settle(); }
    is([say(await h.report("j")), kinds(h)], ["dead_letter", ""], "no send is missing");
  } })),
  // (over HTTP its record has the answer to the send before)
  { name: "9.5: with `dup` a later send of a message that is `presumed`, each enqueue named, runs as a copy on each host, and is none that was lost", p: { faults: `${N2}, dup 1 on jobs` }, async run(h, is) {
    next = "later";
    await h.send("j", { n: 1, enq: "e" });
    next = "ack";
    await h.go();
    await h.settle("unknown");
    is(say(await h.send("j", { n: 2, enq: "e" })), "received", "the second send");
    if (h.http) is(say(await h.send("j", { n: 2, enq: "e", again: 0 })), "received again", "the same request once more: the record answers it");
    await h.report("j", { enq: "e" });
    is(kinds(h), "", "both sends came");
  } },
  { name: "9.5: with `dup` a send that is missing before a copy that finds no place is told there, and once", p: { faults: `${N3}, dup 1 on jobs`, max: 1 }, async run(h, is) {
    next = "later"; await h.send("j", { n: 1 }); next = "ack"; await h.go(); await h.settle("unknown");
    next = "later"; await h.send("x", { n: 1, key: "#2" });
    is([say(await h.send("j", { n: 3 })), kinds(h)], ["ignored acknowledged", "broker_sends_lost"], "the third send: no place, and the second did not come");
    is([say(await h.report("j")), kinds(h)], ["dead_letter", "broker_sends_lost"], "the report says nothing more");
  } },
  // (in process the host says what became of the later answer first)
  ...([["in order", {}], ["order none", { loose: true }]] as [string, Partial<Program>][]).map(([what, p]): Script => ({ name: `L5: a copy that runs once the last Nack was not known is stale: ${what}`, p: { faults: `${N2}, dup 1 on jobs`, max: 4, back: "P", regret: true, ...p }, async run(h, is) {
    if (!h.data) return;
    next = "later"; await h.send("j", { n: 1 }); next = "ack"; await h.go();
    next = "nack"; await h.send("j", { n: 2 });
    h.answers.reverse(); await h.settle("unknown");
    next = "ack"; await h.send("j", { n: 2 });
    is(h.answers.map((a) => [a.msg, a.nth, a.stale]), [["Ack", "1", "false"], ["Ack", "2", "true"]], "the copy's Ack");
    await h.settle("lost"); await h.settle("unknown");
    next = "nack"; is([say(await h.send("j2", { n: 1 })), h.breaches, h.notices], ["received inferred", [], []], "the next message shows the dead letter");
  } })),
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
  ...([2, 1] as const).map((loss): Script => ({ name: `row 4: a report of a message whose Ack was sent, after the next one: no event, and the host is told${loss === 1 ? " of what a proof assumes, where the `loss` has no room for the Ack" : ""}`, p: { faults: `${N2}, loss ${loss} on jobs` }, async run(h, is) {
    next = "ack";
    await h.send("j1", { n: 1, b: "#b1" }); await h.settle("unknown");
    await h.send("j2", { n: 1 });
    const g = await h.report("j1", { b: "#b1" });
    // (the last delivery did not come, which is one loss; the Ack of the first was lost too, or came late)
    is([say(g), g.events, kinds(h)], ["ignored acknowledged", [], loss === 1 ? "answer_in_time" : ""], "no event");
    is(h.notices.map((t) => [/: (\w+): /.exec(t)?.[1], t.includes('Job("#b1")')]), loss === 1 ? [] : [["dead_letter_after_ack", true]], "the notice has its fields");
  } })),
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
    is(kinds(h), "answer_in_time,ack_refused", "told");
    is(say(await h.send("j", { n: 3 })), "received", "the job comes again, and runs");
  } },
  ...([false, true] as const).map((loose): Script => ({ name: `L5: a last Nack that the broker does not know says nothing while an Ack is on its way${loose ? ", on queues with no order" : ""}`, p: { faults: `${N2}, loss 1 on jobs`, ...(loose ? { loose: true as const } : {}) }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 });
    next = "nack"; await h.send("j1", { n: 2 });
    h.answers.reverse();
    await h.settle("unknown"); await h.settle();
    is([say(await h.send("j2", { n: 1 })), kinds(h)], ["received", "answer_in_time"], "j1 had its Ack: no dead letter; and the broker, which took that Ack, had sent the job again before it");
  } })),
  ...([false, true] as const).map((loose): Script => ({ name: `L5: an Ack that was sent after the last Nack ${loose ? "may have come first, on queues with no order" : "did not come first"}: neither is known to the broker`, p: { faults: N1, back: "P", regret: true, ...(loose ? { loose: true as const } : {}) }, async run(h, is) {
    next = "nack"; await h.send("j1", { n: 1 });
    next = "ack"; await h.go();
    await h.settle("unknown"); await h.settle("unknown");
    is([say(await h.send("j2", { n: 1 })), h.breaches], [loose ? "received" : "received inferred", []], loose ? "the broker may have taken the Ack: no event before j2" : "the broker took the Nack: j1 was given up");
    is([say(await h.report("j1")), h.notices.length], [loose ? "ignored acknowledged" : "ignored told", loose ? 1 : 0], "the report of j1 after that");
  } })),
  { name: "L5: a last Nack that is off its queue, and not known to the broker, waits for an Ack that was sent before it", p: { faults: N2, back: "P", late: true }, async run(h, is) {
    if (!h.data || !h.expire) return;
    next = "ack"; await h.send("j1", { n: 1 });
    next = "nack"; await h.send("j1", { n: 2 });
    await h.expire();
    h.answers.reverse();
    is(h.answers.map((a) => a.msg), ["Nack", "Ack"], "the settlements come in the other order");
    await h.settle("unknown");
    is([say(await h.send("j1", { n: 2 })), h.notices], ["received again", []], "it is not taken as given up, since the broker may have taken the Ack: a retry is a retry");
    is(say(await h.send("j2", { n: 1 })), "deferred acknowledgement", "the next message waits: the broker may have taken the Ack");
    await h.settle("taken");
    is([say(await h.send("j2", { n: 1 })), kinds(h), h.notices], ["received", "answer_in_time", []], "it had its Ack, so no dead letter is made; the breach is of the delivery that came after that Ack was sent");
  } },
  { name: "L5: an Ack that settles as unknown does not speak for the Nack before it, which the broker refused", p: { faults: N1, back: "P", regret: true }, async run(h, is) {
    if (!h.data) return;
    next = "nack"; await h.send("j1", { n: 1 });
    next = "ack"; await h.go();
    h.answers.reverse();
    is(h.answers.map((a) => a.msg), ["Ack", "Nack"], "the broker took the first try of the Ack, whose reply was lost");
    await h.settle("unknown"); await h.settle("lost");
    is([say(await h.send("j2", { n: 1 })), h.notices], ["received", []], "the message had its Ack: no dead letter is made");
  } },
  ...[N1, N2].flatMap((faults) => [false, true].map((loose): Script => ({ name: `L5: an Ack that settles as taken does not speak for the Nack before it, which the broker refused: ${faults.slice(20, 33)}${loose ? ", out of order" : ""}`, p: { faults, back: "P", regret: true, ...(loose ? { loose: true as const } : {}) }, async run(h, is) {
    if (!h.data) return;
    if (faults === N2) { next = "nack"; await h.send("j1", { n: 1 }); await h.settle(); }
    next = "nack"; await h.send("j1", { n: faults === N2 ? 2 : 1 });
    next = "ack"; await h.go();
    h.answers.reverse();
    is(h.answers.map((a) => a.msg), ["Ack", "Nack"], "the broker refused the Nack, and took the Ack");
    await h.settle("taken"); await h.settle("lost");
    is([say(await h.send("j2", { n: 1 })), kinds(h), h.notices], ["received", "nack_refused", []], "the message had its Ack: no dead letter is made");
  } }))),
  // (each row: what the step sends, how its answers settle, in this order, and what became of the message)
  ...([
    ["a message between them says nothing of the Nack, which the broker refused", { mid: true }, [["More", "taken"], ["Nack", "lost"], ["Ack", "taken"]], "had its Ack"],
    ["an Ack that is not known waits for the Nack before it, which the broker took", {}, [["Ack", "unknown"], ["Nack", "taken"]], "given up"],
    ["the same with loss", { faults: `${N1}, loss any on jobs` }, [["Ack", "unknown"], ["Nack", "taken"]], "given up"],
    ["the same, and the Nack is not known either", {}, [["Ack", "unknown"], ["Nack", "unknown"]], "given up"],
    ["an Ack that is not known counts once the Nack before it was refused", {}, [["Ack", "unknown"], ["Nack", "lost"]], "presumed"],
    ["the Nack is refused, and then the Ack is not known", {}, [["Nack", "lost"], ["Ack", "unknown"]], "presumed"],
    ["both are refused", {}, [["Ack", "lost"], ["Nack", "lost"]], "held"],
    ["out of order, an Ack that is not known waits for the Nack, which the broker took", { loose: true }, [["Ack", "unknown"], ["Nack", "taken"]], "given up"],
    ["out of order, an Ack that is not known waits for a Nack that was sent after it, and that the broker took", { loose: true, both: undefined, regret: undefined, back: undefined, undo: true }, [["Ack", "unknown"], ["Nack", "taken"]], "given up"],
    ["out of order, a Nack that is not known, and the Ack was refused", { loose: true }, [["Nack", "unknown"], ["Ack", "lost"]], "given up"],
    ["out of order, neither is known", { loose: true }, [["Nack", "unknown"], ["Ack", "unknown"]], "presumed"],
  ] as [string, Partial<Program>, ["Ack" | "Nack" | "More", How][], string][]).flatMap(([what, o, sets, end]) => [N1, N2].filter((f) => f === N1 || !o.faults).map((faults): Script => ({ name: `L5: ${what} (${faults.slice(20, 33)})`, p: { faults, back: "P", regret: true, both: true, ...o }, async run(h, is) {
    if (!h.data) return;
    if (faults === N2) { next = "nack"; await h.send("j1", { n: 1 }); await h.settle(); }
    next = "ack"; await h.send("j1", { n: faults === N2 ? 2 : 1 });
    for (const [msg, how] of sets) { const k = h.answers.findIndex((a) => a.msg === msg); h.answers.unshift(...h.answers.splice(k, 1)); await h.settle(how); }
    const j2 = say(await h.send("j2", { n: 1 })), r = say(await h.report("j1")), told = h.notices.map((x) => /: (\w+): /.exec(x)?.[1]);
    is([j2, r, told], end === "given up" || end === "held" ? ["received inferred", "ignored told", []] : ["received", "ignored acknowledged", [end === "presumed" ? "dead_letter_after_ack" : "acknowledged_dead"]], end);
  } }))),
  { name: "L5: in order, a Nack that is not known decides, though an Ack after it has not settled", p: { faults: N1, back: "P", regret: true, both: true }, async run(h, is) {
    next = "ack"; await h.send("j1", { n: 1 }); await h.settle("unknown");
    is([say(await h.send("j2", { n: 1 })), h.breaches], ["received inferred", []], "the message was given up");
  } },
  ...([["the Nack is not known, and it was sent first", [["Nack", "unknown"]], "received inferred"], ["the Ack is not known, and the Nack is refused", [["Ack", "unknown"], ["Nack", "lost"]], "received"], ["the Ack is not known, and the Nack has not settled", [["Ack", "unknown"]], "deferred acknowledgement"]] as [string, [string, How][], string][]).map(([what, sets, want]): Script => ({ name: `L5: a Nack and an Ack that left their queue with a later message: ${what}`, p: { faults: N1, back: "P", regret: true, both: true, opens: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 }); await h.go();
    is(h.answers.map((a) => a.msg), ["Nack", "Ack", "Hello"], "what is on its way");
    for (const [msg, how] of [["Hello", "taken"] as [string, How], ...sets]) { h.answers.sort((a) => (a.msg === msg ? -1 : 1)); await h.settle(how); }
    is([say(await h.send("j2", { n: 1 })), h.breaches], [want, []], "the next message");
  } })),
  ...[false, true].map((loose): Script => ({ name: `L5: an Ack that is not known ends the message, though the one before it has not settled: the delivery that crossed them does not run${loose ? ", on queues with no order" : ""}`, p: { faults: N3, ...(loose ? { loose: true as const } : {}) }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 }); await h.send("j1", { n: 2 });
    h.answers.reverse(); await h.settle("unknown");
    is([say(await h.send("j1", { n: 3 })), h.answers.length], ["ignored acknowledged", 1], "the third delivery");
    await h.settle("taken");
    is([say(await h.send("j2", { n: 1 })), h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["received", ["message_not_run"]], "the next message");
  } })),
  ...([["taken", "nothing"], ["unknown", "a report"], ["unknown", "the next message"]] as [How, string][]).map(([how, then]): Script => ({ name: `L5: a Nack before the last is not known to the broker, and the Ack before it can be the reason: the deliveries that crossed the end do not run (the Ack settles as ${how}, then ${then})`, p: { faults: N3, max: 4, undo: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 });
    is(h.answers.map((a) => a.msg), ["Ack", "Nack"], "one step sends both");
    h.answers.reverse(); await h.settle("unknown");
    is([say(await h.send("j1", { n: 2 })), say(await h.send("j1", { n: 3 })), h.answers.length], ["ignored acknowledged", "ignored acknowledged", 1], "the second delivery and the third");
    // (the broker sends the third only when no other send of the message is on its way, so not both of them can have left before the end)
    is(kinds(h), "acknowledged_again", "one send may have crossed the end, and not two");
    if (then === "the next message") is(say(await h.send("j2", { n: 1 })), "deferred acknowledgement", "the next message waits: the third delivery has left, so the broker may have given the message up");
    await h.settle(how);
    if (then === "a report") is([say(await h.report("j1")), kinds(h)], ["dead_letter", "acknowledged_again,answer_in_time"], "the event, and no send is missing");
    else is([say(await h.send("j2", { n: 1 })), kinds(h)], ["received", "acknowledged_again"], "the next message");
  } })),
  { name: "L5: a Nack before the last is not known to the broker, and the Ack was sent after it: the delivery that crossed the end runs", p: { faults: N3, back: "P", regret: true, both: true }, async run(h, is) {
    next = "ack"; await h.send("j1", { n: 1 });
    is(h.answers.map((a) => a.msg), h.http ? ["Nack"] : ["Nack", "Ack"], "one step sends both, and the broker of a host over HTTP gets the first one alone");
    await h.settle("unknown");
    is(say(await h.send("j1", { n: 2 })), "received", "the second delivery");
  } },
  { name: "L5: the same, and the Ack was refused before: the next message shows a dead letter, and no send is missing", p: { faults: N2, max: 4, undo: true, loose: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 });
    h.answers.reverse(); await h.settle("unknown");
    is(say(await h.send("j1", { n: 2 })), "ignored acknowledged", "the second delivery");
    await h.settle("lost");
    is([say(await h.send("j2", { n: 1 })), kinds(h)], ["received inferred", "ack_refused,answer_in_time"], "the next message");
  } },
  { name: "L5: the same, and the report comes before the Ack settles: no send is missing", p: { faults: N2, max: 4, undo: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 });
    h.answers.reverse(); await h.settle("unknown");
    is(say(await h.send("j1", { n: 2 })), "ignored acknowledged", "the second delivery");
    is([say(await h.report("j1")), kinds(h)], ["dead_letter", "answer_in_time"], "the report");
  } },
  ...([[undefined, 1], ["q1", 0]] as const).map(([enq, told]): Script => ({ name: `L5: the same, on a port with loss: the message may be a new enqueue, which is told (${enq ? "not with the broker's identity of it" : "with no identity of it"})`, p: { faults: `${N2}, loss any on jobs`, max: 4, undo: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1, ...(enq ? { enq } : {}) });
    h.answers.reverse(); await h.settle("unknown");
    is([say(await h.send("j1", { n: 2, ...(enq ? { enq } : {}) })), h.notices.length], ["ignored acknowledged", told], "the second delivery");
  } })),
  { name: "L5: a copy that runs once the broker took the last Nack is stale, and what the broker says of its Ack changes nothing", p: { faults: `${N1}, dup 1 on jobs`, max: 4 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1 }); await h.settle();
    next = "ack"; const g = say(await h.send("j", { n: 1 }));
    // (over HTTP the record of the request answers, and nothing runs)
    is([g, h.answers.map((a) => [a.msg, a.stale])], h.http ? ["received again", []] : ["received", [["Ack", "true"]]], "the copy");
    if (!h.http) await h.settle("unknown");
    next = "nack"; is([say(await h.send("j2", { n: 1 })), say(await h.report("j")), h.breaches, h.notices], ["received inferred", "ignored told", [], []], "the next message shows the dead letter");
  } },
  { name: "L5: a settlement that comes once more changes nothing", p: { faults: N1, back: "P", regret: true, both: true }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 });
    const [nack, ack] = h.answers;
    h.answers.splice(0, 2, ack, { ...ack }, nack);
    await h.settle("unknown"); await h.settle("taken"); await h.settle("taken");
    is([say(await h.send("j2", { n: 1 })), h.breaches], ["received inferred", []], "the first word counts");
  } },
  ...([["the refusal settles first", {}, ["Nack", "Ack"], true], ["the Ack settles first", {}, ["Ack", "Nack"], true], ["the port has `loss`", { faults: `${N1}, loss 1 on jobs` }, ["Nack", "Ack"], false], ["the port has `loss`, and the Ack settles first", { faults: `${N1}, loss 1 on jobs` }, ["Ack", "Nack"], false],
    ["the port has `dup`", { faults: `${N1}, dup 1 on jobs` }, ["Nack", "Ack"], false], ["the port has `dup`, and the Ack settles first", { faults: `${N1}, dup 1 on jobs` }, ["Ack", "Nack"], false]] as [string, Partial<Program>, string[], boolean][]).map(([what, o, order, told]): Script => ({ name: `L5: the Nack of a delivery is refused and its Ack is taken: ${what}`, p: { faults: N1, back: "P", regret: true, both: true, ...o }, async run(h, is) {
    if (!h.data) return;
    next = "ack"; await h.send("j1", { n: 1 });
    for (const msg of order) { h.answers.sort((a) => (a.msg === msg ? -1 : 1)); await h.settle(msg === "Ack" ? "taken" : "lost"); }
    is([kinds(h), h.breaches.every((b) => b.includes('id "j1"') && b.includes('key "#k"') && b.includes("delivery 1"))], [told ? "nack_refused" : "", true], "what the host is told");
    is(h.lost!(), what.includes("`dup`") ? [] : ["Nack"], "what is lost, in the trace");
  } })),
  // What one delivery or one report shows to be lost is one sum (docs/design/item2-proof.md 4.8): the sends before it and the `Ack` of an earlier one, each past the `loss` is told, also where either alone has room
  ...([
    ["a send and the Ack before it, with one", `${N3}, loss 1 on jobs`, "j#1:ack j#3:ack>answer_in_time"],
    ["the same, with two", `${N3}, loss 2 on jobs`, "j#1:ack j#3:ack"],
    ["two sends and the Ack, with one", `${N5}, loss 1 on jobs`, "j#1:ack j#4:ack>broker_sends_lost,answer_in_time"],
    ["at a report, two sends and the Ack, with two", `${N3}, loss 2 on jobs`, "j#1:ack unknown !j>answer_in_time"],
    ["the same, with one", `${N3}, loss 1 on jobs`, "j#1:ack unknown !j>broker_sends_lost,answer_in_time"],
    ["at the next message, a send that never came of the one before, and one of its own", `${N3}, loss 2 on jobs`, "j#2:nack taken j2#2:nack>broker_sends_lost"],
  ] as const).map(([what, faults, moves]) => scene(`L5: the losses that come to light together: ${what}`, { faults, max: 4 }, moves)),
  // A message beside the answers that the broker refuses (docs/design/item2-proof.md 4.8): a loss, but where the broker may have been done with the job before it came. Each move is a delivery with what its step does, a later step (`go`), the
  // component's timeout, or a message with its word; `http`: the word is told over HTTP too, where nothing is handed before what is in front of it has its word, so more is known there
  ...([
    ["the port has no `loss`", { more: true }, N2, ["j1 1", "More lost", "Ack taken"], "message_lost", true],
    ["the port has one `loss`, and two are refused", { more: true }, `${N2}, loss 1 on jobs`, ["j1 1", "More lost", "Ack taken", "j2 1", "More lost"], "message_lost", true],
    ["the queues keep no order, and its Ack has no word yet", { more: true, loose: true }, N2, ["j1 1", "More lost"], "", "message_lost"],
    ["the same, once the Ack was refused", { more: true, loose: true }, `${N2}, loss 1 on jobs`, ["j1 1", "Ack lost", "More lost"], "message_lost"],
    ["the port has a `dup`, and that was the last delivery", { more: true }, `${N1}, dup 1 on jobs`, ["j1 1", "More lost"], "", ""],
    ["the same before the last one", { more: true }, `${N2}, dup 1 on jobs`, ["j1 1", "More lost"], "message_lost", true],
    ["the Nack of the last delivery is before it, with no word yet", { back: "P", regret: true, both: true, mid: true }, N1, ["j1 1", "More lost"], ""],
    ["the same, and the broker took that Nack", { back: "P", regret: true, both: true, mid: true }, N1, ["j1 1", "Nack taken", "More lost"], "", ""],
    ["the same, and the broker refused it, its time being over", { back: "P", regret: true, both: true, mid: true }, N1, ["j1 1", "Nack lost", "More lost"], "", ""],
    ["the Nack before it is not of the last delivery", { back: "P", regret: true, both: true, mid: true }, N2, ["j1 1", "More lost"], "message_lost"],
    ["an Ack of a later step is before it, with no word yet", { more: true }, N3, ["j1 1 later", "go", "j1 2", "More lost"], ""],
    ["the same, and the broker still had the job after that Ack", { more: true }, `${N3}, loss 1 on jobs`, ["j1 1 later", "go", "j1 2", "Ack2 lost", "More lost"], "message_lost"],
    ["the same, and a timeout took that Ack off its queue", { more: true, fin: "P", late: true }, N3, ["j1 1 later", "go", "timeout", "j1 2", "More lost"], ""],
    ["an Ack that was counted is before it", { more: true }, `${N3}, loss 1 on jobs`, ["j1 1", "More taken", "j1 2", "More lost"], "message_lost"],
    ["the Ack before it is that of another job", { more: true }, `${N3}, dup 1 on jobs`, ["j1 1", "More taken", "j2 1", "More lost"], "message_lost"],
  ] as [string, Partial<Program>, string, string[], string, (true | string)?][]).map(([what, o, faults, moves, want, http]): Script => ({ name: `L5: a message beside the Ack is refused: ${what}`, p: { faults, max: 4, ...o }, async run(h, is) {
    // (the durable runtime of this host takes 1000 tries to give up a message that is no answer: test/unit-http.ts has it)
    if (h.fences || (!h.data && http === undefined)) return;
    for (const move of moves) {
      const [a, b, c] = move.split(" ");
      if (a === "go") { next = "ack"; await h.go(); } else if (a === "timeout") await h.expire!();
      else if (a.startsWith("j")) { next = c === "later" ? "later" : "ack"; await h.send(a, { n: Number(b) }); } else {
        const of = h.answers.filter((x) => x.msg === a.replace(/\d$/, ""))[a.endsWith("2") ? 1 : 0];
        h.answers.splice(h.answers.indexOf(of), 1); h.answers.unshift(of);
        await h.settle(b as How);
      }
    }
    is(kinds(h), !h.data && typeof http === "string" ? http : want, "what the host is told");
  } })),
  { name: "L5: a retry of a delivery whose Nack was refused makes no step, so it has no Ack of its own", p: { faults: N1, back: "P", regret: true }, async run(h, is) {
    if (!h.data) return;
    next = "nack"; await h.send("j1", { n: 1, rec: "r1" }); await h.settle("lost");
    next = "ack"; is([say(await h.send("j1", { n: 1, rec: "r2" })), h.answers.length], ["received again", 0], "the retry");
    await h.go(); is(h.answers.map((a) => a.rec), ["r1"], "a later Ack is of the first request");
  } },
  ...([[N1, "; the broker sends it once too often"], [N2, ""]] as const).map(([faults, what]): Script => ({ name: `L5: the Nack of a delivery is refused, since its time was over, and the Ack of the next one is taken: no breach of it${what}`, p: { faults }, async run(h, is) {
    if (!h.data) return;
    next = "nack"; await h.send("j1", { n: 1 });
    next = "ack"; await h.send("j1", { n: 2 });
    is(h.answers.map((a) => [a.msg, a.nth]), [["Nack", "1"], ["Ack", "2"]], "the answers");
    await h.settle("lost"); await h.settle("taken");
    is(h.breaches.filter((x) => x.startsWith("nack_refused")), [], "nothing is told");
    next = "nack"; await h.send("j3", { n: 1 });
    next = "ack"; await h.send("j3", { n: 2 });
    h.answers.reverse(); await h.settle("taken"); await h.settle("lost");
    is(h.breaches.filter((x) => x.startsWith("nack_refused")), [], "nor in the other order");
 } })),
  { name: "L5: a last Nack that left its queue with a later message has a word of its own", p: { faults: N1, opens: true }, async run(h, is) {
    if (!h.data) return;
    next = "nack"; await h.send("j1", { n: 1 }); await h.go();
    h.answers.reverse();
    is(h.answers.map((a) => a.msg), ["Hello", "Nack"], "the later one settles first");
    await h.settle("taken"); await h.settle("taken");
    is([say(await h.send("j1", { n: 1 })), h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["received again", ["message_not_run"]], "it is given up: what comes again before its report is not run, and the host is told");
  } },
  { name: "L5: an Ack that is stale ends nothing: the broker took the last Nack before it", p: { faults: N1, back: "P", regret: true }, async run(h, is) {
    if (!h.data) return;
    next = "nack"; await h.send("j1", { n: 1 });
    next = "ack"; await h.go();
    await h.settle(); await h.settle("unknown");
    is([say(await h.send("j2", { n: 1 })), say(await h.report("j1")), h.breaches, h.notices], ["received inferred", "ignored told", [], []], "it is given up: the next message shows its dead letter");
  } },
  { name: "9.2: an Ack that settles as unknown is not known to be taken: a report that comes next is believed", p: { faults: N1 }, async run(h, is) {
    next = "ack"; await h.send("j1", { n: 1 }); await h.settle("unknown");
    is([say(await h.report("j1")), kinds(h), h.notices], ["dead_letter", "answer_in_time", []], "the report");
  } },
  { name: "9.6: a smaller count than that of the last Ack, which settled as unknown, is new work", p: { faults: N2 }, async run(h, is) {
    next = "nack"; await h.send("j1", { n: 1 }); await h.settle();
    next = "ack"; await h.send("j1", { n: 2 }); await h.settle("unknown");
    is([say(await h.send("j1", { n: 1 })), h.answers.length, h.breaches, h.notices], ["received", 1, [], []], "it runs");
  } },
  { name: "9.6: a message that the broker gave up, and that comes again before its report with the count of its last send, is not run, and the host is told", p: { faults: N1 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1 });
    is([say(await h.send("j", { n: 1 })), h.notices], ["received again", []], "before the Nack settles it is a retry, and nothing else");
    await h.settle();
    next = "ack";
    for (const [when, told] of [["once", ["message_not_run"]], ["and again", ["message_not_run", "message_not_run"]]] as const) {
      is(say(await h.send("j", { n: 1 })), "received again", `it does not run, ${when}`);
      is([h.answers.length, h.breaches, h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], [0, [], told], `told each time, ${when}`);
    }
    is(say(await h.report("j")), "dead_letter", "its report");
    is([say(await h.send("j", { n: 1 })), h.notices.length], ["received", 2], "after the report it is new work");
  } },
  { name: "9.6: the same with the identity of the enqueue: a retry gives no notice, and a new enqueue runs", p: { faults: N1 }, async run(h, is) {
    next = "nack"; await h.send("j", { n: 1, enq: "e1" }); await h.settle();
    is([say(await h.send("j", { n: 1, enq: "e1" })), h.notices], ["received again", []], "a retry");
    is([say(await h.send("j", { n: 1, enq: "e2" })), h.notices, h.breaches], ["received inferred", [], []], "a new enqueue");
  } },
  ...(["ack", "nack"] as const).map((how): Script => ({ name: `9.6: two messages with one id, of two keys: from the breach on each is known by what it is, and ${how === "ack" ? "a send that crossed its Ack runs neither again" : "each is given up once"}`, p: { faults: N2, max: 4 }, async run(h, is) {
    const both = [{ key: "#a", b: "#a" }, { key: "#b", b: "#b" }];
    next = how;
    for (const n of how === "ack" ? [1] : [1, 2]) for (const x of both) { is(say(await h.send("7", { ...x, n })), "received", `send ${n} of ${x.key}`); if (how === "nack" && n === 1) is(say(await h.send("7", { ...x, n })), "received again", `a retry of it, of ${x.key}`); await h.settle(); }
    if (how === "ack") for (const n of [2, 2]) for (const x of both) is(say(await h.send("7", { ...x, n })), "ignored acknowledged", `send ${n} of ${x.key}, which had its Ack`);
    else for (const want of ["dead_letter", "ignored told"]) for (const x of both) is(say(await h.report("7", x)), want, `the report of ${x.key}`);
    is([kinds(h), h.answers.length, h.notices.map((t) => /: (\w+): /.exec(t)?.[1])], ["message_id_reused", 0, how === "ack" ? [] : ["dead_letter_again", "dead_letter_again"]], "the breach is told one time, and each second report");
  } })),
  { name: "9.6: two messages with one id, of one key: a delivery and a report are of the one whose fields they have", p: { faults: N1 }, async run(h, is) {
    next = "nack"; await h.send("7", { n: 1, b: "#a" }); await h.settle();
    is(say(await h.send("7", { n: 1, b: "#b" })), "received inferred", "the second one shows that the first was given up"); await h.settle();
    is(say(await h.report("7", { b: "#a" })), "ignored told", "the report of the first, while the broker holds the second");
    is(say(await h.report("7", { b: "#b" })), "dead_letter", "the report of the second");
    next = "ack";
    const ran = await h.send("7", { n: 1, b: "#a" });
    is(say(ran), "received", "the first is sent again by an operator"); await h.settle();
    // (its Ack was taken: the ledger says so, or its record gives the answer of its own step, which has the places of that step)
    const answered = (g: Got) => say(g) === "ignored acknowledged" || (!!h.http && say(g) === "received again" && (g.places === undefined || g.places === ran.places));
    is(answered(await h.send("7", { n: 1, b: "#a" })), true, "the first had its Ack");
    next = "nack";
    is(say(await h.send("7", { n: 1, b: "#b" })), "received", "and the second, sent again, is new work");
    is([answered(await h.send("7", { n: 1, b: "#a" })), h.answers.map((x) => x.msg)], [true, ["Nack"]], "a late send of the first, while the broker holds the second, is not one of the second");
    is(kinds(h), "message_id_reused", "the breach is told one time");
  } },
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
  ...([true, false] as const).map((byReceipt): Script => ({ name: `9.7: the check of an adapter's author: two enqueues of one id, by an adapter that goes by ${byReceipt ? "the receipt" : "the id and the count, which loses the second"}`, p: { faults: N1 }, async run(h, is) {
    if (!h.data) return;
    // the broker gave the first one up while its Ack was on its way, and an operator sent it again: the second one is there, with the same id and count
    next = "later"; await h.send("j", { n: 1, rec: "a1" });
    next = "ack"; await h.go();
    let there: { id: string; n: number; rec: string } | null = { id: "j", n: 1, rec: "b1" };
    const apply = (a: Answer): How => { if (!there || (byReceipt ? there.rec !== a.rec : there.id !== a.of || there.n !== Number(a.nth))) return "unknown"; there = null; return "taken"; };
    is(apply(h.answers[0]), byReceipt ? "unknown" : "taken", "the old Ack");
    is(!!there, byReceipt, byReceipt ? "the second one is there" : "the second one is gone, and did not run");
  } })),
  ...([true, false] as const).map((byReceipt): Script => ({ name: `9.7: the check of an adapter's author: the Nack of the first delivery comes again while the second is out, to an adapter that goes by ${byReceipt ? "the receipt" : "the message's id, which gives the second back"}`, p: { faults: N2 }, async run(h, is) {
    if (!h.data) return;
    let there: { id: string; n: number; rec: string } | null = null, back = 0;
    const apply = (a: Answer): How => { if (!there || there.id !== a.of) return "unknown"; if (byReceipt && there.rec !== a.rec) return "lost"; there = null; back++; return "taken"; };
    next = "nack"; there = { id: "j", n: 1, rec: "a1" }; await h.send("j", { n: 1, rec: "a1" });
    const nack = { ...h.answers[0] };
    is(apply(nack), "taken", "the first time"); await h.settle();
    next = "later"; there = { id: "j", n: 2, rec: "a2" }; is(say(await h.send("j", { n: 2, rec: "a2" })), "received", "the second delivery");
    is([apply(nack), back], byReceipt ? ["lost", 1] : ["taken", 2], "the same Nack again");
    is(there, byReceipt ? { id: "j", n: 2, rec: "a2" } : null, "the second delivery");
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
    is(kinds(h), "answer_in_time", "of the first enqueue alone, whose Ack was sent in the step that took it (9.4)");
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
  { name: "9.3: the component opens a conversation on a key whose message waits at the broker: there is one conversation, and it has that message", p: { faults: N2, opens: true }, async run(h, is) {
    next = "nack"; is(say(await h.send("j", { n: 1 })), "received", "the first delivery, and its Nack"); await h.settle();
    await h.go(); await h.settle();
    if (h.data) is(h.data().state.cv![0].length + h.data().broker!.rest.length, 1, "the conversations of the key");
    next = "ack"; is(say(await h.send("j", { n: 2 })), "received", "the second is a redelivery"); await h.settle();
    // (the message that opens it is no answer: a run that starts again before it has settled hands it over once more, which counts as a copy, 9.7)
    is(h.breaches.map((b) => /^the unit U:\d+:jobs:.* handed again on 'jobs', beyond the port's dup budget .*'copies'/.test(b)), h.starts ? [true] : [], "and the broker did nothing wrong");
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
    is(kinds(h), "answer_in_time", "of the second delivery, which came after the step that sent the first Ack");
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
    is(kinds(h), "answer_in_time", "the assumption of 9.4");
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
  /** the operator moves a message that was given up back to its queue, before its report or after it */ back?: true; /** the broker names each enqueue */ named?: true;
  /** another key has messages with the same ids, which walk on the same port */ twice?: true; /** after a Nack the component may send an Ack */ regret?: true; /** the queues keep no order */ loose?: true;
  /** a request that had its answer comes again at any time, from an adapter that is gone */ ghost?: true;
  /** the step of a delivery fails at times. The broker sent it, so it gives the message up as if the step was made */ fails?: true;
  /** the adapter applies an answer by the message's id and the count, and not by the receipt: it breaks its duty */ blind?: true;
  /** the port has `dedup`: a redelivery is answered from the record of the first delivery */ dedup?: true }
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
  ...([undefined, "any"] as const).flatMap((loss) => [1, 2].map((N): Walk => ({ name: `one id for two messages, of two keys, dead_letter ${N}${loss ? ", loss any" : ""}`, N, ...(loss ? { loss } : {}), resent: true, unheard: true, slow: true, late: true, back: true, twice: true }))),
  ...[1, 2, 3].flatMap((N) => [false, true].map((loose): Walk => ({ name: `a Nack and then an Ack, dead_letter ${N}${loose ? ", on queues with no order" : ""}`, N, slow: true, late: true, mixed: true, regret: true, ...(loose ? { loose: true as const } : {}) }))),
  { name: "a Nack and then an Ack, with copies", N: 1, slow: true, late: true, mixed: true, regret: true, dup: true },
  ...[1, 2].map((N): Walk => ({ name: `a request of an adapter that is gone, each enqueue named, dead_letter ${N}`, N, loss: "any", resent: true, unheard: true, slow: true, late: true, back: true, named: true, ghost: true })),
  ...[1, 2, 3].map((N): Walk => ({ name: `a request of an adapter that is gone, of the message that is held, dead_letter ${N}`, N, resent: true, unheard: true, slow: true, late: true, ghost: true })),
  ...[1, 2].map((N): Walk => ({ name: `sent again, each enqueue named, no loss, dead_letter ${N}`, N, resent: true, unheard: true, slow: true, late: true, back: true, named: true })),
  { name: "sent again, each enqueue named", N: 2, loss: "any", resent: true, unheard: true, slow: true, late: true, back: true, named: true },
  ...[1, 2, 3].flatMap((N) => [false, true].map((named): Walk => ({ name: `steps that fail${named ? ", each enqueue named" : ""}, dead_letter ${N}`, N, fails: true, resent: true, unheard: true, slow: true, late: true, back: true, ...(named ? { named: true as const } : {}) }))),
  ...[1, 2, 3].map((N): Walk => ({ name: `steps that fail, with copies, dead_letter ${N}`, N, fails: true, dup: true, slow: true, late: true, back: true })),
  ...[1, 2].flatMap((N) => [false, true].map((named): Walk => ({ name: `sent again, on a port with dedup${named ? ", each enqueue named" : ""}, dead_letter ${N}`, N, resent: true, unheard: true, slow: true, late: true, back: true, dedup: true, ...(named ? { named: true as const } : {}) }))),
  ...[2, 3].map((N): Walk => ({ name: `steps that fail, a Nack and then an Ack, dead_letter ${N}`, N, fails: true, slow: true, late: true, mixed: true, regret: true, back: true })),
];
/** one enqueue of a message at the broker: `n`, its sends */
interface Enqueue { id: string; e: number; n: number; over?: "acknowledged" | "given up"; ran?: true; /** the runtime was told so */ known?: true; /** it was reported */ said?: true; /** a send of this one was answered as a retry, when the runtime knew that the broker had given up the enqueue before it, or by a smaller count */ deaf?: true;
  /** the first delivery whose step sent its Ack */ own?: number; /** each of these deliveries */ acks?: number[]; /** the broker gave it up while an Ack was on its way */ tired?: true; /** it was sent again after that delivery, so the assumption is false; `seen`: a step or a rejection was made of such a send */ again?: true; seen?: true }
/** What is wrong in one walk: a breach of a sound broker; a dead letter of a message that was not given up, or one more than it was; one that nobody is told of; a job that runs again after its `Ack` settled; an enqueue that ends as
 *  acknowledged and never ran, without a notice */
async function walk(U: Under, c: Walk, seed: number, rounded = false): Promise<string | null> {
  const faults = [`redeliver on jobs, dead_letter ${c.N} on jobs`, c.loss && `loss ${c.loss} on jobs`, c.dup && "dup 9 on jobs", c.reorder && "reorder 9 on jobs"].filter(Boolean).join(", ");
  const h = await inProcess(U, { faults, ...(c.regret ? { back: "P", regret: true as const } : {}), ...(c.loose ? { loose: true as const } : {}), ...(c.dedup ? { dedup: true } : {}) }, seed % 2 === 0);
  if (!c.twice) return alone(h, c, seed, rounded).all();
  // (two keys, each with its own broker's queue, take turns on one port)
  const two = ["#k", "#l"].map((key, n) => alone(ofKey(h, key), c, 2 * seed + n, rounded));
  for (let n = 0, over = [false, false]; n < 900 && !over.every(Boolean); n++) { const k = over[0] || (!over[1] && (n * 7 + seed) % 5 < 2) ? 1 : 0; over[k] = !(await two[k].next()); }
  return two[0].wrong() ?? two[1].wrong();
}
/** what one key sees of a host: its own answers, breaches and notices */
function ofKey(h: Host, key: string): Host {
  const mine: Answer[] = [], seen = new Set<Answer>(), about = (l: string[]) => l.filter((t) => t.includes(`key "${key}"`));
  const pull = () => { for (const a of h.answers) if (a.key === key && !seen.has(a)) { seen.add(a); mine.push(a); } };
  const then = async <T>(x: Promise<T>): Promise<T> => { const got = await x; pull(); return got; };
  return { ...h, answers: mine, get breaches() { return about(h.breaches); }, get notices() { return about(h.notices); },
    send: (id, o) => then(h.send(id, { ...o, key })), report: (id, o) => then(h.report(id, { ...o, key })), go: () => then(h.go(key)),
    async settle(how) { const a = mine.shift()!, k = h.answers.indexOf(a); h.answers.unshift(...h.answers.splice(k, 1)); await h.settle(how); pull(); },
    data() { const d = h.data!() as InstanceData | null; return (!d ? null : { ...d, state: { ...d.state, cv: d.state.cv!.map((cs) => cs.filter((x) => x.k === key)) } }) as never; } };
}
function alone(h: Host, c: Walk, seed: number, rounded: boolean): { next(): Promise<boolean>; all(): Promise<string | null>; wrong(): string | null } {
  let s = seed * 7919;
  // (`Math.imul`: the product is past 2^53, where a number is rounded, and the rounded generator soon repeats some 10,000 values for ever)
  const rnd = () => (s = ((rounded ? s * 1103515245 : Math.imul(s, 1103515245)) + 12345) & 0x7fffffff) / 0x7fffffff, pick = (n: number) => Math.floor(rnd() * n);
  const log: string[] = [];
  let made = 0, held: Enqueue | null = null, wrong: string | null = null, loss = c.loss === "any" ? Infinity : c.loss ?? 0, unanswered = false, copies = 0;
  const all: Enqueue[] = [], sends: { q: Enqueue; n: number; rec?: string; copy?: true }[] = [], reports: Enqueue[] = [], letters = new Map<string, number>(), at: Enqueue[] = [];
  const took = new Map<Answer, How>();
  let refused = false, failed = false;
  const bad = (what: string) => { wrong ??= `${what}: ${log.join("; ")}`; };
  // (the messages of the second key have the ids of the first one's, and other fields)
  const mark = c.twice && seed % 2 ? "l" : "", b = (id: string) => `#${mark}${id}`;
  const of = (id: string) => all.filter((q) => q.id === id), noticed = (id: string, ...kinds: string[]) => h.notices.some((t) => t.includes(`id "${id}"`) && kinds.some((k) => t.includes(`: ${k}: `)));
  const event = (id: string) => {
    letters.set(id, (letters.get(id) ?? 0) + 1);
    if (letters.get(id)! > of(id).filter((q) => q.over === "given up").length) bad(`a dead letter of ${id} that the broker did not give up`);
  };
  /** by the receipt: which delivery it is of */
  const receipts = new Map<string, { q: Enqueue; n: number }>(), gone: { q: Enqueue; n: number; rec: string }[] = [];
  let nth = 0;
  /** the enqueue that an answer is about, for a broker that has the receipt, or only the id and the count */
  const about = (a: Answer): Enqueue | undefined => (c.blind ? (held && held.id === a.of && held.n >= Number(a.nth) ? held : undefined) : receipts.get(a.rec ?? "")?.q);
  const enqueue = (id: string) => { held = { id, e: all.length + 1, n: 1 }; all.push(held); sends.push({ q: held, n: 1 }); };
  const ended = (how: "acknowledged" | "given up") => { held!.over = how; if (how === "given up") { reports.push(held!); if (held!.own) held!.tired = true; } held = null; };
  /** the answers that the component has made are about the delivery that it took last */
  let work: Enqueue | null = null;
  const answered = () => { while (at.length < h.answers.length) { at.push(work!); const a = h.answers[at.length - 1]; if (receipts.get(a.rec ?? "")?.q !== work) bad(`${a.msg} of ${a.of}#${a.nth} has the receipt ${a.rec}, of another delivery`);
    // (with no order the broker may take the Nack before the Ack)
    if ((c.loose || c.reorder) && a.msg === "Nack" && a.stale !== "true" && work && Number(a.nth) >= c.N && work.own === Number(a.nth)) delete work.own; } };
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
    if (held && !sends.some((x) => x.q === held && !x.copy)) can.push(async () => { if (held!.n < c.N) { held!.n++; sends.push({ q: held!, n: held!.n }); } else {
      // (its time was over while an Ack of it was on its way, or before the broker, which refused it, had it)
      if (held!.own || h.answers.some((a, k) => a.msg === "Ack" && at[k] === held && took.get(a) !== "lost")) held!.tired = true;
      log.push(`${held!.id} given up${held!.tired ? ", its Ack too late" : ""}`);
      ended("given up");
    } });
    const old = gone.filter((x) => c.named || x.q === held);
    if (c.ghost && quiet && old.length) can.push(async () => {
      const x = old[pick(old.length)], was = h.answers.length, g = await h.send(x.q.id, { n: x.n, rec: x.rec, b: b(x.q.id), ...(c.named ? { enq: `e${x.q.e}` } : {}) });
      log.push(`a late request of ${x.q.id}#${x.n}: ${say(g)}`);
      if (g.inferred || h.answers.length > was || (!g.replayed && g.outcome !== "ignored" && g.outcome !== "deferred")) bad(`a late request of ${x.q.id}#${x.n} is ${say(g)}`);
    });
    if (sends.length) can.push(async () => {
      const k = unanswered || !c.reorder ? 0 : pick(sends.length), x = sends[k], { id } = x.q;
      if (loss > 0 && !unanswered && !x.copy && rnd() < 0.3) { loss--; sends.splice(k, 1); log.push(`${id}#${x.n} lost`); return; }
      next = c.fails && !x.copy && rnd() < 0.3 ? "throw" : (["ack", "nack", "later"] as const)[pick(c.slow ? 3 : 2)];
      const was = h.data!() as InstanceData | null, gaveUp = !!was && [...was.state.cv![0], ...(was.broker?.rest ?? []).map(([, conv]) => conv)].some((v) => v.k === (c.twice && mark ? "#l" : "#k") && !!v.rd && v.nk! > c.N);
      const heard = h.notices.length, had = h.answers.length, does = next, g = await h.send(id, { n: x.n, rec: x.rec ??= (receipts.set(`r${mark}${++nth}`, { q: x.q, n: x.n }), `r${mark}${nth}`), b: b(id), ...(c.named ? { enq: `e${x.q.e}` } : {}) });
      if ((gaveUp || (was?.broker?.kept ?? []).some(([qk, y]) => qk === `0|${JSON.stringify(c.twice && mark ? "#l" : "#k")}` && y.id === id && y.d! > x.n)) && g.replayed && !c.named && !c.dup) x.q.deaf = true;
      log.push(`${id}#${x.n}${x.copy ? " (copy)" : ""} comes, ${does}: ${say(g)}`);
      // (9.4: the time of a delivery whose step sent its Ack was over, since the broker sends the message again)
      if (x.q.own !== undefined && x.n > x.q.own) { x.q.again = true; if (!g.replayed && (g.outcome === "received" || g.outcome === "rejected")) x.q.seen = true; }
      // (rule 12: the record gave the Ack of a later step again, in the step that took this delivery)
      if (g.outcome === "replayed" && !c.dup && !c.loss && h.answers.slice(had).some((a) => a.msg === "Ack")) x.q.own ??= x.n;
      // (the event of the message before it stays, though the step of this one fails: the notice tells of it)
      if (g.outcome === "error") for (const t of h.notices.slice(heard)) { const who = /: dead_letter_inferred: .*id "([^"]+)"/s.exec(t)?.[1]; if (who) event(who); }
      if (g.outcome === "error") { failed = true; unanswered = false; sends.splice(k, 1); return; }
      if (g.inferred) event(String((g.inferred as { event: { values: unknown[] } }).event.values.find((v) => /^#l?j\d/.test(String(v)))).slice(1 + mark.length));
      if (!g.replayed && g.outcome === "rejected") x.q.ran = true;
      if (!g.replayed && g.outcome === "received") {
        if (x.q.over === "acknowledged" && x.q.known && !c.dup) bad(`${id} runs after its Ack settled`);
        x.q.ran = true;
        work = x.q;
        if (does === "ack" && !c.dup) { x.q.own ??= x.n; (x.q.acks ??= []).push(x.n); }
      }
      // (the broker holds the message, so it took no Ack of it; one that an operator sent again is judged at the end)
      if (g.outcome === "ignored" && held === x.q && !c.back && !c.dup) bad(`${id} is taken for one that had its Ack`);
      answered();
      // (turned down: the same delivery again; its reply lost: again before anything else of the key)
      if (g.outcome === "deferred" || g.outcome === "refused") return;
      if (c.resent && rnd() < 0.3) { unanswered = true; if (k) sends.unshift(...sends.splice(k, 1)); return; }
      unanswered = false;
      sends.splice(k, 1);
      if (c.ghost) gone.push({ q: x.q, n: x.n, rec: x.rec! });
      if (c.dup && copies < 9 && rnd() < 0.3) { copies++; sends.splice(pick(sends.length + 1), 0, { ...x, copy: true }); }
      // (9.4: the adapter acknowledges a message that is answered so)
      if (g.outcome === "ignored" && held === x.q) { log.push(`${id} acknowledged by the adapter`); ended("acknowledged"); }
    });
    if (c.mixed) {
      const left = h.answers.filter((a) => !took.has(a)), first = left[c.loose ? pick(left.length) : 0] as Answer | undefined, q = first && at[h.answers.indexOf(first)];
      if (first) can.push(async () => {
        const has = !!held && held === about(first);
        // (its lease was over: the broker has the message, and does not take the answer)
        if (has && rnd() < 0.25) { took.set(first, "lost"); refused = true; log.push(`${first.msg} of ${first.of}#${first.nth} refused`); return; }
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
      const a = h.answers[0], q = at[0], has = !!held && held === about(a);
      if (c.loss === "any" && has && rnd() < 0.2) { log.push(`${a.msg} of ${a.of}#${a.nth} refused`); at.shift(); await h.settle("lost"); return; }
      if (has && a.msg === "Ack") { ended("acknowledged"); if (c.unheard && rnd() < 0.5) { log.push(`Ack of ${a.of}#${a.nth} taken, no reply`); return; } } else if (has && Number(a.nth) >= c.N) ended("given up");
      log.push(`${a.msg} of ${a.of}#${a.nth} ${has ? "taken" : "unknown"}`);
      at.shift();
      await h.settle(has ? "taken" : "unknown");
      if (a.msg === "Ack") q.known = true;
    });
    if (reports.length && quiet) can.push(async () => { const q = reports.shift()!, { id, e } = q, g = await h.report(id, { b: b(id), ...(c.named ? { enq: `e${e}` } : {}) }); log.push(`report of ${id}: ${say(g)}`); q.said = true; if (g.outcome === "dead_letter") event(id); });
    const at0 = c.slow ? h.data!()?.state.cv![0].find((x) => x.o === 1) : undefined;
    if (at0) can.push(async () => { next = at0.mv === "P" || pick(2) ? "ack" : "nack"; await h.go(); log.push(`answers ${next}`); answered(); });
    if (!can.length) return false;
    await can[pick(can.length)]();
    // (a refused Ack is a breach where nothing may be lost, and the walk goes on)
    // (and so is a send whose step failed: it reached no step, which spends `loss`)
    const told = h.breaches.find((b) => !((failed || beyond()) && /^(broker_sends_lost|message_replaced|acknowledged_again):/.test(b)) && !(refused && !c.loss && /^n?ack_refused:/.test(b)) && !(c.twice && b.startsWith("message_id_reused:")) && !(b.startsWith("answer_in_time:") && all.some((q) => (excuses(b, q)) && b.includes(`id "${q.id}"`))));
    if (told) bad(told.split(":")[0]);
    return !wrong;
  };
  /** With a `loss` that has an end: the sends that were lost, and the Acks that came after their delivery's time, are together more than it. The runtime cannot tell which of them is the one too many, so the breach may have the name
   *  of any that counts a loss. (The fault injector holds against the model that it is told as soon as the `loss` is spent) */
  const beyond = (): boolean => typeof c.loss === "number" && all.reduce((n, q) => n + (q.acks ?? []).filter((d) => q.n > d || q.over === "given up").length, 0) > loss;
  /** Whether the broker of this walk did what the breach `b` says of `q`, after the step that sent the Ack. (An Ack that it did not take may be a loss; one that it took may not) */
  const excuses = (b: string, q: Enqueue): boolean => {
    if (c.loss && !b.includes(", and had sent the message again before") && !beyond()) return false;
    return !!(b.includes("sent the message again") ? q.again : q.tired && q.own);
  };
  let turns = 0;
  // (it ends when nothing is left to do, or something is wrong)
  const next1 = async (): Promise<boolean> => { if (wrong || turns++ >= 450) return false; const more = await turn(turns > 50); return !wrong && (more || turns <= 50); };
  const judged = (): string | null => {
  const late = (id: string, what = "gave the message up") => h.breaches.some((t) => t.startsWith("answer_in_time:") && t.includes(what) && t.includes(`id "${id}"`));
  if (!wrong) for (const q of all) if (q.seen && !c.loss && (c.named || of(q.id)[0] === q) && !late(q.id, "sent the message again")) bad(`${q.id} was sent again after the step that sent its Ack, and the assumption is not named`);
  // (a second enqueue without a name leaves it open which one the report is of)
  if (!wrong) for (const q of all) if (q.tired && q.own && q.said && !c.loss && (c.named || of(q.id)[0] === q) && !late(q.id)) bad(`${q.id} was given up while the Ack of the step that took it was on its way, and the assumption is not named`);
  // (a notice stands for what it says, and for no more)
  if (!wrong) for (const id of new Set(all.map((q) => q.id))) {
    // (one that the operator moved before it was reported is one that nobody said was given up)
    const gone = of(id).filter((q) => q.said).length;
    if ((letters.get(id) ?? 0) < gone && !late(id) && !noticed(id, "dead_letter_again", "dead_letter_after_ack", "message_run_as_copy")) bad(`${gone} reports of ${id}, and ${letters.get(id) ?? 0} dead letters`);
    if (of(id).some((q) => q.over === "acknowledged" && !q.ran) && !noticed(id, "message_not_run")) bad(`an enqueue of ${id} acknowledged that never ran, and no notice`);
    // (while an answer to the last send is on its way the runtime cannot know that the next one is not a retry of it)
    if (of(id).some((q) => q.deaf) && !noticed(id, "message_not_run")) bad(`an enqueue of ${id} came after the broker had given up the one before it, was answered as a retry, and no notice`);
  }
  return wrong;
  };
  return { next: next1, wrong: judged, async all() { while (await next1()); return judged(); } };
}

// ---- the durable runtime alone: a stop at each point of a run, and a store from before the ledger

interface Run { rt: DurableRuntime; hands: { done(how: string): void }[] }
/** a breach that was told before, as a notice: a retry after the stop has it, so it does not say that the stored one was told */
const AGAIN = /This breach was told before under this name/;
/** A run of the same moves, stopped at the `k`-th point of its first life and started again from its store: what the host was told in all */
async function stopped(U: Under, k: number): Promise<{ told: string[]; over: boolean }> {
  const gen = await generated({ faults: `${N2}`, props: "property nd: never jobs~DeadLetter" }), store = new U.MemoryStore(), told: string[] = [];
  let left = k, g = 0, w!: Run;
  class Stop extends Error {}
  const stop = (e: unknown): boolean => { for (let x = e as { cause?: unknown } | undefined; x; x = x.cause as never) if (x instanceof Stop) return true; return false; };
  const start = (): void => {
    const mine = ++g, hands: Run["hands"] = [];
    w = { hands, rt: new U.DurableRuntime(gen, { externals, store, generation: g, copies: () => false, transport: (h: never) => { hands.push(h); }, onNotice: (t: string) => { const k = ABOUT.exec(t); if (k && !AGAIN.test(t)) told.push(k[1]); }, onUnknown: () => {},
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
  // the broker gave j3 up, and it comes again before its report: a notice, in a commit without a step
  send("j3", 2); settle(); send("j3", 2);
  return { told, over: left > 0 };
}
/** The last move of a run is made once, and the run ends at each point of it; no request comes again. What its commit has to tell is then told by that commit's record
 *  alone: a retry would tell a notice a second time, and hide that the stored one was lost. `last`: the move, and `want`: what the host is told of it */
interface Word { name: string; faults: string; before: (r: Moves) => void; last: (r: Moves) => void; want: RegExp }
interface Moves { send(id: string, n: number, how: typeof next, enq?: string): void; report(id: string, reason?: string, enq?: string): void; settle(how?: string): void }
const WORDS: Word[] = [
  { name: "a notice of a delivery that makes no step", faults: N2, before: (r) => { r.send("j", 1, "nack"); r.settle(); r.send("j", 2, "nack"); r.settle(); }, last: (r) => r.send("j", 2, "ack"), want: /message_not_run/ },
  { name: "a notice of a report that changes nothing", faults: N1, before: (r) => { r.send("j", 1, "nack"); r.settle(); r.report("j"); }, last: (r) => r.report("j"), want: /dead_letter_again/ },
  { name: "a notice of a delivery whose own step throws", faults: N1, before: (r) => { r.send("j", 1, "nack"); r.settle(); }, last: (r) => r.send("j2", 1, "throw"), want: /dead_letter_inferred/ },
  { name: "a breach that was told before, told as a notice", faults: N2, before: (r) => { r.send("j", 1, "later", "e1"); r.report("j", "purged", "e1"); r.send("j", 1, "later", "e2"); }, last: (r) => r.report("j", "purged", "e2"), want: AGAIN },
  { name: "a breach of a report", faults: N2, before: (r) => { r.send("j", 1, "later"); }, last: (r) => r.report("j", "purged"), want: /message_dropped/ },
  { name: "a breach of a delivery", faults: N3, before: (r) => { r.send("j", 1, "nack"); r.settle(); }, last: (r) => r.send("j", 3, "nack"), want: /broker_sends_lost/ },
  { name: "a breach of a settlement", faults: N2, before: (r) => { r.send("j", 1, "ack"); }, last: (r) => r.settle("kept"), want: /ack_refused/ },
  { name: "a property that a report breaks", faults: N1, before: (r) => { r.send("j", 1, "nack"); r.settle(); }, last: (r) => r.report("j"), want: /violated nd/ },
];
async function onlyWord(U: Under): Promise<string | null> {
  for (const w of WORDS) for (const engine of [false, true]) {
    const gen = await generated({ faults: w.faults, props: "property nd: never jobs~DeadLetter" });
    let left0 = 0;
    for (let k = 1; ; k++) {
      const mem = new U.MemoryStore(), emu = new Emu(), at = `${w.name}, on ${engine ? "the engine" : "the reference store"}, a stop at the point ${k}, and no request after it: `;
      let told: string[] = [], hands: Run["hands"] = [], left = Infinity, store!: { read(e: string): { state: { man: { v: number } } | null } };
      const run = (generation: number): Run["rt"] => {
        store = (engine ? new U.Engine(emu, { nonce: String(generation).repeat(32) } as never) : mem) as never;
        hands = [];
        const mine = hands, rt = new U.DurableRuntime(gen, { externals, store, generation, copies: () => false, transport: (h: never) => { mine.push(h); }, onUnknown: () => {}, onNotice: (t: string) => { told.push(t); }, onBreach: (_e: string, b: string[]) => { told.push(...b); },
          onViolation: (_e: string, v: { property?: string }) => { told.push(`violated ${v.property}`); }, hook: () => { if (--left === 0) throw new Error("the run ends"); } } as never);
        rt.start();
        return rt;
      };
      const of = (rt: Run["rt"]): Moves => ({
        send: (id, delivery, how, enqueued) => { next = how; rt.receive("e", "jobs", "Job", ["#b"], { key: "#k", id, delivery, enqueued } as never); },
        report: (id, reason, enqueued) => { rt.deadLetter("e", "jobs", "Job", ["#b"], { key: "#k", id, reason, enqueued } as never); },
        settle: (how = "taken") => { hands.shift()!.done(how); },
      });
      const first = of(run(1));
      w.before(first);
      const was = store.read("e").state!.man.v;
      told = []; left = k;
      try { w.last(first); } catch (e) { if (left > 0 && next !== "throw") throw e; }
      const over = left > 0, once = told.filter((t) => w.want.test(t)).length;
      left = Infinity;
      // (what the store has once the run has ended, read by the next one before it does anything)
      const second = run(2), done = store.read("e").state!.man.v > was;
      second.wake("e");
      made0.checks++;
      const n = told.filter((t) => w.want.test(t)).length;
      if (done && n < 1) return `${at}its commit is stored, and the host is told nothing of it`;
      if (!done && n > 0) return `${at}its commit is not stored, and the host is told ${n} times`;
      if (over) { if (!done || once !== 1) return `${at}a run with no stop tells it ${once} times`; if (!left0 || k < 4) return `${at}no stop is between the commit and the word`; break; }
      if (done) left0++;
    }
  }
  return null;
}
/** what is wrong with the durable runtime, or null */
async function durableAlone(U: Under): Promise<string | null> {
  const whole = (await stopped(U, Infinity)).told, count = (told: string[], x: string) => told.filter((y) => y === x).length, kindsOf = [...new Set(whole)];
  if (count(whole, "violated nd") !== 3 || count(whole, "broker_sends_lost") !== 1 || count(whole, "message_not_run") !== 1) return `a run with no stop tells ${whole.join()}`;
  for (let k = 1; ; k++) {
    const { told, over } = await stopped(U, k);
    if (over) { if (k < 40) return `only ${k - 1} points`; made0.checks += k; break; }
    // (a stop after the commit of a report, and before its answer: the report comes again, and that is told)
    for (const x of new Set([...kindsOf, ...told])) if (count(told, x) < count(whole, x) || (!kindsOf.includes(x) && x !== "dead_letter_again")) return `a stop at the point ${k}: the host is told ${x} ${count(told, x)} times, and not ${count(whole, x)} at least`;
  }
  const word = await onlyWord(U);
  if (word !== null) return word;
  // 9.8: a unit of two messages, of which one makes no step: the record of its own step answers for that one, and the unit's for the other
  {
    const rt = new U.DurableRuntime(await generated({ faults: N2 }), { externals, store: new U.MemoryStore(), generation: 1, copies: () => false, transport: (h: { done(x: string): void }) => { h.done("taken"); }, onNotice: () => {}, onBreach: () => {} } as never);
    rt.start();
    next = "ack";
    const one = (id: string, delivery: number) => { const d = rt.receive("e", "jobs", "Job", ["#b"], { id, key: "#k", delivery, retry: true } as never); return `${d.outcome}${d.reason ? ` ${d.reason}` : ""}`; };
    const unit = () => rt.receiveUnit("e", "jobs", [{ msg: "Job", values: ["#b"], id: "j", delivery: 2 }, { msg: "Job", values: ["#b"], id: "j2", delivery: 1 }] as never, { key: "#k" } as never).deliveries.map((d) => d.outcome).join();
    const got = [one("j", 1), unit(), one("j", 1), one("j2", 1), unit(), one("j2", 1)].join("; "), want = "received; ignored,received; received; received; ignored,ignored; received";
    made0.checks++;
    if (got !== want) return `9.8: a unit with a message that makes no step: ${got}, and not ${want}`;
  }
  // 9.8: a signed delivery that makes no step, and the run ends at each point of it: a notice whose answer went out is told, by the next run if not by this one; and a
  // request of an older run of its sender is refused after it
  for (let k = 1; ; k++) {
    const store = new U.MemoryStore(), told: string[] = [], hands: Run["hands"] = [], gen = await generated({ faults: N2 });
    let left = Infinity, answered = false, cut = false;
    const run = (generation: number) => { const rt = new U.DurableRuntime(gen, { externals, store, generation, copies: () => false, transport: (h: never) => { hands.push(h); }, onNotice: (t: string) => { if (t.includes("message_not_run")) told.push(t); }, onBreach: () => {}, onUnknown: () => {},
      hook: () => { if (generation === 1 && --left === 0) throw new Error("stopped"); } } as never); rt.start(); return rt; };
    const unit = (rt: Run["rt"], delivery: number, generation: number) => rt.receiveUnit("e", "jobs", [{ msg: "Job", values: ["#b"], id: "j", delivery }] as never, { key: "#k", from: "S", generation, ack: () => { answered = true; } } as never);
    const rt = run(1);
    next = "ack";
    unit(rt, 1, 1); hands.shift()!.done("absent");
    left = k; answered = false;
    try { unit(rt, 2, 2); } catch { cut = true; }
    const said = answered, next2 = run(2);
    next2.wake("e");
    made0.checks++;
    if (said && told.length < 1) return `9.8: a signed delivery that makes no step, and a stop at the point ${k}: its notice is told by no run`;
    let old = "";
    try { unit(next2, 2, 1); } catch (e) { old = (e as Error).message; }
    if (said && !/generation/.test(old)) return `9.8: a signed delivery that makes no step, and a stop at the point ${k}: a request of the run before its sender's is taken (${old || "no error"})`;
    if (!cut) { if (k < 4) return `9.8: a signed delivery that makes no step has only ${k - 1} points`; break; }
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
// ---- messages that differ in an instant or a value of a timeline alone (9.6), in process and over HTTP

/** what is wrong, or null. The clock and the counter are at 100 and go on by one before each move; a message has its instant or its value as the wire has it */
async function moved(U: Under): Promise<string | null> {
  const L3 = ", dead_letter 3 on jobs";
  for (const field of ["time[0ms..1h]", "Height[0..2000]"]) for (const letter of [true, false]) {
    const name = `moved ${field} ${letter}`;
    if (!made.has(name)) made.set(name, await loadGenerated(load(`type K = opaque
type Height = timeline
contract Deliver { key m: K  message Job(h: ${field})  message Ack  message Nack  queue 9  protocol { initial R  R ? Job -> W  W ! Ack -> R  W ! Nack -> R } }
service S { provides jobs: Deliver max 2  external ack(m: K): bool  ${field[0] === "t" ? "time { timer lag 50ms }" : ""} faults { redeliver on jobs${letter ? L3 : ""} } }`, "component C for S { on jobs[m]?Job(h) { if ack(m) { send jobs[m]!Ack } else { send jobs[m]!Nack } } }"), tmp, `moved${made.size}`));
    const gen = made.get(name) as never;
    for (const way of ["in process", "stored", "serveHttp", "serveDurable"] as const) {
      let at = 100;
      const told: string[] = [], answers: { of?: string; stale?: string; nth?: string; done: (how: How) => void | Promise<void> }[] = [];
      const hooks = { clock: () => at, ...(field[0] === "t" ? {} : { counters: { Height: () => at } }), externals, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: (x: string) => { if (ABOUT.test(x)) told.push(x); } };
      let send: (id: string, h: number, n?: number, report?: boolean) => Promise<string>, close = async (): Promise<void> => {};
      const wait = async (f: () => boolean) => { for (let t = Date.now(), turns = 0; !f(); turns++, await new Promise((r) => setTimeout(r, 2))) if (Date.now() - t > 5000 && turns > 500) throw new Error("waited 5 s for the broker"); };
      if (way === "in process" || way === "stored") {
        const opts = { ...hooks, schedule: () => {}, output: (o: Outbound) => { answers.push({ of: o.answers?.id, stale: String(o.answers?.stale), nth: String(o.answers?.delivery), done: (how) => { rt.settle("e", "jobs", o.ref ?? o.id, how as never); } }); } };
        let rt = new U.Runtime(gen, opts as never);
        send = async (id, h, n, report) => {
          if (way === "stored" && rt.exportInstance("e")) { const d = JSON.parse(JSON.stringify(rt.exportInstance("e"))); rt = new U.Runtime(gen, opts as never); rt.importInstance("e", d); }
          const o = { key: "#k", ...(id ? { id } : {}), ...(n !== undefined ? { delivery: n } : {}) };
          try { const d = report ? rt.deadLetter("e", "jobs", "Job", [h], o as never) : rt.receive("e", "jobs", "Job", [h], o); return `${d.outcome}${d.reason ? ` ${d.reason}` : ""}${d.replayed ? " again" : ""}`; } catch (e) { if (/BadMessage/.test(String((e as Error).constructor.name))) return "bad"; throw e; }
        };
      } else {
        const broker = http.createServer((q, a) => { q.resume(); q.on("end", () => { answers.push({ of: q.headers["answers-id"] as string, stale: q.headers["answers-stale"] as string, nth: q.headers["answers-delivery"] as string, done: async (how) => { a.writeHead(how === "lost" ? 410 : 200, { "content-type": "application/json" }).end(how === "unknown" ? '{"outcome":"unknown"}' : "{}"); await wait(() => settled(s, q.headers["message-id"] as string)); } }); }); });
        await new Promise<void>((r) => broker.listen(0, "127.0.0.1", r));
        const more = { peers: { jobs: `http://127.0.0.1:${(broker.address() as AddressInfo).port}` } };
        const s = (way === "serveHttp" ? await U.serveHttp(gen, hooks as never, more as never) : await U.serveDurable(gen, { ...hooks, ...more, store: new U.MemoryStore(), generation: 1, peerAuth: "none" } as never)) as { url: string; close(o?: { stop?: boolean }): Promise<void> };
        send = async (id, h, n, report) => {
          const r = await fetch(`${s.url}/v0/e/jobs/Job${report ? "/~DeadLetter" : ""}`, { method: "POST", headers: { "content-type": "application/json", "conversation-key": "#k", ...(id ? { "message-id": id } : {}), ...(n !== undefined ? { "delivery-count": String(n) } : {}) }, body: JSON.stringify({ h }) });
          const d = await r.json() as { outcome?: string; reason?: string };
          return r.status === 400 ? "bad" : `${d.outcome ?? r.status}${d.reason ? ` ${d.reason}` : ""}${r.headers.get("idempotent-replayed") ? " again" : ""}`;
        };
        close = async () => { broker.closeAllConnections(); await s.close({ stop: true }); broker.close(); };
      }
      try {
        /** the kinds told since the last move */
        const kinds = () => told.splice(0).map((x) => /(?:^|: )(\w+): /.exec(x)?.[1]).join();
        const is = async (does: typeof next, id: string, h: number, n: number | undefined, want: string, report = false): Promise<string | null> => {
          at++; next = does;
          const had = answers.length, got = [await send(id, h, n, report), kinds()].filter(Boolean).join(": ");
          made0.checks++;
          if (got !== want) return `${way}, ${name}: ${report ? "the report of " : ""}${id || "a job"} with ${h}${n ? `, send ${n}` : ""}, at ${at}: ${got}, and not ${want}`;
          // (over HTTP an answer waits behind the one of the job before it)
          if (/^received(:|$)/.test(want) && !(id === "" && h === 1005)) await wait(() => answers.length > had);
          return null;
        };
        const settle = async (how: How = "taken") => { await answers.at(-1)!.done(how); };
        let w: string | null;
        if (letter) {
          // (the broker sends the message again with the value that it has, whatever the clock says by then)
          if ((w = await is("nack", "j", 1001, 1, "received"))) return w; await settle();
          if ((w = await is("ack", "j", 1001, 2, "received"))) return w;
          if ((w = await is("ack", "j", 1001, 2, "received again"))) return w; await settle();
          if ((w = await is("ack", "j", 1005, 1, "received: message_id_reused"))) return w; await settle();
          if ((w = await is("ack", "j", 1005, 1, "ignored acknowledged"))) return w;
          if ((w = await is("nack", "k", 1001, 3, "received: broker_sends_lost"))) return w; await settle();
          if ((w = await is("ack", "k", 1002, 3, "bad", true))) return w;
          if ((w = await is("ack", "k", 1001, 3, "dead_letter", true))) return w;
          if ((w = await is("ack", "k", 1002, 3, "dead_letter: message_id_reused,broker_sends_lost", true))) return w;
        } else {
          // (without ids: the next job of the key, whose Ack is its own, and not a send of the first one again)
          if ((w = await is("nack", "", 1001, undefined, "received"))) return w; await settle();
          if ((w = await is("ack", "", 1001, undefined, "received"))) return w;
          if ((w = await is("ack", "", 1005, undefined, "received"))) return w;
          const [second] = answers.slice(1);
          await second.done("taken");
          await wait(() => answers.length === 3);
          if (answers.at(-1)!.stale !== "false") return `${way}, ${name}: the answer to the second job is stale`;
          // (the first job came twice, and the second one is another: its answer is about its first delivery)
          const nth = answers.map((x) => x.nth).join();
          if (nth !== "1,2,1") return `${way}, ${name}: the answers are about the deliveries ${nth}, and not 1,2,1`;
        }
      } finally { await close(); }
    }
  }
  return null;
}
const made0 = { checks: 0 };

// ---- the mutations

const I = "runtime/index.ts" as Mutation["file"], BR = "runtime/broker.ts" as Mutation["file"], DU = "runtime/durable/index.ts";
/** `by`: the script, or the walk, that is there for this mutation, and fails with it */
const m = (name: string, from: string, to: string, file: string = I, by?: string, also?: Mutation["also"]): Mutation & { by?: string } => ({ name, file: file as Mutation["file"], from, to, ...(by ? { by } : {}), ...(also ? { also } : {}) });
const MUTATIONS: (Mutation & { by?: string })[] = [
  m("L1 sets nothing for a rejected message", "  private arrived(c: Conv, i: number, head: Msg, a: Arrival, L: Ledger, qk: string): void {\n", "  private arrived(c: Conv, i: number, head: Msg, a: Arrival, L: Ledger, qk: string): void {\n    if (a.is === \"new\" && c.o === 1) return;\n"),
  m("a hole is not counted: it spends no loss", "    this.spends(inst, fresh, i, this.keyIn(inst.state, i, qk) ?? undefined, name.id, a.holes);\n", ""),
  m("a hole is not told", "    if (missed) this.tell(inst, fresh, \"broker_sends_lost\"", "    if (missed < 0) this.tell(inst, fresh, \"broker_sends_lost\""),
  m("L2: a count that is not greater is a new send", "d !== undefined && kept?.d !== undefined && d <= kept.d) {", "d !== undefined && kept?.d !== undefined && d < kept.d) {"),
  m("L3 reads an unsettled Ack as taken after the last send", "      if (ack && N !== undefined && (Math.max(c.nk!, kept?.came ?? 0) >= N || this.hasFault(i, \"loss\") ||", "      if (ack && N !== undefined && (this.hasFault(i, \"loss\") ||"),
  m("L3 infers a dead letter with a send left", "      else if (N !== undefined && !this.holes(inst, i, lost, false)) {", "      else if (N !== undefined) {"),
  m("L3 infers no dead letter", "      else if (N !== undefined && !this.holes(inst, i, lost, false)) {", "      else if (N !== undefined && c.nk! > N + 1) {"),
  m("L3: the sends that were lost before a dead letter spend no loss", "        if (!passes) this.losesSends(inst, fresh, i, key, { id: kept?.id }, lost);\n        this.tellLate", "        this.tellLate"),
  m("L3: the next message waits only where all the sends came", "kept?.came ?? 0) >= N || this.hasFault(i, \"loss\") ||", "kept?.came ?? 0) >= N ||"),
  m("L3: an Ack that is off its queue is forgotten", " || this.ackOff(inst, qk, kept), old", ", old"),
  m("L3: the next message shows a receipt on any port", "held?.id !== undefined && !held.late && this.exact(i)", "held?.id !== undefined && !held.late"),
  m("9.6: an instant is no part of what a message is", "map((_f, k) => (vals[k] === 0 ? 0 : vals[k])));", "map((f, k) => (f.type.k === \"time\" ? null : vals[k] === 0 ? 0 : vals[k])));"),
  m("9.6: a log runs a job again that another one replaced", "dead?.how === \"replaced\" && this.answered(", "dead?.how === \"replaced\" && !this && this.answered(", undefined, "9.6: a log reads its batch"),
  m("a job goes on with the count of the one before it", "d: d ?? (same ? (kept?.d ?? 0) + 1 : 1)", "d: d !== undefined ? d + (same ? 0 : kept?.d ?? 0) : 1", undefined, "each message has its own count"),
  m("rule 12: the Ack of a later step is in no record", "late && !c.gu && pj.dedup ? withAck(", "late && !c.gu && pj.dedup && !this ? withAck(", "run/step.ts", "rule 12: the Ack of a later step that"),
  m("rule 12: a second Ack goes into the record too", " && !r.r.some((m) => m.m === \"Ack\"));", ");", "run/step.ts", "rule 12: the step that took the message sent an Ack"),
  m("rule 12: its id does not go beside those of the record", "if (om.m === \"Ack\" && !om.d && this.redelivers(j) && this.sem.ports[j].dedup) this.keepsAck(", "if (false) this.keepsAck(", undefined, "rule 12: the Ack of a later step that"),
  m("rule 12: the Ack of a job that another one replaced is in no record", "      s.dd = withAck(s.dd!, j, c.k, n, om.a);\n", "", undefined, "rule 12: a job that another one replaced"),
  m("rule 12: a stale Ack goes into the record of any message", "if (x?.how !== \"replaced\" || !this.answered(inst, j, key, about, x)) return;", "if (!x || !this.answered(inst, j, key, about, x)) return;", undefined, "rule 12:"),
  m("rule 12: the record keeps the ids of the first step alone", "inst.replies.set(at!, [...ids, id]);", "inst.replies.set(at!, [...ids]);", undefined, "rule 12: the Ack of a later step that"),
  m("9.6: the Ack of a job that came again, and is not done, is stale", "    if (a.same === 2) delete c.gu;\n", "", undefined, "9.6: a log reads its batch"),
  m("9.6: after an answer from the record the component's next answer is about that message", "if (work && work.id !== att!.arrival!.name.id)", "if (work && !this.sem)", undefined, "9.6: a job that another one replaced comes again, on a port with dedup, no name and then no name"),
  m("after a late copy that its record answers, the component's next answer is about that message", "if (work && work.id !== att!.arrival!.name.id)", "if (work && att!.arrival!.is !== \"stale\" && work.id !== att!.arrival!.name.id)", undefined, "a late copy of a job that is done"),
  m("9.6: the record of an enqueue answers the one before it", "lastOf(inst.broker!, i, id) <= (x.e ?? 0) && ", "", undefined, "9.6: a job that another one replaced comes again, on a port with dedup, e1 and then e2"),
  m("9.6: a job that another one replaced is answered from the record that it does not have", " && inst.state.dd!.some((r) => r.p === i && strictSame(r.k, k) && r.id === n);", " && (k, true);", undefined, "9.6: a job that another one replaced comes again, in an instance that was stored before: the record left"),
  m("9.6: a message sent again after its end keeps its number, and the record under it", "if (arrival?.is === \"new\" && !arrival.same && opts.id !== undefined && inst.seen[i].has(opts.id)) had =", "if (false) had =", undefined, "9.6: on a port with dedup a dead"),
  m("9.6: the number of an id is the count of the ids", "const n = highestOf(seen) + 1;\n  seen.delete(id);", "seen.delete(id);\n  const n = seen.size + 1;", undefined, "9.6: on a port with dedup a dead"),
  m("9.6: the record of a message that is sent again after its end stays, under a number that no id has", "    if (had && s.dd) {", "    if (false) {", undefined, "9.6: on a port with dedup a dead"),
  m("9.6: a step that is refused leaves a message sent again under its new number", "      if (had) inst.seen[i] = had.ids;\n      else if", "      if", undefined, "9.6: on a port with dedup a dead"),
  m("a step that is refused leaves its number used", "tops.set(inst.seen[i], topWas); }", "}", undefined, "9.6: a message has a number of its own"),
  m("9.6: a value of a timeline is no part of what a message is", "map((_f, k) => (vals[k] === 0 ? 0 : vals[k])));", "map((f, k) => (f.type.k === \"timeline\" ? null : vals[k] === 0 ? 0 : vals[k])));"),
  m("9.6: a message without an id that has another instant is the one that is held", "JSON.stringify(rd.a) === JSON.stringify(m.a) && (kept?.c === undefined || kept.c === what);", "JSON.stringify(rd.a) === JSON.stringify(m.a);"),
  m("9.6: a report with another instant is one of the message that is held", "JSON.stringify(rd.a) === JSON.stringify(a) && (kept?.c === undefined || kept.c === what);", "JSON.stringify(rd.a) === JSON.stringify(a);"),
  m("L4 runs the job again without dup", "      if (done && !runs) return ignored();\n", ""),
  m("L4 tells a breach of a send that crossed the Ack", "this.holes(inst, i, d - done.d - 1, false))", "this.holes(inst, i, d - done.d, false))"),
  m("L4 tells no false count", "this.holes(inst, i, d - done.d - 1, false))", "this.holes(inst, i, 0, false))"),
  m("L4 lets two sends cross", "this.holes(inst, i, d - done.d - 1, false))", "this.holes(inst, i, d - done.d - 2, false))"),
  m("the state keeps what a contract timeout took off", "      if (this.redelivers(i)) this.outQueue(r.state, i, key).splice(0, gone.length);\n", ""),
  m("L3: the Ack of a message that is over stays on its way", "    if (over !== undefined) after.splice(", "    if (over === null) after.splice("),
  m("L5: a Nack of an earlier delivery is the last", "x.ack || (N !== undefined && x.d >= N)", "x.ack || N !== undefined"),
  m("L5: a lost Ack ends the message", "if (how === \"taken\") return a.ack ? \"ack\"", "if (how === \"taken\" || (how === \"lost\" && a.ack)) return a.ack ? \"ack\""),
  m("L5: a stale Ack ends the message", "    if (!a || m.g) return false;", "    if (!a) return false;", I, "L5: an Ack that is stale ends nothing"),
  m("L5: a later answer that settled says that an earlier Ack was taken", "this.answerSettles(entity, inst, s, j, qk, conv, ids, k, how, fresh);", "[...earlier.filter((x) => q[x].m === \"Ack\"), k].map((x) => this.answerSettles(entity, inst, s, j, qk, conv, ids, x, how, fresh)).some(Boolean);"),
  m("L5: a last Nack that is not known does not wait for an Ack on its way", "if (how === \"unknown\") { saved(a).h = 1;", "if (how === \"unknown\" && !a.ack && ends(a)) return \"dead\";\n    if (how === \"unknown\") { saved(a).h = 1;", I, "L5: a last Nack that the broker does not know says nothing"),
  m("L5: a last Nack that is not known waits for an Ack that was sent after it", "this.inOrder(i) ? !all[0].h : all.some((x) => !x.h)", "all.some((x) => !x.h)", I, "L5: in order, a Nack that is not known decides"),
  m("L5: out of order a last Nack that is not known waits for no Ack sent after it", "this.inOrder(i) ? !all[0].h : all.some((x) => !x.h)", "!all[0].h", I, "L5: out of order, a Nack that is not known, and the Ack was refused"),
  m("L5: an Ack that settled speaks for the Nack before it", "this.answerSettles(entity, inst, s, j, qk, conv, ids, k, how, fresh);", "[...earlier.filter((x) => q[x].m === \"Nack\"), k].map((x) => this.answerSettles(entity, inst, s, j, qk, conv, ids, x, how, fresh)).some(Boolean);", I, "L5: an Ack that settles as taken does not speak"),
  m("L5, clause 1: an Ack that was taken waits for the Nack before it", "if (how === \"taken\") return a.ack ? \"ack\" : ends(a) ? \"dead\" : null;", "if (how === \"taken\" && a.ack && [...L.ans].some(([x, y]) => x !== id && !y.ack && this.isHeld(kept, y))) return null;\n    if (how === \"taken\") return a.ack ? \"ack\" : ends(a) ? \"dead\" : null;", I, "L5: an Ack that settles as taken does not speak"),
  m("L5, clause 2: an Ack that is not known does not wait for the Nack before it", "if (how === \"unknown\") { saved(a).h = 1;", "if (how === \"unknown\" && a.ack) return \"presumed\";\n    if (how === \"unknown\") { saved(a).h = 1;", I, "L5: an Ack that is not known waits for the Nack before it"),
  m("L5, clause 2: the word of an Ack that was not known is not kept", "    if (!a.h || got) L.ans.delete(id);\n", "    L.ans.delete(id);\n", I, "L5: a Nack and an Ack that left their queue"),
  m("L5, clause 2: that of one that settled on its queue is not kept", "if (a && (x !== id || a.h)) saved(a).off = qk;", "if (a && x !== id) saved(a).off = qk;", I, "L5: an Ack that is not known counts once"),
  m("L5, clause 2: in order, an Ack that is not known counts, whatever came first", "(this.inOrder(i) ? all[0].ack : all.some((x) => x.ack))", "all.some((x) => x.ack)", I, "L5: the same, and the Nack is not known either"),
  m("L5, clause 2: an Ack that is not known waits for the Acks before it", "    if (all.some((x, n) => x.ack && x.h && !(this.inOrder(i) ? all.slice(0, n) : all).some((y) => !y.ack))) return \"presumed\";\n", "", I, "L5: an Ack that is not known ends the message"),
  m("L5, clause 3: an Ack that is not known does not wait for a Nack sent after it", "(this.inOrder(i) ? all.slice(0, n) : all).some((y) => !y.ack)", "(i >= 0 ? all.slice(0, n) : all).some((y) => !y.ack)", I, "L5: out of order, an Ack that is not known waits for a Nack that was sent after it"),
  m("L5, clause 3: out of order the first one sent decides", "(this.inOrder(i) ? all[0].ack : all.some((x) => x.ack))", "all[0].ack", I, "L5: out of order, neither is known"),
  m("L5, clause 4: a message that settled speaks for the Nack before it", "this.answerSettles(entity, inst, s, j, qk, conv, ids, k, how, fresh);", "[...earlier.filter((x) => q[x].m === \"Nack\"), k].map((x) => this.answerSettles(entity, inst, s, j, qk, conv, ids, x, how, fresh)).some(Boolean);", I, "L5: a message between them"),
  m("L5: a copy that runs once the broker took the last Nack is an answer to it", "(a.is === \"copy\" && this.gaveUp(i, c))", "(a.is === \"copy\" && N === -1)", I, "L5: a copy that runs once the broker took the last Nack"),
  m("L5: a settlement that comes once more counts", "    if (off?.h) return;\n", "", I, "L5: a settlement that comes once more"),
  m("L5: a Nack that was refused before the Ack was taken is not told", "if (kept.no === a.d) {", "if (kept.no === -1) {", I, "L5: the Nack of a delivery is refused and its Ack is taken: the refusal"),
  m("L5: a Nack that was refused after the Ack was taken is not told", "return ids.length ? {", "return ids.length > 99 ? {", I, "L5: the Nack of a delivery is refused and its Ack is taken: the Ack settles first"),
  m("L5: a refused Nack is told with `dup`, the Ack first", "fresh: string[]): Pick<Over, \"w\"> {\n    if (this.hasFault(i, \"dup\")) return {};", "fresh: string[]): Pick<Over, \"w\"> {", I, "L5: the Nack of a delivery is refused and its Ack is taken: the port"),
  m("L5: a refused answer is told with `dup`", "if (this.unconfirmed.has(fresh) || this.hasFault(i, \"dup\")) return;", "if (this.unconfirmed.has(fresh)) return;", I, "ack_refused: not on a port with `dup`"),
  ...([["it is counted nowhere", "(!this.redelivers(j) || (q[k].m !== \"Ack\"", "(!this.redelivers(j) || (q[k].m === \"?\"", "the port has no"], ["it counts also where the broker took the last Nack before it", " && !q[k].g && !this.doneBefore(", " && !this.doneBefore(", "the same, and the broker took that Nack"],
    ["it counts also where the broker refused that Nack", "if (x.no !== undefined || (last(", "if ((last(", "the same, and the broker refused it"], ["it counts also on a port with `dup`", "if (x.no !== undefined || (last(x.d ?? Infinity) && this.hasFault(i, \"dup\"))) return true;", "if (x.no !== undefined) return true;", "the port has a"],
    ["with `dup` it counts nowhere", "(last(x.d ?? Infinity) && this.hasFault(i, \"dup\"))", "this.hasFault(i, \"dup\")", "the same before the last one"], ["any answer before it counts as an end", "(a.ack || last(a.d)) && !a.had && a.sp === undefined", "!a.had && a.sp === undefined", "the Nack before it is not"],
    ["an Ack counts as an end, though the broker had the job after it", "&& !a.had && a.sp === undefined && this.isHeld(x, a)", "&& a.sp === undefined && this.isHeld(x, a)", "the same, and the broker still"], ["so does one that was counted as lost", "&& !a.had && a.sp === undefined && this.isHeld(x, a)", "&& !a.had && this.isHeld(x, a)", "an Ack that was counted"],
    ["so does one of another job", "a.sp === undefined && this.isHeld(x, a) &&", "a.sp === undefined &&", "the Ack before it is"], ["one that left its queue does not", "&& (a.off === qk || (this.handed(entity, y) && ids", "&& ((this.handed(entity, y) && ids", "the same, and a timeout"],
    ["one that was not handed over does", "(a.off === qk || (this.handed(entity, y) && ids.slice(", "(a.off === qk || (ids.slice(", "the queues keep no order"], ["one that comes after it does, in order", "ids.slice(0, this.inOrder(i) ? at : undefined)", "ids.slice(0)", "the port has no"],
    ["one that comes after it does not, with no order", "ids.slice(0, this.inOrder(i) ? at : undefined)", "ids.slice(0, at)", "the queues keep no order"]] as const).map(([what, from, to, by]) => m(`L5, a message beside the Ack: ${what}`, from, to, I, `L5: a message beside the Ack is refused: ${by}`)),
  m("L5: a refused Nack that settles first is in the trace by the name of its job", "a.id, a.d, kept.nack!, fresh)", "a.id, a.d, a.id ?? \"\", fresh)", I, "L5: the Nack of a delivery is refused and its Ack is taken: the refusal"),
  m("L5: so is one that settles after the Ack", "[0], d, id, fresh);", "[0], d, String(d), fresh);", I, "L5: the Nack of a delivery is refused and its Ack is taken: the Ack settles first"),
  m("L5: a refused Nack of another delivery is told", "if (kept.no === a.d) {", "if (kept.no !== undefined) {", I, "L5: the Nack of a delivery is refused, since"),
  m("L5: a refused Nack of another delivery is told, the Ack first", "!y.h && y.d === a.d && this.isHeld", "!y.h && this.isHeld", I, "L5: the Nack of a delivery is refused, since"),
  m("9.4: answer_in_time is named of the last delivery alone", "    if (!kept || !this.isHeld(kept, a)) return;\n    const last", "    if (!kept || (N !== undefined && a.d < N) || !this.isHeld(kept, a)) return;\n    const last", I, "9.4: answer_in_time: the Ack of the step that took a delivery before"),
  m("9.4: answer_in_time is named where, with no order, a Nack followed the Ack", "if (!this.inOrder(j) && last && kept.on === a.d) { saved(kept); delete kept.own; delete kept.on; } return;", "return;", I, "9.4: answer_in_time is not named where the queue has no order"),
  m("9.4: answer_in_time is not named where, in order, a Nack followed the Ack", "if (!this.inOrder(j) && last", "if (last", I, "9.4: answer_in_time is named where the queue has an order"),
  m("L5: the word of a Nack that left its queue with a later message is not heard", "if (a && (x !== id || a.h)) saved(a).off = qk;", "if (a?.ack && x !== id) saved(a).off = qk;", I, "L5: a last Nack that left its queue"),
  m("9.5: a report that names no enqueue blames the broker", "if (sameEnqueue(L.done, i, id, enq, this.contentOf(", "if (id || sameEnqueue(L.done, i, id, enq, this.contentOf(", I, "9.5: a report of an enqueue that was given up"),
  m("9.5: a report that names the enqueue which had its Ack is a notice", "if (sameEnqueue(L.done, i, id, enq, this.contentOf(", "if (!id && sameEnqueue(L.done, i, id, enq, this.contentOf(", I, "9.5: a report of a message whose Ack was taken is a breach"),
  m("9.7: any receipt is taken", "!CARRIED.test(o.receipt)", "o.receipt === null", I, "9.7: a receipt that a header does not carry"),
  m("9.7: a receipt of any length is taken", "o.receipt.length > RECEIPT", "o.receipt.length > 1e9", I, "9.7: a receipt that a header does not carry"),
  m("L5: which answer was sent first is not known of one off its queue", "    const got = c && this.settles(entity, inst, i, qk, c, id, a, how, k as Value | undefined, fresh);\n", "    L.ans.delete(id);\n    const got = c && this.settles(entity, inst, i, qk, c, id, a, how, k as Value | undefined, fresh);\n", I, "L5: a Nack and an Ack that left their queue"),
  m("an answer is about whatever message has its names", "    if (kept?.e !== undefined && a.e !== undefined) return kept.e === a.e;\n", ""),
  m("the answer names the message, and not the delivery", "        const a = inst.broker!.work.get(qk) ?? { d: 1 };", "        const a = { ...(inst.broker!.work.get(qk) ?? {}), d: 1 };"),
  m("L6 makes the event twice", "    if (was && (was.how === \"dead\" ||", "    if (was && (was.how === \"dropped\" ||"),
  m("a false report is believed", "enq, what) && overOf(L.done, i, id, enq, what)) {", "enq, what) && overOf(L.done, i, id, enq, what) && reason !== \"limit\") {"),
  m("a report that comes after the next message makes its event", "    if (was?.how === \"presumed\" && was.q === undefined) {", "    if (was?.how === \"ack\" && was.q === undefined) {"),
  m("a report that comes after the next message is not told", "enq !== undefined, true)) this.note(fresh, \"dead_letter_after_ack\"", "enq !== undefined) && fresh === null) this.note(fresh, \"dead_letter_after_ack\""),
  m("a report before all the sends leaves no hole", "      const n = kept?.d === undefined ? 0 : notCome(kept, N!);", "      const n = 0;"),
  m("the monitor of a violated property moves", "{ all.push(pr.name); s.mon[i] = mon; if (s.tc) s.tc[i] = tc!; }", "all.push(pr.name);", "run/step.ts"),
  m("the other monitors do not move", "all.push(pr.name); s.mon[i] = mon; if (s.tc) s.tc[i] = tc!; }", "all.push(pr.name); s.mon[i] = mon; if (s.tc) s.tc[i] = tc!; } else s.mon[i] = mon;", "run/step.ts"),
  m("those given up share the list of those acknowledged", "those = x.how === \"ack\" ? l.done : l.dead;", "those = x.how === \"ack\" ? l.done : l.dead;\n  if (l.done.size + l.dead.size > OVER_KEEP) for (const o of l.dead.keys()) { l.dead.delete(o); break; }", "runtime/broker.ts"),
  m("a dead message sent again is a late copy", "      arrival = done || copy ? {", "      if (dead) return first(dead.first);\n      arrival = done || copy ? {"),
  m("9.6: a smaller count without the identity is told to no one", "(d < kept.d! || this.gaveUp(i, c))", "this.gaveUp(i, c)", I, "9.6: a message that is held comes with a smaller count, and no identity"),
  m("9.6: a late request of a named enqueue is in doubt", "return (enq === undefined || kept.enq === undefined) && (d", "return (d", I, "9.6: a message that is held comes with a smaller count, and the identity"),
  m("9.6: an enqueue that ended comes back", "(dead.how === \"dead\" || dead.how === \"dropped\") && sameEnqueue", "dead.how === \"dropped\" && sameEnqueue", I, "9.6: a message that is held comes with a smaller count, and the identity"),
  m("9.7: an answer has no receipt", "...(a.rec !== undefined ? { receipt: a.rec } : {}), delivery", "delivery", I, "9.7: an answer gives back the receipt"),
  m("9.7: the receipt does not go over HTTP", "{ \"answers-receipt\": o.answers.receipt }", "{}", "runtime/broker.ts"),
  m("L5: a refused Nack of a delivery before the last is told", "else if (a.d >= (this.brokerOf(i)!.deadLetter ?? Infinity)) { const x = saved(inst", "else { const x = saved(inst", I, "L5: the Nack of a delivery before the last"),
  m("L5: a refused Nack of a delivery before the last is told, the Ack first", "    if (a.d < (this.brokerOf(i)!.deadLetter ?? Infinity)) return {};\n", "", I, "L5: the Nack of a delivery before the last"),
  m("9.4: answer_in_time: a Nack before the last excuses the Ack of its step", "(last && [...L.ans.values()]", "([...L.ans.values()]", I, "9.4: answer_in_time: the Ack followed a Nack"),
  m("9.5: a send that came and did not run counts as lost", "if (d !== undefined) this.cameToo(i, dead!, d);", "", I, "9.5: the sends that came after the end"),
  m("9.5: with `dup` a send that ran as a copy counts as lost", "if (x && toReport(x)) this.cameToo(i, x, name.d, a.gaps);", "void x;", I, "9.5: with `dup` a send that runs as a copy"),
  m("with `dup` and no order a send that has not come is a lost one at the next", "    if (this.sendsPass(i)) {\n", "    if (i < 0) {\n", I, "holes: `dup` and `reorder`: the third send comes before the second, of a message that is `presumed`"),
  m("with `dup` and no order the sends that never came are told to no one", "gaps: a.gaps.length ? a.gaps : undefined", "gaps: was!.gaps", I, "holes: `dup` and `reorder`: a send that never came is told at the report, of a message that is held"),
  m("with `dup` and no order the sends before the first that came are told to no one", "...(a.gaps?.length ? { gaps: a.gaps } : {})", "", I, "holes: `dup` and `reorder`: the send before the first that came is told at the report"),
  m("with `dup` and no order one more send than the `dup` explains tells nothing", "const from = last - dup;", "const from = last - dup - 1;", BR, "holes: `dup` and `reorder`: one send more was made"),
  m("with `dup` and no order the last send that the `dup` explains tells a lost one", "const from = last - dup;", "const from = last - dup + 1;", BR, "holes: `dup` and `reorder`: the third send comes before the second, of a message that is held"),
  m("with `dup` and no order a later send tells it, and the report again", "[Math.max(a, from), b]", "[a, b]", BR, "holes: `dup` and `reorder`: one send more was made"),
  m("with `dup` and no order a later send of a message that is `presumed` tells it, and the report again", "x.gaps = gaps ?? gapsPast(x.gaps, last, d);", "x.gaps = gapsPast(x.gaps, last, d);", I, "holes: `dup` and `reorder`: a later send tells it of a message that is `presumed` too"),
  m("with `dup` and no order, and no `dead_letter`, nothing is counted", "const x = d !== undefined && (arrival.is", "const x = d !== undefined && N !== undefined && (arrival.is", I, "holes: `dup` and `reorder`: with no `dead_letter` a later send tells what was lost"),
  m("with `dup` and no order the limit stands for the greatest count that came", "lostOf(gapsPast(x?.gaps, last, d), Math.max(last, d), this.dups(i))", "lostOf(gapsPast(x?.gaps, last, d), this.brokerOf(i)!.deadLetter ?? Math.max(last, d), this.dups(i))", I, "holes: `dup` and `reorder`: the `Ack` has no word"),
  m("the counts that are missing stay with a message whose `Ack` was taken", "k.gaps && (how === \"presumed\" || how === \"dead\")", "k.gaps", BR, "holes: `dup` and `reorder`: with no `dead_letter` the ledger keeps the last counts alone"),
  m("with `dup` and no order a send that comes late is lost all the same", "    } else if (a.is === \"copy\") this.cameToo(i, was!, name.d, a.gaps);\n", "    } else if (a.is === \"copy\") void was;\n", I, "holes: `dup` and `reorder`: the third send comes before the second, of a message that is held"),
  m("with `dup` and no order the record of a later send answers one that comes late", "!!kept.gaps?.some(([a, b]) => n >= a && n <= b) || ", "", I, "holes: `dup` and `reorder`: the third send comes before the second, of a message that is held"),
  m("L3: with `dup` and no order the sends that have not come are lost at the next message", "passes ? lostOf(gapsPast(", "i < 0 ? lostOf(gapsPast(", I, "holes: `dup` and `reorder`: a next message comes before the last send, which is not lost"),
  m("L3: with `dup` and no order any number of sends may still come at the next message", "N + 1), N, this.dups(i)).lost", "N + 1), N, N).lost", I, "holes: `dup` and `reorder`: more sends are missing at a next message"),
  m("L3: with `dup` and no order as many sends may be missing at the next message as the `dup` has, and no more", "lostOf(gapsPast(came.gaps, Math.max(came.d, came.came ?? 0), N + 1), N, this.dups(i)).lost", "Math.max(0, notCome(came, N) - this.dups(i))", I, "holes: `dup` and `reorder`: a next message comes before two sends"),
  m("L3: with `dup` and no order the last send that the `dup` explains is lost at the next message", "N + 1), N, this.dups(i)).lost", "N + 1), N, this.dups(i) - 1).lost", I, "holes: `dup` and `reorder`: a next message comes before two sends"),
  m("L3: with `dup` and no order one send more than the `dup` explains may be on its way at the next message", "N + 1), N, this.dups(i)).lost", "N + 1), N, this.dups(i) + 1).lost", I, "holes: `dup` and `reorder`: more sends are missing at a next message"),
  m("L3: with `dup` and no order a lost send is taken off twice", "        if (!passes) this.losesSends(inst, fresh, i, key, { id: kept?.id }, lost);", "        this.losesSends(inst, fresh, i, key, { id: kept?.id }, lost);", I, "holes: `dup` and `reorder`: the `loss` is spent at the report, and not at the next message too"),
  // (and by the walks alone, whose account is made with no look at the ledger)
  m("by a walk: one more send than the `dup` explains tells nothing", "const from = last - dup;", "const from = last - dup - 1;", BR, "walk: sends that pass each other"),
  m("by a walk: the last send that the `dup` explains tells a lost one", "const from = last - dup;", "const from = last - dup + 1;", BR, "walk: sends that pass each other"),
  m("by a walk: a later send tells it, and the report again", "[Math.max(a, from), b]", "[a, b]", BR, "walk: sends that pass each other"),
  m("by a walk: as many sends may be missing at the next message as the `dup` has", "lostOf(gapsPast(came.gaps, Math.max(came.d, came.came ?? 0), N + 1), N, this.dups(i)).lost", "Math.max(0, notCome(came, N) - this.dups(i))", I, "walk: sends that pass each other"),
  m("L3: with `dup` and no order the next message does not wait for an `Ack`", " || this.sendsPass(i))) return", ")) return", I, "holes: `dup` and `reorder`: the next message waits for the `Ack`"),
  m("9.5: with `dup` and no order the report says nothing of the sends that never came, once the next message told the dead letter", "const n = was.inferred === 2 && reason === \"limit\" ? notCome(was, N!) : 0;", "const n = 0;", I, "holes: `dup` and `reorder`: a next message comes, and the last send never does"),
  m("9.5: with `dup` and no order a send that comes after the next message is lost all the same", " || x.inferred === 2", "", BR, "holes: `dup` and `reorder`: a next message comes before the last send, which is not lost"),
  m("the sends in the gaps are summed with a rounding near 2^53", "n + (b - a + 1)", "n + b - a + 1", BR, "holes: `dup` and `reorder`: the greatest limit there is, and two gaps"),
  m("9.5: with `dup` and no order a send that finds no place is lost, once the next message told the dead letter", ": over && toReport(over) ? over : undefined;", ": over?.how === \"presumed\" ? over : undefined;", I, "holes: `dup` and `reorder`: a send that comes late finds no place, after the next message"),
  m("9.5: a send that comes late, of the message that is held, is lost, where the next version of the program has no `dup`", "if (!dup) { this.cameToo(i, kept, d); return first(kept.first); }", "if (!dup) return first(kept.first);", I, "holes: `dup` and `reorder`, and no `dup` from the next version on: a send that comes late, of a message held"),
  m("9.5: a send that comes late, after the next message told the dead letter, is lost, where the next version of the program has no `dup`", "if (d !== undefined && toReport(dead)) this.cameToo(i, dead, d); ", "", I, "holes: `dup` and `reorder`, and no `dup` from the next version on: a send that comes late, of a message whose"),
  m("9.5: a send that comes late, of a message that is `presumed`, is lost, where the next version of the program has no `dup`", "if (d !== undefined) this.cameToo(i, dead!, d);", "if (d !== undefined && d > dead!.d) this.cameToo(i, dead!, d);", I, "holes: `dup` and `reorder`, and no `dup` from the next version on: a send that comes late, of a message that is"),
  m("9.5: with `dup` the record answers a later send of a message that is `presumed`, and the send is lost", "n > (this.hasFault(i, \"dup\") ? Math.max(dead.d, dead.came ?? 0) : dead.d)", "(n > dead.d && !this.hasFault(i, \"dup\"))", I, "9.5: with `dup` a later send of a message that is `presumed`, each enqueue named"),
  m("9.5: with `dup` a request that is handed over again runs as one more copy, of a message that is `presumed`", "this.hasFault(i, \"dup\") ? Math.max(dead.d, dead.came ?? 0) : dead.d", "dead.d", I, "9.5: with `dup` a later send of a message that is `presumed`, each enqueue named"),
  m("9.5: with `dup` and no order the record answers a send that comes late, of a message that is `presumed`, and the send is lost", " || !!dead.gaps?.some(([a, b]) => n >= a && n <= b)", "", I, "holes: `dup` and `reorder`: the third send comes before the second, of a message that is `presumed`, each enqueue named"),
  m("9.5: with `dup` and no order the sends of a message that the broker ended for another reason are lost", "was.inferred === 2 && reason === \"limit\" ?", "was.inferred === 2 ?", I, "holes: `dup` and `reorder`: a next message shows the dead letter, and the report says"),
  m("9.5: the sends that the next message counted are counted again at the report, where the next version of the program has a `dup` and no order", "was.inferred === 2 && reason === \"limit\" ?", "was.inferred && this.sendsPass(i) && reason === \"limit\" ?", I, "holes: `dup`, and `reorder` from the next version on"),
  m("9.5: the sends that are left to the report are told to no one, where the next version of the program keeps the order", "was.inferred === 2 && reason === \"limit\" ?", "was.inferred === 2 && this.sendsPass(i) && reason === \"limit\" ?", I, "holes: `dup` and `reorder`, and in order from the next version on: a send that never came"),
  m("9.5: a send that comes late is lost all the same, where the next version of the program keeps the order", "if (!passes && d <= last && !x.gaps) return;", "if (!passes && d <= last) return;", I, "holes: `dup` and `reorder`, and in order from the next version on: a send that comes late"),
  m("the sends that the next message left to the report are told to no one, where the next version of the program has no `dup`", " || (x as Over).inferred === 2) { x.gaps", ") { x.gaps", I, "holes: `dup` and `reorder`, and in order, with no `dup`, from the next version on: the last send"),
  m("with `dup` and no order the sends that have not come are forgotten at the end of the message", ", ...(k.gaps && (how === \"presumed\" || how === \"dead\") ? { gaps: k.gaps } : {})", "", "runtime/broker.ts", "holes: `dup` and `reorder`: a send that never came is told at the report, past a next message"),
  m("9.5: with `dup` a copy that finds no place counts as lost", "this.losesSends(inst, fresh, i, key, of, arrival.holes); this.cameToo(i, record, d, arrival.gaps); }", "this.losesSends(inst, fresh, i, key, of, arrival.holes); }", I, "9.5: with `dup` a copy of a message that is `presumed` finds no place"),
  m("9.5: with `dup` the sends before a copy that finds no place are lost with no word", "{ this.losesSends(inst, fresh, i, key, of, arrival.holes); this.cameToo(i, record, d, arrival.gaps); }", "this.cameToo(i, record, d, arrival.gaps);", I, "9.5: with `dup` a send that is missing before a copy that finds no place"),
  m("with `dup` and no order a late send of a message that is held, and that finds no place, counts as lost", "if (arrival.is !== \"again\" && record && d", "if (arrival.is === \"stale\" && record && d", I, "holes: `dup` and `reorder`: a send that comes late finds no place"),
  m("L5: a copy that runs once the last Nack was not known is an answer to it", " || (a.is === \"copy\" && over)", "", I, "L5: a copy that runs once the last Nack was not known is stale"),
  m("9.5: with `dup` the sends before a copy are lost with no word", "copy && dead!.how === \"presumed\" && d !== undefined ? Math.max(0, d - Math.max(dead!.d, dead!.came ?? 0) - 1) : 0", "0", I, "9.5: with `dup` a send between two that ran"),
  m("L5: a send that did not run is not counted for the wait of the next message", "Math.max(c.nk!, kept?.came ?? 0) >= N ||", "c.nk! >= N ||", I, "L5: a Nack before the last is not known to the broker"),
  m("L5: a send that did not run is lost at the next message", ": notCome(came, N);", ": notCome({ d: came.d }, N);", I, "L5: the same, and the Ack was refused before"),
  m("L5: a send that did not run is lost at the report", "kept?.d === undefined ? 0 : notCome(kept, N!)", "kept?.d === undefined ? 0 : notCome({ d: kept.d }, N!)", I, "L5: the same, and the report comes before the Ack settles"),
  m("L5: a send that did not run is forgotten at the end of the message", ", ...(k.came !== undefined ? { came: k.came } : {})", "", "runtime/broker.ts", "L5: a Nack before the last is not known to the broker"),
  m("L5: it is not said that a message may be a new enqueue where a Nack before the last was not known", "(enq === undefined || kept!.enq === undefined)) this.note", "enq === null) this.note", I, "L5: the same, on a port with loss"),
  m("9.4, L3: another message that the broker can send after the Ack is not looked at", "some((dm) => dm[0] === S)) || ", "some((dm) => dm === S + m)) || ", I, "9.4, L3: the broker took the Ack, and gave up"),
  m("9.5: a dead letter that a refused step showed has no notice", 'if (!att.committed) alone("refused, so a retry of it has an answer without this event");', "if (!att.committed) { /* no word */ }", I, "9.5: a dead letter that a delivery showed, whose own step breaks"),
  m("9.4, L3: the next message shows no end of the one before it", "!arrival.late) ended = this.shown(", "!arrival.late && !key) ended = this.shown(", I, "9.4, L3: a next message that only"),
  m("9.4, L3: it shows one where a send did not come", "if (this.holes(inst, i, Math.max(0, N - Math.max(x.d, x.came ?? 0)), false)) return undefined;\n    ", "", I, "9.4, L3: the next message shows nothing of the one before it where a send of the message"),
  m("9.4, L3: it shows one by a send that is not the first", "!arrival.was && !arrival.late) ended", "!arrival.was) ended", I, "9.4, L3: the next message shows nothing of the one before it where the next message comes with"),
  m("9.4, L3: it shows one on a queue that the runtime does not see whole", "if (!this.exact(i) || (inst.inflight", "if ((inst.inflight", I, "9.4, L3: the next message shows nothing of the one before it where the port has `loss`"),
  m("9.4, L3: its report makes the event again", "{ ...x, how: \"dead\", d: Math.max(x.d, N), inferred: 1 }", "{ ...x, how: \"presumed\", d: Math.max(x.d, N) }", I, "9.4, L3: a next message that only"),
  m("9.4, L3: the next message shows a dead letter of one whose Ack was sent in the step that took it", "if (!it || it[1].own || N === undefined)", "if (!it || N === undefined)", I, "9.4, L3: the next message shows nothing of one whose Ack"),
  m("9.5: a report out of order is told of no one", "if (!was && rd) this.note(", "if (!was && rd === null) this.note(", I, "9.5: the report of a message that never came, while"),
  m("9.5: each report of a message that never came is out of order", "if (!was && rd) this.note(", "if (!was) this.note(", I, "9.5: the report of a message that never came, while"),
  m("9.5: what a dead letter broke is not told where the host has no onViolation", "    sayNotice(this.opts, brokenBy(entity, v));\n", "", I, "9.5: a dead letter that a delivery showed, whose own step throws"),
  m("9.5: a dead letter that a delivery showed is lost with its step", "        hold.alone?.();\n", "", I, "9.5: a dead letter that a delivery showed, whose own step throws"),
  m("9.4: answer_in_time is named for an Ack of a later step", "if (!now || this.hasFault(j, \"dup\")", "if (this.hasFault(j, \"dup\")", I, "9.4: answer_in_time is not named"),
  m("4.8: the sends before a delivery are counted after the Ack that it shows to be lost, and one past the `loss` is told to nobody", "    this.spends(inst, fresh, i, this.keyIn(inst.state, i, qk) ?? undefined, name.id, a.holes);\n    // (L3: it took", "    // (L3: it took", I, "L5: the losses that come to light together", [["    if (a.past) this.nowPast(L, qk, a.past);\n", "    if (a.past) this.nowPast(L, qk, a.past);\n    this.spends(inst, fresh, i, this.keyIn(inst.state, i, qk) ?? undefined, name.id, a.holes);\n", I as Mutation["file"]]]),
  m("9.4: answer_in_time is named with a `loss` that is left", "if (!this.spends(inst, fresh, i, key, acks[0]?.[0] ?? id, 1)) return false;", "this.spends(inst, fresh, i, key, acks[0]?.[0] ?? id, 1);", I, "9.4: answer_in_time is not named"),
  m("9.4: answer_in_time is named with `dup`", " || this.hasFault(j, \"dup\") || (kept.was", " || (kept.was", I, "9.4: answer_in_time is not named"),
  m("9.4: answer_in_time is named after a Nack of the delivery", "if ((kept.own && !this.hasFault(j, \"loss\")) || (last && [...L.ans.values()].some((x) => !x.ack && x.d === a.d && this.isHeld(kept, x)))) return;", "if (kept.own) return;", I, "9.4: answer_in_time is not named of an Ack that follows a Nack"),
  m("9.4: answer_in_time is named for a message that was over once", " || (kept.was && kept.enq === undefined)) return;", ") return;\n    if (kept.was && kept.enq === undefined) { kept.own = 1; return; }", I, "9.4: answer_in_time of a message that had been given up once: only"),
  m("9.4: answer_in_time is not told of a message that is held", "      this.tellLate(entity, inst, fresh, i, key, id, kept, enq !== undefined);\n", "", I, "9.4: answer_in_time: the message"),
  m("9.4: answer_in_time is told of a port with `dead_letter` alone", "    if (!kept || !this.isHeld(kept, a)) return;\n    const last", "    if (!kept || N === undefined || !this.isHeld(kept, a)) return;\n    const last", I, "9.4: answer_in_time at a delivery, without"),
  m("9.4: answer_in_time is told at each delivery", "d !== undefined && kept!.d === kept!.on) { if (", "d !== undefined) { if (", I, "9.4: answer_in_time at a delivery, without"),
  m("9.4: answer_in_time is told at a delivery without a count", "arrival.is === \"again\" && d !== undefined && kept!.d === kept!.on", "arrival.is === \"again\" && kept!.own !== undefined", I, "9.4: answer_in_time is not named at a delivery"),
  m("9.4: answer_in_time is not told after the Ack settled", "    this.tellLate(entity, inst, fresh, i, key, id, was, enq !== undefined);\n", "", I, "9.4: answer_in_time: the Ack settled"),
  m("9.4: answer_in_time is not told after the next message", "      if (!this.tellLate(entity, inst, fresh, i, key, id, was, enq !== undefined, true)) this", "      this", I, "9.4: answer_in_time: the Ack settled"),
  m("the last count again is another send of the message that is held", "kept?.d !== undefined && d <= kept.d) {", "kept?.d !== undefined && d < kept.d) {"),
  m("a second report of a dead message is not told", "      else if (!sameEnqueue(L.dead, i, id, enq, what)) this.note(", "      else if (enq === null) this.note("),
  m("a second report is not told where the sends of a new enqueue cannot have been lost, though their steps can have failed", "      else if (!sameEnqueue(L.dead, i, id, enq, what)) this.note(", "      else if (!sameEnqueue(L.dead, i, id, enq, what) && !this.holes(inst, i, N!, false)) this.note(", I, "9.6: a second report of a dead message is told where no send"),
  m("a report that names its enqueue is told", "      else if (!sameEnqueue(L.dead, i, id, enq, what)) this.note(", "      else this.note("),
  m("the first report after an inferred dead letter is told", " if (gone) gone.inferred = passes ? 2 : 1;", ""),
  m("no smaller count is new work after an Ack", "    if (d < x.d && !this.hasFault(i, \"dup\")) return \"new\";\n", "", I, "9.6: a smaller count than that of the last Ack"),
  m("what crossed the Ack is new work", "    if (d < x.d && !this.hasFault(i, \"dup\")) return", "    if (!this.hasFault(i, \"dup\")) return"),
  m("9.8: the answer that has a dead letter is not given again, once the Ack of its message settled as unknown", "n !== undefined && n === dead.d) return false;", "n !== undefined && n === dead.d && n < 0) return false;", I, "9.8: the answer that has the dead letter of the message before"),
  m("9.8: a retry of a message that is presumed is answered as a late send", "    if (dead?.how === \"presumed\" && n !== undefined && n === dead.d) return false;\n", "", I, "9.8: a send with the last count of a message that is presumed"),
  m("9.6: a notice is told once for its text", "    this.adds(fresh, this.textOf(kind, i, key, { id: of.id }, what));", "    const seen = ((this as unknown as { seen?: Set<string> }).seen ??= new Set()), t = `${i} ${kind} ${of.id}`;\n    if (seen.has(t)) return;\n    seen.add(t);\n    this.adds(fresh, this.textOf(kind, i, key, { id: of.id }, what));", I, "9.6: each notice is told: the report comes twice"),
  m("9.6: a second report of a message that ended in another way is not told", "      else if (!sameEnqueue(L.dead, i, id, enq, what)) this.note(", "      else if (!sameEnqueue(L.dead, i, id, enq, what) && was.how === \"dead\") this.note(", I, "9.6: each notice is told: one is given up after its Ack"),
  m("9.6: a removal that the broker reports of a message that is over is not told", "      else if (!sameEnqueue(L.dead, i, id, enq, what)) this.note(", "      else if (!sameEnqueue(L.dead, i, id, enq, what) && reason === \"limit\") this.note(", I, "9.6: each notice is told: a purge"),
  m("9.4: acknowledged_again is not told where the message may be a new enqueue", "        if (!dup && d !== undefined && this.holes(inst, i, d - dead!.d - 1, false))", "        if (is === \"over\" && d !== undefined && this.holes(inst, i, d - dead!.d - 1, false))", I, "9.4: a broker that goes on sending"),
  m("9.5: a breach that was told before is told by nothing", "    return this.tell(inst, fresh, \"answer_in_time\",", "    return !this.tell(inst, fresh, \"answer_in_time\",", I, "9.6: a breach that was told of an enqueue before"),
  m("9.6: a breach that was told before is told by no notice", "      if (!own) this.adds(", "      if (own) this.adds(", I, "9.6: a breach that was told of an enqueue before is told as a notice: a message is purged"),
  m("9.6: a report whose breach was told before is told twice", "      if (!own) this.adds(", "      this.adds(", I, "9.6: a breach that was told of an enqueue before leaves the notice"),
  m("9.4: acknowledged_again is not told of a held message that the broker does not have", "        if (d !== undefined && kept!.d !== undefined && this.holes(inst, i, d - kept!.d - 1, false))", "        if (d !== undefined && kept!.d === undefined && this.holes(inst, i, d - kept!.d - 1, false))", I, "L5: a held message that the broker"),
  m("9.4: acknowledged_again is told of a held message whatever the port's loss", "        if (d !== undefined && kept!.d !== undefined && this.holes(inst, i, d - kept!.d - 1, false))", "        if (d !== undefined && kept!.d !== undefined && d - kept!.d > 1)", I, "L5: the same, on a port with loss"),
  m("9.4: acknowledged_again is told of a held message at the send that crossed", "this.holes(inst, i, d - kept!.d - 1, false)) this.tell", "this.holes(inst, i, d - kept!.d, false)) this.tell", I, "L5: a held message that the broker"),
  m("9.5: over serveHttp an answer without the dead letter that it showed is not followed by a notice", "    get hidesInferred() { return front !== null; },\n    get onBroken", "    get onBroken", "runtime/http.ts", "9.8: the answer that has the dead letter of the message before"),
  m("9.5: over serveDurable an answer without the dead letter that it showed is not followed by a notice", "    onNotice: notice,\n    get hidesInferred() { return front !== null; },", "    onNotice: notice,", "runtime/http.ts", "9.8: the answer that has the dead letter of the message before"),
  m("9.5: the notice comes also where the answer has the dead letter", "    else if (this.opts.hidesInferred) alone(", "      else alone(", I, "9.8: the answer that has the dead letter of the message before"),
  m("9.8: the durable runtime tells no notice that changes nothing", " || (!whole && cap.told.length)) {", ") {", DU, "9.6: each notice is told: the report comes twice"),
  m("L5: it is told only where the sends that made no step fit the loss", "(enq === undefined || kept!.enq === undefined)) this.note", "(enq === undefined || kept!.enq === undefined) && !this.holes(inst, i, Math.max(0, N - kept!.d!) + d! - 2, false)) this.note", I, "9.6: a message that was given up after its step failed"),
  m("9.6: what may be a new enqueue is told only where the sends that made no step fit the loss", "N !== undefined ? \"maybe\"", "N !== undefined && !this.holes([...this.instances.values()].find((y) => y.broker === L)!, i, Math.max(0, N - x.d) + d - 1 - (x.d < d ? 1 : 0), false) ? \"maybe\"", I, "9.6: a message that was given up after its step failed"),
  m("9.5: a dead letter after the next message is not told where a send made no step", "      this.losesSends(inst, fresh, i, key, { id }, lost);\n      if (!this.tellLate", "      this.tellHoles(inst, fresh, i, key, { id }, lost);\n      if (!this.spends(inst, fresh, i, key, id, lost) && !this.tellLate", I, "9.4, L3: the next message shows nothing of the one before it where a send"),
  m("what may be a new enqueue is not told", "? \"maybe\" : \"over\";", "? \"over\" : \"over\";"),
  m("a copy of a dead message is new work", "      const copy = !!dead && dup && is !== \"new\";", "      const copy = false;"),
  m("a copy of a dead message is not told", "      if (copy && runs && is === undefined &&", "      if (copy && is === null &&"),
  m("one id for two messages is not seen", "    if (overOf(L.done, i, id, enq) ?? overOf(L.dead, i, id, enq)) return true;\n", ""),
  m("one id for two messages: each send of one is the breach once more", "    if (this.isThis(L.kept.get(qk), { id, enq, d: 0 }, c) || overOf(L.done, i, id, enq, c) || overOf(L.dead, i, id, enq, c)) return false;\n", "", I, "9.6: two messages with one id, of two keys"),
  m("one id for two messages: the one that is over is found by its id alone", "  those.set(overKey(i, id, enq, x.c), x);", "  those.set(overKey(i, id, enq), x);", "runtime/broker.ts", "9.6: two messages with one id, of two keys"),
  m("one id for two messages: a delivery is of the one that is held, whatever its fields", "const mine = !!rd && id !== undefined && kept?.id !== undefined && this.isThis(", "const mine = !!rd && id !== undefined && kept?.id !== undefined && this.isHeld(", I, "9.6: two messages with one id, of one key"),
  m("one id for two messages: a report is of the one that is held, whatever its fields", "(alike || !(overOf(L.done, i, id, enq, what) ?? overOf(L.dead, i, id, enq, what)))", "true", I, "9.6: two messages with one id, of one key"),
  m("9.6: one that the broker gave up comes again, and nobody is told", "(d < kept.d! || this.gaveUp(i, c))", "d < kept.d!", I, "9.6: a message that the broker gave up, and that comes again before its report"),
  m("9.6: the record answers one that is in doubt", "(!this.hasFault(i, \"dup\") && this.unsure(", "(kept === null && this.unsure(", I, "9.6: a message that the broker gave up, and that comes again before its report"),
  m("one id for two messages: the durable record refuses the one that the ledger knows", "if (!again && !itself) {", "if (!again) {", DU, "9.6: two messages with one id"),
  m("one id for two messages: serveHttp refuses the one that the ledger knows", " || (!!other && this.knows(d, port, o))", "", I, "9.6: two messages with one id, of one key"),
  m("one id for two messages: a record that does not say what a message was answers with that of the other", " || (!inp.content && this.inner.knows(P.inst, inp.port, sent(id, k), true))", "", DU, "9.6: two messages with one id, of one key"),
  m("one id for two messages: the durable record answers with that of the other", "(!itself || this.isOf(D, e, id, inp.content![k]))", "true", DU, "9.6: two messages with one id, of one key"),
  m("a notice that a stopped run did not tell is lost", "breaches: json(p.breaches), evicted", "breaches: json(p.breaches).filter((b) => b.notice === undefined), evicted", DU),
  m("a broken property that a stopped run did not tell is lost", "breaches: json(p.breaches), evicted", "breaches: json(p.breaches).filter((b) => b.violation === undefined), evicted", DU),
  m("a breach that a stopped run did not tell is lost", "breaches: json(p.breaches), evicted", "breaches: json(p.breaches).filter((b) => !b.breach.length), evicted", DU),
  m("one id for two messages is not seen while the first is held", "    for (const [k, x] of L.kept) if (x.c !== undefined && x.c !== c &&", "    for (const [k, x] of L.kept) if (x.c === null &&", I, "an id used for another message is a breach, and that message runs: the first one is held"),
  m("the enqueue is not read", "  return (enq === undefined ? all[0] : all.find(([, e]) => e === enq) ?? all.find(([, e]) => e === undefined))?.[2];", "  return all[0]?.[2];", "runtime/broker.ts"),
  m("the refusal past `max` is not told", "      this.tell(inst, fresh, \"broker_places\"", "      if (key === null) this.tell(inst, fresh, \"broker_places\""),
  m("no refusal past `max`", "&& this.placesOf(inst, i).places === 0) {", "&& this.placesOf(inst, i).places < 0) {"),
  m("a dead letter frees the place", "    return { places: Math.max(0, this.sem.max(i) - inst.state.cv![i].filter((c) => c.o === 1).length)", "    return { places: Math.max(0, this.sem.max(i) - inst.state.cv![i].filter((c) => c.o === 1 && !!c.rd).length)"),
  m("a conversation at rest is left out of its own key's step", "    const c = inst.broker!.rest.get(qk);\n    if (!c) return;", "    const c = inst.broker!.rest.get(qk);\n    if (c) return;"),
  m("a conversation is at rest where the component can open another of its key", " || [...p.contract.trans.get(p.contract.initial)!.keys()].some((x) => x.startsWith(Semantics.peerRecvDir(p)))", "", undefined, "9.3: the component opens a conversation on a key"),
  m("the conversations at rest stay in the state", "    this.toRest(inst);\n  }", "  }"),
  m("9.9: no mark of the time before", "    L.from = 0;\n", ""),
  m("9.9: a converted message has a hole", "        L.kept.set(qk, id !== undefined ? { id } : {});", "        L.kept.set(qk, { ...(id !== undefined ? { id } : {}), d: 0 });"),
  m("9.2: an Ack that settles as unknown was taken", ".some((y) => !y.ack))) return \"presumed\";", ".some((y) => !y.ack))) return \"ack\";", I, "9.2: an Ack that settles as unknown is not known to be taken"),
  m("L5: what settles off its queue does nothing", "    const got = c && this.settles(entity, inst, i, qk, c, id, a, how, k as Value | undefined, fresh);", "    const got = null as \"over\" | null;"),
  m("9.4: a message that expired leaves the broker where it was", "        this.atStart(inst, i, qk);\n        dropped();", "        dropped();"),
  m("9.9: the response index is not read", "      if (indexed) return", "      if (indexed && fresh === null) return"),
  m("9.9: the index is read for another conversation", " && canonical(e.conv) === canonical(this.convOf(port, o.key)))", ")", DU),
  m("what a dead letter broke is told once at most", "...brokenIn(c, o.broke ?? [])];", "];", DU),
  m("9.7: an answer that is sent again to a broker is counted as a copy", "again && !u.entries.every((e) => this.absorbed(e, u)) && (asked", "again && (asked", DU),
  m("9.8: one name for two jobs: the record of the first answers, over serveHttp", "if (was && !(broker && mid !== undefined &&", "if (was && !(broker && mid === \"\" &&", "runtime/http.ts"),
  m("9.8: one name for two jobs: the record of the first answers, with authenticate", "if (was && !(send && named !== undefined &&", "if (was && !(send && named === \"\" &&", "runtime/http-frontend.ts"),
  m("9.8: one name for two jobs: the response index refuses the second", "      if (!again && !itself) { if (inp?.content)", "      if (inp) { if (inp.content)", DU),
  m("9.8: a report is answered from the record of the delivery, over serveHttp", "by = report ? {} : durable ?", "by = durable ?", "runtime/http.ts"),
  m("9.8: a report is answered from the record of the delivery, with authenticate", "if (!ended) names =", "names =", "runtime/http-frontend.ts"),
  m("9.8: the answer of a unit whose message made no step is kept", "this.redelivers(inp) && ds.every(noStep), half", "this.redelivers(inp) && !unit && ds.every(noStep), half", DU, "9.8: a signed delivery"),
  m("9.8: a unit whose message made no step is answered as refused", 'answer = !unit ? last : still ? { outcome: "taken", deliveries: ds }', 'answer = !unit ? last : still && !inp ? { outcome: "taken", deliveries: ds }', DU, "9.8: a signed delivery"),
  m("9.8: the record of a unit answers for a message in it that made no step", " && !this.stood(D, e, inp));", ");", DU),
  m("9.8: the notice of a unit whose message made no step is not told", "broke: whole ? [] : brokenIn(c, cap.told) };", "broke: unit ? [] : brokenIn(c, cap.told) };", DU, "9.8: a signed delivery"),
  m("9.8: the notice of a unit whose message made no step is not stored", "...(whole ? {} : { broke: cap.told, losses: cap.losses }), ...(raises", "...(unit ? {} : { broke: cap.told, losses: cap.losses }), ...(raises", DU),
  m("9.8: a unit whose message made no step raises no fence", "...(raises ? { took: { store: inp!.from!, generation: inp!.generation! } } : {})", "...{}", DU),
  m("9.6: a report whose name is not on record says nothing", "else if (!sameEnqueue(L.dead, i, id, enq, what)) this.note(fresh, \"dead_letter_again\"", "else if (enq === undefined) this.note(fresh, \"dead_letter_again\"", I, "9.6: a report of the message, which had no name"),
  m("9.6: a named enqueue that was given up is taken for one with no name that had its Ack: its report", "if (!twice && !sameEnqueue(L.dead, i, id, enq, what) && overOf(", "if (!twice && overOf(", I, "9.6: a named enqueue that was given up"),
  m("ack_refused: also of the Ack of a later step", "      if (!a.in) return;\n", "", I, "ack_refused: the Ack of a later step"),
  m("ack_refused: never told", ", ...(inStep ? { in: 1 as const } : {})", "", I, "ack_refused: the Ack of a later step"),
  m("9.8: the answer of a delivery that made no step is kept, over serveHttp", "if (!(broker && noStep(d))) keep(", "keep(", "runtime/http.ts", "9.6: after an Ack that settled as unknown, a smaller count is new work"),
  m("9.8: the answer of a delivery that made no step is kept, with authenticate", "if (!(send && noStep(d))) keep(", "keep(", "runtime/http-frontend.ts", "9.6: after an Ack that settled as unknown, a smaller count is new work"),
  m("9.9: a unit is refused by the runtime", "      if (unit && runtime.inner.service.broker", "      if (!unit && runtime.inner.service.broker", "runtime/http.ts", "9.9: a unit on a port with dead_letter"),
];

/** One message of `passing`: its sends by count, `came` and `told` (those that the host was told of, or that the `loss` paid); what the broker did with it, and what the runtime has learned */
interface Passed { id: string; no: number; n: number; came: Set<number>; told: Set<number>; /** its last `Nack` was taken */ due?: true; over?: "acknowledged" | "given up"; seen?: true; /** its `Ack` settled: as taken, or as not known */ ack?: How; /** it was reported, or counted as replaced: nothing more is told of it */ closed?: true }
/**
 * What is wrong in one walk of a broker on a port with `dup` and no order, which makes a later send, and gives a message up, past what is on its way, each time for a `dup`; and its sends come in any order (9.4, "A hole"). `over`: how often it goes
 * past its budgets, which a sound broker does not. The walk keeps an account of its own, from the list of what this broker sent and by the rules of 9.4, and not from the ledger: at each move, how many sends the host has to be told of as lost,
 * how many of them past the `loss`, and when a message counts as replaced. A walk ends at a send of a message none of which came before the next one did: the runtime cannot tell which of the two is the older.
 */
async function passing(U: Under, seed: number, over: number, met: Set<string>): Promise<string | null> {
  let s = seed * 7919;
  const pick = (n: number) => Math.floor(((s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x80000000) * n), one = <T>(l: readonly T[]): T => l[pick(l.length)];
  const N = one([Infinity, 3, 3, 4]), D = one([1, 1, 2]), loss = one([0, 0, 1]), quick = pick(3) > 0 ? 3 : 1, loose = pick(2) === 0, named = pick(3) > 0, http = seed % 30 > 27, sound = over === 0;
  const p: Program = { faults: ["redeliver on jobs", N < Infinity && `dead_letter ${N} on jobs`, `dup ${D} on jobs`, loss && `loss ${loss} on jobs`, !loose && "reorder 9 on jobs"].filter(Boolean).join(", "), ...(loose ? { loose: true as const } : {}), max: 3 };
  const h = http ? await overHttp(U, p, "http") : await inProcess(U, p, seed % 10 > 7), log: string[] = [], all: Passed[] = [], sends: { m: Passed; n: number; rec: string }[] = [], of = new Map<string, Passed>(), took = new Set<Answer>();
  let held: Passed | null = null, last: Passed | null = null, dups = D, losses = loss, left = loss, wrong: string | null = null, ended = false, heard = 0, noticed = 0;
  const bad = (what: string) => { wrong ??= `${what}: ${JSON.stringify(p)}: ${log.join("; ")}`; };
  const free = () => !sends.length && h.answers.every((a) => took.has(a)), past = (): boolean => free() || (dups > 0 ? !!dups-- : over > 0 && pick(8) === 0 && !!over--);
  /** the host is told `want` at this move, and nothing else ("told before": the same words of the same message, which are a notice) */
  const hears = (want: string): void => {
    const got = h.breaches.slice(heard).map((x) => (/broker_sends_lost: (\d+) .* (\d+) more/.exec(x)?.slice(1).join(" lost, past the loss ") ?? (x.includes("message_replaced: ") ? "replaced" : x))).join(), again = h.notices.slice(noticed).some((x) => x.includes("told before"));
    heard = h.breaches.length; noticed = h.notices.length;
    if (got !== want && !(got === "" && again)) bad(`the host is told "${got}", and by the account "${want}"`);
    if (sound && want) bad(`by the account this sound broker is told "${want}"`);
    if (want) met.add(want.includes("replaced") ? "replaced" : log.at(-1)!.startsWith("the report") ? "lost, told at the report" : "lost, told at a send");
  };
  /** the sends of `m` that were lost for certain, if the broker made `top` of them at least: each later one needs a `dup` while one is on its way (`all`: none is on its way) */
  const lost = (m: Passed, top: number, all = false): number[] => Array.from({ length: top }, (_, k) => k + 1).filter((n) => !m.came.has(n) && !m.told.has(n) && (all || top - n > D));
  const count = (m: Passed, l: number[]): string => {
    for (const n of l) { m.told.add(n); if (sound && sends.some((x) => x.m === m && x.n === n)) bad(`the account takes ${m.id}#${n} for lost, and it is on its way`); }
    const more = Math.max(0, l.length - left);
    left = Math.max(0, left - l.length);
    return more ? `${l.length} lost, past the loss ${more}` : "";
  };
  const send = (m: Passed) => { const rec = `r${of.size + 1}`; of.set(rec, m); sends.push({ m, n: m.n, rec }); log.push(`${m.id}#${m.n} is sent`); };
  for (let turn = 0; turn < 90 && !wrong && !ended; turn++) {
    const can: (() => Promise<void>)[] = [], open = h.answers.filter((a) => !took.has(a));
    // (`quick`: what the broker does next often comes before what is on its way, and its newest send before an older one)
    for (let k = 0; k < quick; k++) if (!held && all.length < 3 && turn < 60) can.push(async () => { held = { id: `j${all.length + 1}`, no: all.length, n: 1, came: new Set(), told: new Set() }; all.push(held); send(held); });
    for (let k = 0; k < quick; k++) if (held) can.push(async () => {
      if (held!.n < N && !held!.due) { if (past()) { held!.n++; send(held!); } } else if (held!.due || past()) { log.push(`${held!.id} is given up`); held!.over = "given up"; held = null; }
    });
    if (sends.length) can.push(async () => {
      const x = quick > 1 && pick(2) ? sends.at(-1)! : one(sends), { m, n } = x, gone = () => { sends.splice(sends.indexOf(x), 1); };
      if ((losses > 0 || over > 0) && pick(3) === 0) { if (losses > 0) losses--; else over--; gone(); log.push(`${m.id}#${n} is lost`); return; }
      if (last && m.no < last.no && !m.seen) { ended = true; return; }
      next = (["ack", "nack", "nack", "later", "later", "later"] as const)[pick(http ? 3 : quick > 1 ? 6 : 4)];
      const does = next, g = await h.send(m.id, { n, rec: x.rec, b: `#${m.id}`, ...(named ? { enq: `e${m.no}` } : {}) });
      log.push(`${m.id}#${n} comes, ${does}: ${say(g)}`);
      if (g.outcome === "deferred") return hears("");
      gone();
      const want: string[] = [], before = last;
      // (the first that comes of the next message: the last one was given up, after all its N sends, or it had its `Ack`)
      if (before && m.no > before.no && !before.closed && !before.ack && lost(before, N).length > left) { want.push("replaced"); before.closed = true; }
      if (sound && last && m.no < last.no) met.add("a send after the next message"); else if (sound && n < Math.max(...m.came)) met.add("a send after a later one");
      if (sound && before && m.no > before.no && before.over === "given up" && lost(before, N, true).length > left) met.add("more on their way at a next message than the `loss`");
      if (!last || m.no > last.no) last = m;
      m.seen = true;
      m.came.add(n);
      if (!m.closed && m.ack !== "taken") want.push(count(m, lost(m, Math.max(...m.came))));
      hears(want.filter(Boolean).join());
    });
    // (over HTTP the answers come in their order)
    if (open.length && (!http || h.answers[0] === open[0])) can.push(async () => {
      const a = http ? open[0] : one(open), m = of.get(a.rec!)!, has = held === m, how: How = has && pick(7) > 0 ? "taken" : "unknown";
      if (has && a.msg === "Ack") { m.over = "acknowledged"; held = null; } else if (has && m.n >= N) m.due = true;
      took.add(a);
      log.push(`${a.msg} of ${m.id}#${a.nth} ${has ? "is taken" : "finds no message"}${has && how === "unknown" ? ", and the runtime does not hear it" : ""}`);
      h.answers.unshift(...h.answers.splice(h.answers.indexOf(a), 1));
      await h.settle(how);
      if (a.msg === "Ack" && !m.closed) m.ack = m.ack === "taken" ? "taken" : how;
      hears("");
    });
    // (A7: once each send of it has its answer or is lost)
    const dead = all.find((m) => m.over === "given up" && !of.has(`said ${m.id}`) && !sends.some((x) => x.m === m));
    if (dead && N < Infinity) can.push(async () => {
      if (!dead.seen) { ended = true; return; }
      const g = await h.report(dead.id, { b: `#${dead.id}`, ...(named ? { enq: `e${dead.no}` } : {}) });
      of.set(`said ${dead.id}`, dead);
      log.push(`the report of ${dead.id}: ${say(g)}`);
      const want = dead.closed || dead.ack === "taken" ? "" : count(dead, lost(dead, N, true));
      dead.closed = true;
      hears(want);
    });
    if (!http && open.length < 2 && ((h.data!() as InstanceData | null)?.state.cv![0] ?? []).some((x) => x.o === 1)) can.push(async () => { next = pick(3) ? "nack" : "ack"; log.push(`the component answers later, ${next}`); await h.go(); hears(""); });
    if (!can.length) break;
    await one(can)();
  }
  await h.close();
  return wrong;
}
/** the walks of `passing`, of a sound broker and of one past its budgets in turn; and what they have to meet, each at least once, or they say nothing of the rules */
const PASSING = "walk: sends that pass each other", PASSES = 300, MEETS = ["a send after a later one", "a send after the next message", "more on their way at a next message than the `loss`", "lost, told at a send", "lost, told at the report", "replaced"];
async function passingAll(U: Under): Promise<string | null> {
  const met = new Set<string>();
  for (let k = 1; k <= PASSES; k++) { const over = k % 2 ? 0 : 1 + (k % 3), w = await passing(U, k, over, met); if (w) return `run ${k}, ${over ? "a broker past its budgets" : "a sound broker"}: ${w}`; }
  const none = MEETS.filter((x) => !met.has(x));
  return none.length ? `no walk meets: ${none.join("; ")}` : null;
}
/** the walks of each kind */
const RUNS = 150;
/** runs that found a fault, past the first `RUNS` of the rounded generator that the walks had then: each is played with its walk, drawn as it was */
const FOUND: Record<string, number[]> = { "a Nack and then an Ack, dead_letter 1": [193], "a Nack and then an Ack, with copies": [161] };
let failures = 0;
const list = MUTATE ? scripts : part(scripts.filter((x) => !ONLY || x.name.includes(ONLY)));
const mutations = part(MUTATIONS.filter((m) => !ONLY || m.name.includes(ONLY)));
try {
  if (!MUTATE) {
   for (const x of list) {
    const bad: string[] = [];
    for (const host of HOSTS) { const w = await play(OURS, x, host); if (w.length) bad.push(`       ${host}: ${w.slice(0, 3).join("; ")}`); }
    if (bad.length) failures++;
    console.log(`  ${bad.length ? "FAIL" : "ok  "} ${x.name}${bad.length ? `\n${bad.join("\n")}` : ""}`);
   }
   if (SHARD === null || SHARD.startsWith("1/")) {
    for (const c of WALKS.filter((x) => !ONLY || `walk: ${x.name}`.includes(ONLY))) {
      const all: string[] = [];
      const runs = [...Array.from({ length: RUNS }, (_, k) => [k + 1, false] as const), ...(FOUND[c.name] ?? []).map((k) => [k, true] as const)];
      for (const [k, rounded] of runs) { const w = await walk(OURS, c, k, rounded); if (w) all.push(`run ${k}: ${w}`); }
      made0.checks += runs.length;
      if (all.length) failures++;
      console.log(`  ${all.length ? "FAIL" : "ok  "} walk: ${c.name}${all.length ? `: ${all.length} of ${RUNS} runs\n       ${all[0].slice(0, 1500)}` : ""}`);
    }
    if (!ONLY || PASSING.includes(ONLY)) { const w = await passingAll(OURS); made0.checks += PASSES; if (w) failures++; console.log(`  ${w ? "FAIL" : "ok  "} ${PASSING}${w ? `\n       ${w.slice(0, 1500)}` : ""}`); }
    // (the duty of 9.7 is needed: the same walks, whose adapter goes by the id and the count, go wrong)
    const BLIND = "without the receipt a walk goes wrong";
    if (!ONLY || BLIND.includes(ONLY)) for (const N of [1, 2]) {
      let found: string | null = null;
      for (let k = 1; !found && k <= RUNS; k++) found = await walk(OURS, { name: BLIND, N, resent: true, unheard: true, slow: true, late: true, back: true, blind: true }, k);
      if (!found) failures++;
      console.log(`  ${found ? "ok  " : "FAIL"} ${BLIND}, dead_letter ${N}${found ? "" : ": each one passes"}`);
    }
    const alone = ONLY && !"durable alone".includes(ONLY) ? null : await durableAlone(OURS);
    if (alone) failures++;
    if (alone !== null || !ONLY || "durable alone".includes(ONLY)) console.log(`  ${alone ? "FAIL" : "ok  "} the durable runtime alone: a stop at each point, and a store from before the ledger${alone ? `\n       ${alone}` : ""}`);
    const names = ONLY && !"one name for two requests".includes(ONLY) ? null : await oneName(OURS);
    if (names) failures++;
    if (names !== null || !ONLY || "one name for two requests".includes(ONLY)) console.log(`  ${names ? "FAIL" : "ok  "} one name for two requests, over HTTP${names ? `\n       ${names}` : ""}`);
    const DIFFER = "messages that differ in an instant or a value of a timeline alone", differ = ONLY && !DIFFER.includes(ONLY) ? null : await moved(OURS);
    if (differ) failures++;
    if (differ !== null || !ONLY || DIFFER.includes(ONLY)) console.log(`  ${differ ? "FAIL" : "ok  "} ${DIFFER}${differ ? `\n       ${differ}` : ""}`);
   }
  } else {
    // (a script that fails without a mutation would say that each one is found; the parts together play each script)
    for (const x of part(scripts)) for (const host of HOSTS) { const [w] = await play(OURS, x, host); if (w) throw new Error(`without a mutation, ${x.name}, ${host}: ${w}`); }
    await eachMutant(mutations, async (mu, _c, loadFile) => {
      const m: Mutation & { by?: string } = mu;
      const from = async (f: string) => (await loadFile(f)) as Under, U: Under = { ...(await from("runtime/http-store.ts")), ...(await from("runtime/store/memory.ts")), ...(await from("runtime/store/engine/index.ts")), ...(await from("runtime/durable/index.ts")), ...(await from(I)) };
      watched(U);
      let why = "";
      // (every script in process first: that finds most of them, and takes no network; and every script on every host last, which takes minutes)
      const scriptsOn = async (hosts: readonly (typeof HOSTS)[number][]) => { for (const x of scripts) for (const host of hosts) if (!why) { const [w] = await play(U, x, host); if (w) why = `${host}, ${x.name}: ${w}`; } };
      // (its own check first, which has to find it)
      if (m.by) {
        const own = scripts.filter((x) => x.name.startsWith(m.by!));
        for (const x of own) for (const host of HOSTS) if (!why) { const [w] = await play(U, x, host); if (w) why = `${host}, ${x.name}: ${w}`; }
        if (m.by === PASSING) why = (await passingAll(U)) ?? "";
        if (!why) { failures++; console.log(`  FAIL mutation "${m.name}": ${own.length || m.by === PASSING ? `its own check, ${m.by}, passes` : `no check is named ${m.by}`}`); return; }
      }
      await scriptsOn(HOSTS.slice(0, 2));
      why ||= (await durableAlone(U)) ?? "";
      why ||= (await oneName(U)) ?? "";
      why ||= (await moved(U)) ?? "";
      await scriptsOn(HOSTS.slice(2));
      for (const c of WALKS) for (let k = 1; !why && k <= RUNS; k++) why = (await walk(U, c, k)) ?? "";
      if (!why) failures++;
      console.log(`  ${why ? "ok  " : "FAIL"} mutation "${m.name}": ${why.slice(0, 260) || "every script passes"}`);
    }, true, false);
  }
  if (!list.length && !["durable alone", "one name for two requests", "messages that differ in an instant or a value of a timeline alone", "without the receipt a walk goes wrong", PASSING].includes(ONLY) && !WALKS.some((x) => `walk: ${x.name}`.includes(ONLY))) { failures++; console.log(`  FAIL no script is named ${ONLY}`); }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} FAILED` : MUTATE ? `\n${mutations.length} mutations${SHARD === null ? "" : ` (part ${SHARD} of ${MUTATIONS.length})`} each fail a script` : `\nthe runtime answers its broker by section 9: ${list.length} scripts${SHARD === null ? "" : ` (part ${SHARD} of ${scripts.length})`}, ${made0.checks} checks`);
process.exit(failures ? 1 : 0);
