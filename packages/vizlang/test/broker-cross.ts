// The sending of what a step makes for a broker, crossed with all that a broker, its adapter, an operator and the host do meanwhile
// (docs/design/f9-redelivery-proof.md 9.4 to 9.7): a part of test/broker-units.ts. The broker here is one of its own, which keeps the
// truth: what came to it, what it answered, and how each message ended. No output is written down. Each run is judged by five laws:
//   a. each message that a step made is handed to the broker, or the host is told by name why not (after a stop, or while an attempt has
//      no word yet, the runtime cannot know whether the broker has an Ack: then it says of which job, and that the broker may have it);
//   b. each job that was put on the queue has a step, or its event, or a word that names it;
//   c. nothing is told that the broker's truth denies;
//   d. once the broker answers, everything ends: nothing is left, and the next job of the key has its step and its answers;
//   e. where the broker and its adapter kept to their duties, no breach is told, and the events are those of a run of the model: the step
//      function of `viz check` is searched for one, over every action of its own (and not over the list that the search takes them from).
// And a component `per` key does and says what its keyed twin does.
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { check } from "./search-alone.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import type * as RunT from "../src/runtime/index.js";

export interface CrossMod { D: typeof DurT; S: typeof StoreT; R: typeof RunT }
type Msg = "More" | "Ack" | "Nack";
/** what the component sends in the step of a job, and in a later one; `again`: its contract takes the job again while the later step is to come */
export interface Shape { now: Msg[]; later: Msg[]; letter?: number; fault?: "dup" | "loss" | "reorder"; loose?: true; again?: true; /** a component `per` key, whose port has the one conversation of its instance */ per?: true; /** the room of the contract's queue: 60 without, which no run here fills */ queue?: number }
/** what happens at a point, in the place of a settlement or before it (see `play`) */
export const MOVES = ["next", "nextFails", "again", "againFails", "same", "ends", "report", "reportTwice", "purge", "stop", "late", "slow", "cut", "none", "unsent", "expired", "op", "opFails", "back"] as const;
export type Move = (typeof MOVES)[number];
/** `host`: the durable runtime, which hands one message of a queue at a time, or the one in process, whose host has all of them; `named`: the broker has an identity of each enqueue; `takes`: it takes an `Ack` whose delivery's time is
 *  over, where it still has the message */
export interface Run { shape: Shape; host: "durable" | "process"; named?: true; takes?: true; at: [point: number, move: Move][] }
export const sayRun = (r: Run): string => `${sayShape(r.shape)}, ${r.host}${r.named ? ", enqueues named" : ""}${r.takes ? ", takes a late Ack" : ""}: ${r.at.map(([p, m]) => `${p}:${m}`).join(" ") || "nothing"}`;
const sayShape = (s: Shape) => `[${s.now.join(" ")}${s.later.length ? ` | ${s.later.join(" ")}` : ""}]${s.letter ? ` letter ${s.letter}` : ""}${s.fault ? ` ${s.fault}` : ""}${s.loose ? " loose" : ""}${s.again ? " again" : ""}${s.per ? " per" : ""}${s.queue ? ` queue ${s.queue}` : ""}`;

const KEY = "#k", VALUE: Record<string, number> = { j: 1, k: 2, l: 3, m: 4, z: 5 };
const pairs = new Map<string, Promise<never>>();
/** `one`: the same program with the one key and the one value that a run needs, which the checker can go through: a run here has one key, and no handler reads the value */
function texts(s: Shape, one = false): [svc: string, comp: string] {
  const all = [...s.now, ...s.later], rest = s.later.length ? s.now.length : -1, state = (n: number) => (n === all.length ? "I" : `W${n}`), send = (l: Msg[]) => l.map((x) => `send jobs${s.per ? "" : "[m]"}!${x}`).join(" ");
  // (the contract of a broker has both answers, sent or not; and room for all that any of these runs leaves on its way)
  const svc = `type K = opaque
contract D { key m: K message Job(n: int[0..${one ? 0 : 5}]) ${all.includes("More") ? "message More " : ""}message Ack message Nack queue ${s.queue ?? 60} ${s.loose ? "order none " : ""}protocol { initial I I ? Job -> W0 ${all.map((x, n) => `W${n} ! ${x} -> ${state(n + 1)}`).join(" ")}${(["Ack", "Nack"] as const).filter((x) => !all.includes(x)).map((x) => ` W0 ! ${x} -> I`).join("")}${s.again && rest >= 0 ? ` W${rest} ? Job -> W0` : ""} } }
contract C { ${s.per ? "key m: K message Go" : "message Go(m: K)"} queue ${one ? 1 : 2} protocol { initial I I ? Go -> I } }
service S { provides jobs: D max ${one ? 1 : 4} provides ctl: C external up(): bool faults { redeliver on jobs${s.letter ? `, dead_letter ${s.letter} on jobs` : ""}${s.fault ? `, ${s.fault} 1 on jobs` : ""} } }`;
  // (with nothing in the step, W0 is where the later one begins)
  const comp = `component C for S { ${one ? "" : "var a: bool = false "}var owes: set K max ${one ? 1 : 4} on jobs[m]?Job(n) { ${one ? "" : "a = up() "}${s.later.length ? "add m to owes " : ""}${send(s.now)} } on ctl?Go(m) { if m in owes { remove m from owes ${send(s.later)} } } }`;
  if (s.per) return [svc.replace("provides ctl: C ", `provides ctl: C max ${one ? 1 : 4} `), `component C for S per m: K { ${one ? "" : "var a: bool = false "}var owes: bool = false on jobs?Job(n) { ${one ? "" : "a = up() "}${s.later.length ? "owes = true " : ""}${send(s.now)} } on ctl?Go { if owes { owes = false ${send(s.later)} } } }`];
  return [svc, comp];
}
function program(s: Shape, tmp: string): Promise<never> {
  const k = JSON.stringify(s);
  if (!pairs.has(k)) pairs.set(k, loadGenerated(load(...texts(s)), tmp, `cross${pairs.size}`) as Promise<never>);
  return pairs.get(k)!;
}
/** whether the search proves the program within `most` states (also on a contract on which `viz check` proves nothing: test/search-alone.ts): then no broker that keeps its duties fills a queue of it */
export const proved = (s: Shape, most = 100_000): boolean => { const k = JSON.stringify(s); if (!proofs.has(k)) proofs.set(k, check(...texts(s, true), { maxStates: most }).result === "proved"); return proofs.get(k)!; };
const proofs = new Map<string, boolean>();

/** one enqueue of a message, as the broker has it. `ran`: its deliveries that made a step; `empty`: its sends that made none, or were given up before they came; `own`: a step that took a delivery sent its `Ack`, which has not come */
interface Enq { id: string; no: number; sends: number; over: boolean; /** it took an `Ack` after which the contract has more of the component to come */ mid?: boolean; nacked?: number; end: "" | "acked" | "dead" | "purged" | "told"; free: boolean; reported: boolean; ran: number; came: number; empty: number; /** the counts of those sends */ none: Set<number>; /** those of `empty` that a later send, by its count, or the report has shown to be lost */ shown: number; failed?: number; /** the last one that had a step: once more, it is a copy, which `dup` counts */ took?: number; own: boolean; /** its dead letter was made */ event?: true; from: number }
interface Hand { id: string; msg: Msg; about?: { no: number; d: number }; done: (how: DurT.Answer) => void; open: boolean; slow?: DurT.Answer }
export interface Ev { by: "job" | "go" | "letter"; n?: number; sends: string[] }
export interface Out { bad: string | null; law?: string; log: string[]; kept: boolean; trace: Ev[] }

/** the kinds of what the host is told, each with what has to be so at the broker */
type Truth = { x: string; id: string | undefined; of: Enq[]; r: Told; /** more was lost than the port's `loss` allows when it was told: sends that made no step, and answers that the broker refused, the one whose word tells of it included */ beyond: boolean };
interface Told { /** the answers that the broker refused, each */ lost: number; late: Set<string>; refused: Set<string>; notRun: Set<string>; twice: Set<string>; back: Set<string>; /** reported while the broker held a later one of the key */ later: Set<string> }
const TRUE: Record<string, (t: Truth) => boolean> = {
  // (one that took the Ack and sends the message all the same breaks its rules in another way, which looks the same)
  answer_in_time: ({ id, r }) => r.back.has(id!) || r.late.has(id!) || r.refused.has(`Ack ${id}`),
  ack_refused: ({ id, r }) => r.refused.has(`Ack ${id}`),
  nack_refused: ({ id, r }) => r.refused.has(`Nack ${id}`),
  broker_sends_lost: ({ of }) => of.some((e) => e.empty > 0),
  message_lost: ({ beyond }) => beyond,
  message_replaced: ({ of }) => of.some((e) => e.end === "dead" || e.end === "purged"),
  message_dropped: ({ of }) => of.some((e) => e.end === "purged"),
  acknowledged_again: ({ of }) => of.length > 1 || of.some((e) => e.empty > 0),
  acknowledged_dead: ({ id, of, r }) => (of.length > 1 || r.back.has(id!)) && of.some((e) => e.end === "dead" || e.end === "purged"),
  dead_letter_after_ack: ({ of }) => of.some((e) => e.end === "dead" || e.end === "purged"),
  dead_letter_again: ({ id, of, r }) => of.length > 1 || r.twice.has(id!) || of.some((e) => e.end === "purged"),
  dead_letter_inferred: ({ of }) => of.some((e) => e.end === "dead" || e.end === "purged"),
  // (the message held may be the one before, whose Ack the broker took: only its word is late)
  dead_letter_out_of_order: ({ x, id, of, r }) => of.some((e) => e.end === "dead" && !e.came) && (r.later.has(id!) || !/holds a later/.test(x)),
  // (with a `dup`, it says that it is run as a copy)
  message_not_run: ({ id, of, r }) => r.notRun.has(id!) || of.length > 1 || of.some((e) => e.sends > 1),
  message_run_as_copy: ({ of }) => of.length > 1 || of.some((e) => e.sends > 1),
};

const shared = new Map<unknown, Map<string, unknown[]>>();
/** Where a peer may be when a conversation starts depends on the contract alone, and each runtime computes it once: more than half of the time of these runs. So the runs of one program share it, frozen */
function share(mod: CrossMod, shape: Shape, rt: unknown): void {
  const inner = rt as { starts: unknown[][]; peerStarts(i: number): { p: unknown; f: unknown; u: unknown }[] }, tables = shared.get(mod) ?? new Map<string, unknown[]>(), k = JSON.stringify(shape);
  shared.set(mod, tables);
  if (tables.has(k)) inner.starts[0] = tables.get(k)!;
  else tables.set(k, Object.freeze(inner.peerStarts(0).map((x) => { for (const l of [x.p, x.f, x.u]) Object.freeze(l); return Object.freeze(x); })) as unknown[]);
}
/** One run. The job j comes and has its step; then what is on its way settles, one by one, the later step is made, and what it sent settles. Each of those is a point, and `at` says what happens before it. After the last one the broker answers
 *  everything, sends again what is not over, reports what it gave up, and a last job z of the key comes */
export async function play(mod: CrossMod, run: Run, tmp: string): Promise<Out> {
  const { shape } = run, N = shape.letter, gen = await program(shape, tmp);
  const log: string[] = [], told: string[] = [], past: boolean[] = [], hands: Hand[] = [], made = new Map<string, { msg: Msg; tries: number; came: number; inStep: boolean; mid: boolean; job: string; flew?: true }>(), enqs: Enq[] = [], trace: Ev[] = [], store = new mod.S.MemoryStore();
  const r: Told = { lost: 0, late: new Set(), refused: new Set(), notRun: new Set(), twice: new Set(), back: new Set(), later: new Set() }, events = new Map<string, number>();
  let cur: Enq | null = null, endless = false, noticed = false, copies = 0, before = new Set<string>(), up = true, g = 0, kept = true, bad: string | null = null, law = "", loss = shape.fault === "loss" ? 1 : 0, waits: (() => boolean) | null = null;
  const fail = (l: string, what: string) => { if (!bad) { bad = what; law = l; } };
  /** With a `dup` and no order the broker can send the message again past a send that is on its way, and the later one can come first (9.4, "A hole"). Each later one needs a `dup`, and the port has one: so a send is
   *  shown to be lost once two more were made, or by the report that the message was given up. This is said of what this broker did, and not of what the runtime keeps.
   *  Its sends come one at a time, each before the next is made. So no send is on its way here while a later one comes, and this law sees no breach that is false for that reason: the scripts `holes:` of f9-runtime.ts do, and its walks of sends that pass each other */
  const passes = shape.fault === "dup" && !!shape.loose, lostBy = (e: Enq, d: number): number => [...e.none].filter((n) => n < d && (!passes || d - n > 1)).length;
  const about = (o: { msg: string; answers?: { receipt?: string } }) => { const [no, d] = (o.answers?.receipt ?? "").split(".").map(Number); return o.answers?.receipt ? { about: { no, d } } : {}; };
  const push = (o: { id: string; msg: string; answers?: { receipt?: string } }, done: Hand["done"], first = false) => { const h: Hand = { id: o.id, msg: o.msg as Msg, ...about(o), done, open: true }, m = made.get(o.id); if (m) m.tries++; if (first) hands.unshift(h); else hands.push(h); };
  // (what was told by a delivery whose step failed: the count that it told of went back with the step, so a later send tells those again, and a repeat of the same one makes it stand)
  const undone = new Set<string>();
  const tell = (x: string) => {
    // (law c, of what it says of the Ack: that the broker took it, that nobody was handed it, that it was sent; as it is when it is told first)
    if (!told.includes(x)) {
      // (law e, of the sends that it calls lost: no more than made no step, in all that is told of the message, and at a delivery no more than that one shows)
      const lost = /broker_sends_lost: (\d+) send/.exec(x);
      // (not where the broker has a message again that it had given up: its sends are made again)
      if (lost && !r.back.size) {
        const its = enqs.filter((e) => e.id === /, id "(\w+)"/.exec(x)?.[1]), d = Number(/, delivery (\d+)/.exec(x)?.[1] ?? 0), sum = [...[...new Set(told)].filter((y) => !undone.has(y)), x].reduce((n, y) => n + (/, id "(\w+)"/.exec(y)?.[1] === its[0]?.id ? Number(/broker_sends_lost: (\d+) send/.exec(y)?.[1] ?? 0) : 0), 0);
        if (sum > its.reduce((n, e) => n + e.empty, 0)) fail("e", `"${x.slice(0, 200)}", so ${sum} sends are told of, and ${its.reduce((n, e) => n + e.empty, 0)} made no step`);
        if (d && Number(lost[1]) > Math.max(...its.map((e) => lostBy(e, d)))) fail("e", `"${x.slice(0, 200)}", and the send ${d} shows ${Math.max(...its.map((e) => lostBy(e, d)))}`);
      }
      const id = /, id "(\w+)"/.exec(x)?.[1], acks = [...made.values()].filter((m) => m.msg === "Ack" && m.job === id);
      if (/the broker took the Ack/.test(x) && !acks.some((m) => m.came)) fail("c", `"${x.slice(0, 260)}", and no Ack of it came to the broker`);
      if (/not handed over yet/.test(x) && !acks.some((m) => !m.tries)) fail("c", `"${x.slice(0, 260)}", and each Ack of it was handed over`);
      if (/Ack the component had (sent|handed)/.test(x) && !acks.some((m) => m.tries)) fail("c", `"${x.slice(0, 260)}", and no Ack of it was handed over`);
    }
    if (up) undone.delete(x); else if (!told.includes(x)) undone.add(x);
    told.push(x);
    past.push(r.lost > loss);
    log.push(`told ${x.slice(0, 90)}`);
    // (the step of the delivery that showed the end of the one before threw: the notice is where its event is told, 9.5)
    // (told at least once: a run after a stop can tell it again)
    // (an answer that is no step has the event as well, 9.5: it is the same one)
    if (/(?:^|: )dead_letter_inferred: /.test(x) && !before.delete(x)) noticed = true, letter({ values: [VALUE[/, id "(\w+)"/.exec(x)![1]]] });
  };
  const common = { externals: { up: () => { if (!up) throw new Error("down"); return true; } }, clock: () => 1000, schedule: () => {}, instanceKey: () => KEY, onBreach: (_e: string, b: string[]) => { for (const x of b) tell(x); }, onNotice: (x: string) => { tell(x); }, onViolation: () => { tell("violation"); } };
  let rt!: { receive(...a: unknown[]): RunT.Delivery; deadLetter(...a: unknown[]): RunT.Delivery; wake(): void; left(): number };
  const start = (): void => {
    const mine = ++g;
    if (run.host === "process") {
      const R = new mod.R.Runtime(gen, { ...common, output: (o: RunT.Outbound) => {
        if (o.port !== "jobs") return;
        const again = (how: DurT.Answer): void => {
          if (mine !== g) return;
          // (no word: the host sends it again, with the same identity, and in order before what comes after it)
          if (how === "unknown" || how === "unsent") push(o, again, !shape.loose);
          else R.settle("e", "jobs", o.id, how === "absent" ? "unknown" : how === "kept" ? "lost" : "taken");
        };
        push(o, again);
      } } as never);
      share(mod, shape, R);
      rt = { receive: (...a) => (R.receive as (...x: unknown[]) => RunT.Delivery).call(R, "e", ...a), deadLetter: (...a) => (R.deadLetter as (...x: unknown[]) => RunT.Delivery).call(R, "e", ...a), wake: () => {}, left: () => Object.values(R.snapshot("e").in_flight).flat().length };
      return;
    }
    const D = new mod.D.DurableRuntime(gen, { ...common, store, generation: mine, outside: () => true, copies: () => false, onUnknown: () => {}, transport: (h: DurT.HandOff) => { if (mine === g) { if (h.messages.length > 1) fail("a", `one hand-off has ${h.messages.length} messages`); push(h.messages[0] as never, (how) => { if (mine === g) h.done(how); }); } } } as never);
    share(mod, shape, D.inner);
    D.start();
    rt = { receive: (port, msg, values, o) => D.receive("e", port as string, msg as string, values as never, { ...(o as object), ack: () => {} } as never), deadLetter: (port, msg, values, o) => D.deadLetter("e", port as string, msg as string, values as never, { ...(o as object), ack: () => {} } as never), wake: () => { D.wake("e"); },
      left: () => (store.read("e").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").length };
  };

  // ---- the broker
  /** its word on what came */
  const acts = (h: Hand): DurT.Answer => {
    const m = made.get(h.id);
    if (m) m.came++;
    if (h.msg === "More" || !h.about) return "taken";
    const e = enqs[h.about.no], now = h.about.d === e.sends && !e.over && !e.free;
    if (e.end) return "absent";
    if (h.msg === "Ack" && (now || run.takes)) { e.end = "acked"; e.own = false; e.mid = m?.mid; if (e.nacked === h.about.d && e.nacked === N) kept = false; if (cur === e) cur = null; return "taken"; }
    if (h.msg === "Nack" && now) { e.free = true; if (N !== undefined && e.sends >= N) giveUp(e); return "taken"; }
    // (it has the message, and this receipt is good no more: a proof assumes that it takes the Ack of the step)
    // (no run of the model has a Nack of the last delivery that is lost and an Ack of it that is taken: 9.4, L5)
    if (h.msg === "Nack") e.nacked = h.about.d;
    r.refused.add(`${h.msg} ${e.id}`);
    r.lost++;
    if (h.msg === "Ack" && m?.inStep) kept = false;
    return "kept";
  };
  const giveUp = (e: Enq): void => {
    timeEnds(e, e.sends < N!);
    // (what it would have sent is lost, or its proof is of a broker that sends it)
    const rest = N! - e.sends;
    if (rest > 0) { e.empty += rest; loss -= rest; for (let n = e.sends + 1; n <= N!; n++) e.none.add(n); }
    e.end = "dead";
    cur = null;
    log.push(`${e.id}${e.no} is given up`);
  };
  /** the time of its last delivery is over: an `Ack` of a step that took one is not there in time (A11) */
  const timeEnds = (e: Enq, again = false): void => { if (!e.free) e.over = true; if (e.own && (!e.free || again)) { r.late.add(e.id); kept = false; } };
  // (it sends a new job only where the contract lets it)
  const put = (id: string): Enq => { if (enqs.at(-1)?.mid || enqs.at(-1)?.end === "told") kept = false; const e: Enq = { id, no: enqs.length, sends: 0, over: false, end: "", free: true, reported: false, ran: 0, came: 0, empty: 0, none: new Set(), shown: 0, own: false, from: told.length }; enqs.push(e); cur = e; return e; };
  const steps = (port: string, d: RunT.Delivery | null, n?: number): void => {
    if (d?.inferred && !noticed) letter(d.inferred.event);
    noticed = false;
    let n1 = port === "jobs" ? shape.now.length + shape.later.length : shape.later.length;
    for (const o of d?.sent ?? []) if (o.port === "jobs") made.set(o.id, { msg: o.msg as Msg, tries: hands.filter((h) => h.id === o.id).length, came: 0, inStep: port === "jobs", mid: --n1 > 0, job: enqs[Number((o.answers?.receipt ?? "").split(".")[0] || enqs.length - 1)].id });
    if (d?.outcome === "received" && !d.replayed) trace.push({ by: port === "jobs" ? "job" : "go", ...(n !== undefined ? { n } : {}), sends: d.sent.filter((o) => o.port === "jobs").map((o) => o.msg) });
  };
  /** an event ~DeadLetter: of `of`, which was reported, or of the last one that had a step, which a next message showed */
  const letter = (ev: { values: unknown[] }, of?: Enq): void => {
    const n = Number(ev.values[0]), id = Object.keys(VALUE).find((x) => VALUE[x] === n)!, e = of ?? enqs.filter((x) => x.id === id && x.came).at(-1);
    if (e) e.event = true;
    trace.push({ by: "letter", n, sends: [] });
    events.set(id, (events.get(id) ?? 0) + 1);
    log.push(`event ~DeadLetter(${id})`);
    if (events.get(id)! > enqs.filter((e) => e.id === id && (e.end === "dead" || e.end === "purged")).length) fail("c", `a dead letter of ${id} is made, and the broker gave up ${enqs.filter((e) => e.id === id && (e.end === "dead" || e.end === "purged")).length} of it`);
  };
  const hand = (e: Enq, d: number, fails: boolean): void => {
    // (the adapter hands the same delivery over until it is answered; one that the broker ended meanwhile is gone)
    for (const h of hands) if (h.open) { const m = made.get(h.id); if (m) m.flew = true; }
    const once = (): boolean => {
      if (e.end || e.sends !== d) { e.empty++; e.none.add(d); loss--; return true; }
      up = !fails;
      let x: RunT.Delivery | null = null;
      try { x = rt.receive("jobs", "Job", [VALUE[e.id]], { id: e.id, key: KEY, delivery: d, receipt: `${e.no}.${d}`, ...(run.named ? { enqueued: `e${e.no}` } : {}) }); } catch (y) { if (fails) log.push("its step fails"); else throw y; } finally { up = true; }
      log.push(`${e.id}${e.no}#${d}${fails ? " (fails)" : ""}: ${x ? `${x.outcome}${x.reason ? ` ${x.reason}` : ""}${x.replayed ? " again" : ""}${x.inferred ? ", with the event" : ""}` : "an error"}`);
      steps("jobs", x, VALUE[e.id]);
      if (x?.outcome === "deferred") return false;
      // (refused, so it made no step: judged by what is told of it)
      if (x?.outcome === "violation") { e.empty++; e.none.add(d); loss--; }
      if (x?.outcome === "refused") fail("c", `${e.id} is refused for want of a place`);
      // (the adapter can hand one whose step failed over once more: then it is no send that made none)
      if (!x) { if (e.failed !== d) { e.empty++; e.none.add(d); loss--; } e.failed = d; return true; }
      if (e.failed === d) { e.empty--; e.none.delete(d); loss++; e.failed = undefined; }
      e.came++;
      // (a send after the Ack is answered with no step, and what it shows is taken off no budget: 9.4, L4)
      if (x.outcome !== "ignored" || e.empty > (shape.fault === "loss" ? 1 : 0)) e.shown = passes ? Math.max(e.shown, lostBy(e, d)) : e.empty;
      if (x.outcome === "received" && !x.replayed) { if ((e.took === d || (shape.fault === "dup" && !run.named && enqs.some((y) => y.id === e.id && y.no < e.no))) && ++copies > 1) kept = false; // (a new enqueue without a name is a copy to the runtime there: 9.6)
        e.took = d; e.ran++; if (shape.now.includes("Ack")) e.own = true; }
      else if (x.outcome === "ignored" || x.replayed) r.notRun.add(e.id);
      // (9.7: it acknowledges at the broker what is said to be over with its Ack)
      if (x.outcome === "ignored" && x.reason === "acknowledged" && !e.end) { e.end = "told"; if (cur === e) cur = null; }
      return true;
    };
    if (!once()) waits = once;
  };
  const sends = (e: Enq, fails: boolean): boolean => {
    if (waits || e.end || (N !== undefined && e.sends >= N)) return false;
    if (e.sends) timeEnds(e, true);
    e.sends++; e.over = false; e.free = false;
    hand(e, e.sends, fails);
    return true;
  };
  /** the report of what it ended by itself, the oldest first */
  const report = (of?: Enq): boolean => {
    const e = of ?? enqs.find((x) => (x.end === "dead" || x.end === "purged") && !x.reported);
    if (!e || waits) return false;
    e.reported = true;
    says(e);
    return true;
  };
  const says = (e: Enq): void => {
    if (!passes || e.end === "dead") e.shown = e.empty;
    if (cur && (cur as Enq).no > e.no) r.later.add(e.id);
    const x = rt.deadLetter("jobs", "Job", [VALUE[e.id]], { id: e.id, key: KEY, ...(N !== undefined ? { delivery: e.end === "dead" ? N : Math.max(1, e.sends) } : {}), ...(run.named ? { enqueued: `e${e.no}` } : {}), ...(e.end === "purged" ? { reason: "purged" } : {}) });
    log.push(`the report of ${e.id}${e.no}: ${x.outcome}${x.reason ? ` ${x.reason}` : ""}`);
    if (x.outcome === "dead_letter") letter(x.events[0] ?? { values: [VALUE[e.id]] }, e);
  };
  /** the message on its way that is first, and what comes of it; whether there was one */
  const settle = (how: "" | "late" | "slow" | "cut" | "none" | "unsent"): boolean => {
    const h = hands.find((x) => x.open && x.slow === undefined);
    if (!h) return false;
    const m = made.get(h.id);
    if (m && how === "unsent") m.tries--;
    log.push(`${h.msg}${h.about ? ` of ${enqs[h.about.no].id}${h.about.no}#${h.about.d}` : ""}: ${how || "answered"}`);
    // (in order, what comes after it comes to the broker after it: there only the word is late)
    if (how === "late" && run.host === "process" && !shape.loose) how = "slow";
    if (how === "late") { h.slow = "deferred"; return true; } // (it is on its way until the end)
    const word = how === "none" || how === "unsent" ? undefined : acts(h);
    if (how === "slow") { h.slow = word; return true; }
    h.open = false;
    h.done(how === "none" || how === "cut" ? "unknown" : how === "unsent" ? "unsent" : word!);
    return true;
  };
  const again = () => { const w = waits; if (w) { waits = null; if (!w()) waits = w; } };

  start();
  sends(put("j"), false);
  let went = !shape.later.length, point = 0;
  const go = () => { went = true; const d = shape.per ? rt.receive("ctl", "Go", [], { key: KEY }) : rt.receive("ctl", "Go", [KEY], {}); log.push(`Go: ${d.outcome}`); steps("ctl", d); };
  /** whether the settlement of this point is taken by it */
  const does = (m: Move): boolean => {
    switch (m) {
      case "late": case "slow": case "cut": case "none": case "unsent": return settle(m);
      case "again": case "againFails": if (cur) sends(cur, m === "againFails"); return false;
      case "same": if (cur && cur.sends && !waits) { log.push("the same delivery once more"); hand(cur, cur.sends, false); } return false;
      case "expired": if (cur) { log.push("its time is over"); timeEnds(cur); } return false;
      case "next": case "nextFails": case "op": case "opFails": {
        if (waits) return false;
        if (cur) { if (N === undefined) return false; giveUp(cur); }
        // (an operator moves back what the broker ended, and not what had its Ack: an id in `done` is a late copy, 9.6)
        if (m.startsWith("op") && !run.named && !["dead", "purged"].includes(enqs.at(-1)!.end)) return false;
        const id = m.startsWith("op") ? enqs.at(-1)!.id : ["k", "l", "m"].find((x) => !enqs.some((e) => e.id === x));
        if (!id) return false;
        // (8. of 9.4, HR8: the report of a message of which no send came is made first)
        // (and those before it: it reports in the order in which it gave them up)
        while (enqs.some((e) => !e.came && (e.end === "dead" || e.end === "purged") && !e.reported)) report();
        sends(put(id), m.endsWith("Fails"));
        return false;
      }
      // (a broker that has again what it ended, and the send of it before this one was lost: it breaks its rules)
      case "back": { const e = enqs.at(-1)!; if (cur || waits || !e.end || e.reported || (N !== undefined && e.sends + 2 > N)) return false; log.push(`the broker has ${e.id}${e.no} again`); if (e.end === "dead" && N !== undefined) { e.empty -= N - e.sends; loss += N - e.sends; for (let n = e.sends + 1; n <= N; n++) e.none.delete(n); } r.back.add(e.id); e.end = ""; e.free = true; e.sends++; e.empty++; loss--; kept = false; cur = e; sends(e, false); return false; }
      case "ends": if (cur && N !== undefined && !waits) giveUp(cur); return false;
      case "report": if (cur && N !== undefined && !waits) giveUp(cur); report(); return false;
      // (with no identity of the enqueue, one that comes once more while a new enqueue of the message is held is taken for the report of that)
      case "reportTwice": { const e = enqs.filter((x) => x.reported).at(-1); if (e && !waits && (run.named || !enqs.some((x) => x.id === e.id && x.no > e.no))) { r.twice.add(e.id); says(e); } return false; }
      case "purge": if (cur && !waits) { const e = cur; timeEnds(e); e.end = "purged"; cur = null; kept = false; log.push(`${e.id}${e.no} is purged`); report(e); } return false;
      case "stop": {
        if (run.host === "process") return false;
        log.push("a stop");
        before = new Set(told);
        // (what is on its way to the broker still comes there, and its answer to nobody)
        for (const h of hands) if (h.open) { if (h.slow === "deferred") acts(h); h.open = false; }
        start();
        return false;
      }
    }
  };
  try {
    for (let quiet = false; !quiet && !bad; point++) {
      let taken = false;
      for (const [p, m] of run.at) if (p === point) taken = does(m) || taken;
      if (taken) continue;
      again();
      if (settle("")) continue;
      if (!went) { go(); continue; }
      quiet = !run.at.some(([p]) => p > point);
    }
    // ---- the end: the broker answers, sends, reports
    for (let n = 0; n < 60 && !bad; n++) {
      for (const h of hands) if (h.open && h.slow !== undefined) { const w = h.slow === "deferred" ? acts(h) : h.slow; h.open = false; log.push(`${h.msg}: its word comes late`); h.done(w); }
      while (settle(""));
      again();
      rt.wake();
      if (hands.some((h) => h.open)) continue;
      if (waits) { if (n > 50) fail("d", "a delivery waits for good"); continue; }
      // (a job that is refused each time, at a broker that gives none up, has no end)
      if (cur && N === undefined && (cur as Enq).ran > 3) { endless = true; break; }
      if (cur) { const e: Enq = cur; if (!sends(e, false)) { if (N === undefined) break; giveUp(e); } else if (shape.later.length) go(); continue; }
      if (report()) continue;
      if (!enqs.some((e) => e.id === "z")) { sends(put("z"), false); if (!bad && shape.later.length) go(); continue; }
      break;
    }
    if (!bad) {
      if (cur && !endless) fail("d", `the broker has ${(cur as Enq).id} still`);
      if (rt.left()) fail("d", `${rt.left()} messages are left on the queue`);
      const z = enqs.at(-1)!;
      if (!endless && !z.ran && z.end !== "dead") fail("d", "the last job has no step");
      const words = (e: Enq) => told.slice(e.from).some((x) => x.includes(`id "${e.id}"`));
      for (const [id, m] of made) if (!m.tries && !told.some((x) => x.includes(id) || ((g > 1 || m.flew) && x.includes(`id "${m.job}"`) && /may have (taken that|reached)|made its Ack/.test(x)))) fail("a", `${m.msg} was made by a step, and nobody has it`);
      for (const e of enqs) {
        if (!e.ran && !e.event && !words(e)) fail("b", `${e.id}${e.no} has no step, no event and no word`);
      }
      for (const [n, x] of told.entries()) {
        const kind = /(?:^|: )(\w+): /.exec(x)?.[1] ?? "", id = /, id "(\w+)"/.exec(x)?.[1], of = enqs.filter((e) => e.id === id), test = TRUE[kind];
        // (the room of a proved program is that of a broker that keeps its duties: after a breach the queue may be full until its answers settle)
        if (x === "violation" && !kept && told.slice(0, told.indexOf(x)).some((y) => /^(answer_in_time|ack_refused|nack_refused|message_lost|broker_sends_lost|message_replaced|message_dropped|acknowledged_again): /.test(y))) continue;
        if (/is settled lost/.test(x)) { if (!r.refused.size) fail("c", `"${x.slice(0, 160)}", and the broker refused nothing`); } else if (!test) fail("c", `"${x.slice(0, 200)}" is of a kind that no broker here gives cause for`);
        else if (!test({ x, id, of, r, beyond: past[n] })) fail("c", `"${x.slice(0, 260)}" is not so`);
      }
      // (more of its sends made no step than the port's `loss` allows: the count of a later send (`passes`: of the second one), or the report, shows it, where no new enqueue can be taken for the one before, 9.6)
      if (loss < 0) kept = false;
      const shown = enqs.reduce((k, e) => k + e.shown, 0);
      if (shown > (shape.fault === "loss" ? 1 : 0)) { if (!(r.back.size && shape.fault === "dup") && enqs.every((e) => run.named || enqs.filter((x) => x.id === e.id).length === 1) && !enqs.some((e) => e.shown && told.slice(e.from).some((x) => x.includes(`id "${e.id}"`) && (!x.startsWith("'e': ") || /told before/.test(x))))) fail("e", `${shown} sends made no step, more than the port's loss allows, and the host is not told`); }
      if (kept) {
        const breach = told.find((x) => !/^viz runtime:/.test(x) && /^(answer_in_time|ack_refused|nack_refused|message_lost|broker_\w+|message_replaced|message_dropped|acknowledged_again|acknowledged_dead): /.test(x));
        if (breach) fail("e", `the broker kept its duties, and "${breach.slice(0, 200)}" is told`);
        // (the two that 9.4 leaves open, B13 and HR8: the event has no place left, and the host is told so)
        else if (!told.some((x) => /'e': dead_letter_(after_ack|out_of_order): /.test(x)) && !modelHas(await semOf(mod, shape, tmp), shape, trace)) fail("e", `the broker kept its duties, and no run of the model has ${sayTrace(trace)}`);
      }
    }
  } catch (e) { if (!bad) { bad = `an error: ${(e as Error).stack?.split("\n").slice(0, 4).join(" | ")}`; law = "d"; } }
  return { bad, law, log, kept, trace };
}

const sayTrace = (t: Ev[]) => t.map((x) => (x.by === "letter" ? `~DeadLetter(${x.n})` : `${x.by === "job" ? `?Job(${x.n})` : "?Go"}${x.sends.map((s) => ` !${s}`).join("")}`)).join(", ");
type Step = { k: string; state: unknown; events: { port: string; dir: string; msg: string; values: unknown[] }[]; outcome?: string };
interface Sem { initial(o?: { key?: string }): { k: string; state: unknown }; step(s: unknown, a: unknown, ext?: () => boolean): Step }
const models = new Map<string, boolean>(), sems = new Map<string, Sem>();
/** the step function of the program, that of the mutant for a mutant */
export async function semOf(mod: CrossMod, shape: Shape, tmp: string): Promise<Sem> {
  const k = JSON.stringify(shape);
  if (!sems.has(k)) sems.set(k, new mod.R.Runtime(await program(shape, tmp), { output: () => {}, instanceKey: () => KEY } as never).sem as unknown as Sem);
  return sems.get(k)!;
}
/** whether a run of the model has these events: every action is tried, and the step function says whether it can be */
export function modelHas(sem: Sem, shape: Shape, trace: Ev[]): boolean {
  const k = JSON.stringify([shape, trace]), was = models.get(k);
  if (was !== undefined) return was;
  const want = trace.map((x) => JSON.stringify(x.by === "letter" ? ["~", x.n] : [x.by, ...(x.by === "job" ? [x.n] : []), ...x.sends]));
  const as = (events: Step["events"]): string | null => (!events.length ? null : JSON.stringify(events[0].msg === "DeadLetter" ? ["~", events[0].values[0]] : [events[0].port === "jobs" ? "job" : "go", ...(events[0].port === "jobs" ? [events[0].values[0]] : []), ...events.slice(1).map((e) => e.msg)]));
  const seen = new Set<string>(), todo: [s: unknown, at: number][] = [[sem.initial(shape.per ? { key: KEY } : {}).state, 0]], on = { port: "jobs", key: KEY };
  let found = false;
  while (todo.length && !found) {
    const [s, at] = todo.pop()!, h = JSON.stringify([s, at]);
    if (seen.has(h)) continue;
    seen.add(h);
    if (seen.size > 40_000) throw new Error(`the model has too many states for ${sayTrace(trace)}`);
    if (at === want.length) { found = true; break; }
    const c = (s as { cv: { ci: unknown[]; co: unknown[] }[][] }).cv[0][0], nth = (n: number) => [...Array(n).keys()], ins = nth(c?.ci.length ?? 0), outs = nth(c?.co.length ?? 0);
    const acts: unknown[] = [...Object.values(VALUE).map((n) => ({ type: "env_send", ...on, msg: "Job", values: [n] })), { type: "redeliver", ...on }, { type: "resend", ...on }, { type: "env_receive", ...on, late_ack: "taken" }, { type: "env_receive", ...on, late_ack: "passed" },
      ...ins.flatMap((index) => [{ type: "deliver", ...on, index }, { type: "lose", ...on, queue: "to_component", index }, { type: "dup", ...on, queue: "to_component", index }]), ...outs.flatMap((index) => [{ type: "env_receive", ...on, index }, { type: "lose", ...on, queue: "from_component", index }, { type: "dup", ...on, queue: "from_component", index }])];
    const go = (st: unknown, a: unknown): Step | null => { try { const x = sem.step(st, a, () => true); return x.k === "ok" ? x : null; } catch (e) { if (/internal error/.test(String(e))) throw e; return null; } };
    for (const a of acts) {
      const x = go(s, a), e = x && as(x.events);
      if (x && (e === null || e === want[at])) todo.push([x.state, e === null ? at : at + 1]);
    }
    if (want[at].startsWith('["go"')) { const x = go(s, { type: "env_send", port: "ctl", msg: "Go", values: shape.per ? [] : [KEY] }), y = x && go(x.state, { type: "deliver", port: "ctl" }); if (y && as(y.events) === want[at]) todo.push([y.state, at + 1]); }
  }
  models.set(k, found);
  return found;
}


// ---- the runs
const SENDS: Msg[][] = (["More", "Ack", "Nack"] as const).flatMap((a): Msg[][] => [[a], ...(["More", "Ack", "Nack"] as const).flatMap((b): Msg[][] => [[a, b], ...(["More", "Ack", "Nack"] as const).map((c): Msg[] => [a, b, c])])]).filter((l) => l.some((x) => x !== "More"));
/** every contract of one to `most` messages with an answer among them, each split in the step of the job and a later one */
export const shapes = (most: number): Shape[] => SENDS.filter((l) => l.length <= most).flatMap((l) => [...Array(l.length + 1).keys()].map((n) => ({ now: l.slice(0, n), later: l.slice(n) })));
const mayTake = (s: Shape) => s.later.length > 0 && s.now.some((x) => x !== "More");
/** each contract of one or two messages, with each `dead_letter`, on each host, with each move at each point: small, so all of them */
export function* singles(most: number): Generator<Run> {
  for (const b of shapes(most)) for (const letter of [undefined, 1, 2, 3]) for (const host of ["durable", "process"] as const) for (const takes of b.now.includes("Ack") || b.later.includes("Ack") ? [false, true] : [false]) for (const per of !letter || letter === 1 ? [false, true] : [false]) {
    const base = { shape: { ...b, ...(letter ? { letter } : {}), ...(per ? { per: true as const } : {}) }, host, ...(takes ? { takes: true as const } : {}) };
    yield { ...base, at: [] };
    for (const m of MOVES) if (host === "durable" || m !== "stop") for (let p = 0; p <= b.now.length + b.later.length; p++) yield { ...base, at: [[p, m]] };
  }
}
/** The attempts of a run made no connection, all of them or those from one point on, and then it stops; or it had no word of them, taken or not (`down`: the first attempt of the next run makes none either). The next run does not know which it was, and first has the next message, a send of the same one, or its report */
export function* stopped(most: number): Generator<Run> {
  for (const b of shapes(most)) for (const letter of [undefined, 1, 2]) for (const named of [false, true]) for (const per of named ? [false] : [false, true]) for (const how of ["unsent", "cut", "none"] as const) for (let p = 0; p <= b.now.length + b.later.length; p++)
    for (const then of [["next"], ["again"], ["ends", "report"], ["ends", "op"], ["ends", "next", "report"]] as Move[][]) for (const down of how === "unsent" ? [false, true] : [false])
      if (letter ? named || !then.includes("op") : then.length === 1) yield { shape: { ...b, ...(letter ? { letter } : {}), ...(per ? { per: true as const } : {}) }, host: "durable", ...(named ? { named: true as const } : {}), at: [[p, how], ...(["stop", ...(down ? [how] : []), ...then] as Move[]).map((m): [number, Move] => [p + 1, m])] };
}
/** The room of the queue (docs/design/f9-redelivery-proof.md 9.4, "The room"): contracts of one or two messages with a `queue` of 1 and of 2 that the checker proves. A word is late, or does not come, while the broker goes on: with the next message, the same one, its report. No step may be refused */
export function* rooms(most: number): Generator<Run> {
  // (the smallest queue that the checker proves with a `dup`, and with a `reorder`: the third delivery comes while the answers of two have no word)
  for (const per of [{}, { per: true as const }]) for (const host of ["durable", "process"] as const) for (const [more, then] of [[{ fault: "dup", queue: 3 }, "again"], [{ fault: "reorder", letter: 1, queue: 2 }, "next"]] as [Partial<Shape>, Move][]) for (const how of ["slow", "none"] as const) {
    const shape: Shape = { now: ["More", "Nack"], later: [], ...more, ...per };
    if (!proved(shape)) throw new Error(`the checker does not prove ${sayShape(shape)}`);
    yield { shape, host, at: [[0, how], [1, then], [1, then], [1, then]] };
  }
  for (const b of shapes(most)) for (const queue of [1, 2]) for (const letter of [1, 2]) for (const more of [{}, { loose: true }, { fault: "dup" }, { fault: "loss" }] as Partial<Shape>[]) for (const per of most > 2 || (letter === 1 && queue === 1) ? [false, true] : [false]) {
    const shape: Shape = { ...b, letter, ...more, ...(per ? { per: true as const } : {}), queue };
    // (a queue that no run fills has nothing to show, and with a fault or no order one size does. With a `loss` the last send may be the one that made no step)
    if (b.now.length + b.later.length < queue || (Object.keys(more).length && (letter > (more.fault === "loss" ? 2 : 1) || queue > 1)) || !proved(shape, most > 2 ? 100_000 : 3_000)) continue;
    for (const host of ["durable", "process"] as const) for (let p = 0; p <= b.now.length + b.later.length; p++) for (const how of most > 2 ? ["slow", "none"] as const : ["slow"] as const) for (const then of [...(letter > 1 ? [["again", "report", "next", "again"], ["again", "next", "again"]] : []), ["next", "again"], ["report", "next", "again"], ...(host === "durable" ? [["report", "stop", "next", "again"]] : [])] as Move[][])
      yield { shape, host, at: [[p, how], ...then.map((m): [number, Move] => [p + 1, m])] };
  }
}
/** one of the larger ones: up to three messages and three moves, with a fault, no order, a contract that takes the job again; `of`: on this contract */
export function draw(rnd: () => number, of?: Shape): Run {
  const int = (n: number) => Math.floor(rnd() * n), pick = <T>(l: readonly T[]): T => l[int(l.length)], b = pick(shapes(3));
  const shape: Shape = { ...b, ...(rnd() < 0.8 ? { letter: 1 + int(3) } : {}), ...(rnd() < 0.25 ? { fault: pick(["dup", "loss"] as const) } : {}), ...(rnd() < 0.25 ? { loose: true as const } : {}), ...(mayTake(b) && rnd() < 0.5 ? { again: true as const } : {}), ...(rnd() < 0.3 ? { per: true as const } : {}) };
  return { shape: of ?? shape, host: pick(["durable", "process"] as const), ...(rnd() < 0.3 ? { named: true as const } : {}), ...(rnd() < 0.5 ? { takes: true as const } : {}), at: Array.from({ length: 1 + int(3) }, (): [number, Move] => [int(5), pick(MOVES)]).sort((x, y) => x[0] - y[0]) };
}
/** the runs next to `r` that are smaller, for one that fails */
export function* smaller(r: Run): Generator<Run> {
  for (let i = 0; i < r.at.length; i++) yield { ...r, at: r.at.filter((_, k) => k !== i) };
  for (const list of ["now", "later"] as const) for (let i = 0; i < r.shape[list].length; i++) { const shape = { ...r.shape, [list]: r.shape[list].filter((_, k) => k !== i) }; if ([...shape.now, ...shape.later].some((x) => x !== "More") && (!shape.again || mayTake(shape))) yield { ...r, shape }; }
  for (const f of ["per", "fault", "loose", "again", "letter"] as const) if (r.shape[f]) { const shape = { ...r.shape }; delete shape[f]; yield { ...r, shape }; }
  for (const f of ["named", "takes"] as const) if (r[f]) { const x = { ...r }; delete x[f]; yield x; }
  for (let i = 0; i < r.at.length; i++) if (r.at[i][0] > 0) yield { ...r, at: r.at.map(([p, m], k): [number, Move] => [k === i ? p - 1 : p, m]) };
}

/** `run` on a component `per` key, whose port has the one conversation that its keyed twin has of the key: it does and says the same. What differs, or null; `of`: what the run itself gave */
const twins = new Map<CrossMod, Map<string, string[]>>();
export async function unlike(mod: CrossMod, run: Run, of: Out, tmp: string): Promise<string | null> {
  const { per, ...shape } = run.shape, k = JSON.stringify({ ...run, shape }), had = twins.get(mod) ?? new Map<string, string[]>();
  twins.set(mod, had);
  // (the ids of messages and units are new in each run, and the words name no key on the port of a `per` component)
  const plain = (l: string[]) => l.map((x) => x.replace(/e:[0-9a-f-]+:/g, "e:"));
  // (a keyed run is kept for its twin)
  if (!per) { had.set(k, plain(of.log)); return null; }
  if (!had.has(k)) had.set(k, plain((await play(mod, { ...run, shape }, tmp)).log));
  const want = had.get(k)!, got = plain(of.log), at = got.findIndex((x, n) => x !== want[n]);
  return at < 0 && got.length === want.length ? null : `${sayRun(run)}: with a key for each conversation it is "${want[at < 0 ? got.length : at] ?? "nothing"}", and per component "${got[at] ?? "nothing"}"`;
}
