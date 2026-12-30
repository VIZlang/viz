// Every small contract of a broker, and every run of it (docs/design/f9-redelivery-proof.md 9.4, "The room"): the runtime beside the model, on programs that the
// checker proves. A contract has the states Ready, where a Job comes, and up to three others, and at most one transition for each of the messages Ack, Nack, Part and
// More, from any of the others to any state (one with none after it is an end). The component answers a job by one of a set of words: each word that the contract allows from the
// job to Ready or to an end, by each transition once at most. The sets are those of one word and of two, and the one of all. With each of `dead_letter 1` and `2`, and the
// least `queue` up to 4 with which the program is proved (`--queues`: each one with which it is).
// The runs are the model's (`enabled` and `step` of src/run/step.ts), so the broker is an honest one by definition: its sends, its takes, its dead letters and the late `Ack`s.
// The settlement of what it took comes at any time after, in any order, or never, and says of an answer to a message that is over that the broker does not know it; the report of a dead letter comes at once, or later until the next message comes (HR8), or never. All orders are visited:
// first with one job, then with two, then with three. A program of many places is left at a number of them; of how many every run was visited is printed, by the number of jobs. Asked at each step:
//   - no step is a violation, and each message that the model takes is taken: at once, or once more has settled (`deferred`), and that only while something is on its way;
//   - a deferral makes no event of the step and sends nothing;
//   - the host is told of no breach.
// Not covered: a program over the limit of places is not visited whole. Each program is a component `per` key with one key and always a `dead_letter`, and has deliveries of the broker only: no
// `dup`, `loss`, `reorder` or `dedup`, no timer, no unit, no message of another port. (The steps that are no delivery, and the faults: broker-room.ts and broker-cross.ts, over fewer programs.)
//   tsx test/broker-small.ts                     (a part, for `npm test`: one of each 120 contracts, and those of `FOUND`)
//   tsx test/broker-small.ts --long [K/N] [--queues]   (all of it, or the K-th of N parts)
//   tsx test/broker-small.ts --mutations         (the runtime with each defect: each must fail)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { domains, load, loadGenerated, semantics } from "../../../test/conformance/harness.js";
import { check, met as columns } from "./search-alone.js";
import type { Action, State } from "../src/run/step.js";
import { type Delivery, type Outbound, Runtime } from "../src/runtime/index.js";
import { type Mutation, eachMutant } from "./mutant.js";


const MSGS = ["Ack", "Nack", "Part", "More"] as const, STATES = ["Ready", "W", "V", "G"] as const;
/** each message's transition: from state 1, 2 or 3 to one of the four; null: the contract does not have the message */
type Edge = [from: number, to: number] | null;
type Shape = Edge[];

/** every contract, one for each set that only other names of states, or of Part and More, tell apart */
function* shapes(): Generator<Shape> {
  const edges: Edge[] = [null];
  for (let from = 1; from < 4; from++) for (let to = 0; to < 4; to++) edges.push([from, to]);
  const seen = new Set<string>();
  for (const ack of edges.slice(1)) for (const nack of edges) for (const part of edges) for (const more of edges) {
    const named = (l: Shape): string | null => {
      // (the states in the order in which the messages lead to them)
      const num = new Map([[0, 0], [1, 1]]), todo = [1];
      for (const s of todo) for (const e of l) if (e && e[0] === s && !num.has(e[1])) { num.set(e[1], num.size); todo.push(e[1]); }
      return l.some((e) => e && !num.has(e[0])) ? null : JSON.stringify(l.map((e) => e && [num.get(e[0]), num.get(e[1])]));
    };
    const a = named([ack, nack, part, more]), b = named([ack, nack, more, part]);
    if (a === null) continue;
    const k = [a, b!].sort()[0];
    if (seen.has(k)) continue;
    seen.add(k);
    yield JSON.parse(k) as Shape;
  }
}
/** the words of a shape: the messages of a way from W to Ready or to an end, each transition once at most */
function words(l: Shape): number[][] {
  const out: number[][] = [], go = (s: number, w: number[]) => {
    const next = l.flatMap((e, m) => (e && e[0] === s ? [m] : []));
    if (w.length && (s === 0 || !next.length)) { out.push(w); return; }
    for (const m of next) if (!w.includes(m)) go(l[m]![1], [...w, m]);
  };
  go(1, []);
  return out;
}
const wordSets = (ws: number[][]): number[][][] => [...ws.map((w) => [w]), ...ws.flatMap((a, k) => ws.slice(k + 1).map((b) => [a, b])), ...(ws.length > 2 ? [ws] : [])];
export interface Small { shape: Shape; set: number[][]; letter: number; queue: number }
const named = (p: Small) => `${p.shape.map((e, m) => e && `${STATES[e[0]]} ! ${MSGS[m]} -> ${STATES[e[1]]}`).filter(Boolean).join("  ")}; ${p.set.map((w) => w.map((m) => MSGS[m]).join(" ")).join(" or ")}; dead_letter ${p.letter}, queue ${p.queue}`;
export function texts({ shape, set, letter, queue }: Small): [string, string] {
  const used = MSGS.filter((_m, k) => shape[k]), ask = set.slice(1).map((_w, k) => `external p${k}(k: K): bool`);
  const say = (w: number[]) => w.map((m) => `send jobs!${MSGS[m]}`).join(" ");
  return [`type K = opaque
contract Deliver { key k: K message Job ${used.map((m) => `message ${m}`).join(" ")} queue ${queue} protocol { initial Ready Ready ? Job -> W ${shape.map((e, m) => (e ? `${STATES[e[0]]} ! ${MSGS[m]} -> ${STATES[e[1]]}` : "")).join(" ")} } }
service S { provides jobs: Deliver ${ask.join(" ")} faults { redeliver on jobs, dead_letter ${letter} on jobs } }`,
  `component C for S per k: K { on jobs?Job { ${set.slice(1).reduceRight((rest, w, k) => `if p${k}(k) { ${say(w)} } else { ${rest} }`, say(set[0]))} } }`];
}

interface Fly { id: string; nth: number }
/** a place of a run. `s`: the model's state; `d`: the runtime's instance; `held`: the message at the broker, `came`: its sends on their way to the component; `co`: what is on its way to the broker;
 *  `owed`: what it took, with no word of it to the runtime, and of these `over`: an `Ack` or a `Nack` of a message that it did not have any more, which it says; `ended`: late `Ack`s whose time ended; `told`: dead letters whose report has not come */
interface Place { s: State; d: string; held?: Fly; came: Fly[]; co: string[]; owed: string[]; over: string[]; ended: string[]; told: Fly[]; jobs: number; sent: number; /** the last action was a settlement */ now?: true; how: How }
type How = [How, string] | null;
const steps = (h: How): string => { const l: string[] = []; for (let x = h; x; x = x[0]) l.unshift(x[1]); return l.join("; "); };
export interface Seen { programs: number; places: number; steps: number; waited: number; /** by the number of jobs: the programs of which every run with so many was visited */ whole: number[] }

/** The place without what only counts the past: the names of messages, the numbers of steps and enqueues, the breaches told, and the jobs that are over and that nothing names any more (an honest broker
 *  says nothing more of them). Two places with the same text have the same runs from there on */
function same({ s, d, held, came, co, owed, over, ended, told, now }: Place): string {
  const text = d === "" ? null : (JSON.parse(d) as Data), names = new Map<string, string>();
  if (text) {
    const b = text.broker, live = new Set([held, ...came, ...told].flatMap((f) => (f ? [f.id] : [])));
    for (const [, x] of [...(b?.kept ?? []), ...(b?.ans ?? []), ...(b?.work ?? [])]) if (x.id !== undefined) live.add(x.id);
    if (b) {
      const since = (x: { e?: number }) => { if (x.e !== undefined) x.e -= b.seq; };
      for (const l of [b.kept, b.ans, b.work]) for (const [, x] of l) since(x);
      for (const l of ["done", "dead"] as const) { b[l] = b[l].filter(([k, x]) => x.q !== undefined || x.w !== undefined || live.has((JSON.parse(k.slice(k.indexOf("|") + 1)) as [string])[0])); for (const [, x] of b[l]) since(x); }
      b.told = [];
      b.at = b.seq = 0;
    }
    for (const [, x] of text.peer) {
      const from = x.n;
      x.n = 0;
      for (const y of x.log) y.n -= from;
      for (const c of [...x.cfg, ...(x.fol ?? [])]) c.p = c.p.map((n) => n - from);
      if (x.w !== undefined) x.w -= from;
      if (x.rd) x.rd.n -= from;
    }
  }
  return JSON.stringify([s, held, came, co, [...owed].sort(), [...over].sort(), ended, told, now, text]).replace(/\b[mj]\d+\b/g, (x) => { if (!names.has(x)) names.set(x, `${x[0]}${names.size}`); return names.get(x)!; });
}
interface Named { id?: string; e?: number; q?: string; w?: unknown }
interface Data { peer: [string, { n: number; w?: number; rd?: { n: number }; log: { n: number }[]; cfg: { p: number[] }[]; fol?: { p: number[] }[] }][]; broker?: { kept: [string, Named][]; ans: [string, Named][]; work: [string, Named][]; done: [string, Named][]; dead: [string, Named][]; told: string[]; at: number; seq: number } }

/** visits every run of the program with one job, then those with two, up to `jobs`, and at most `limit` places; what is wrong, or null */
export async function visit(R: typeof Runtime, p: Small, jobs: number, tmp: string, name: string, seen: Seen, limit = Infinity): Promise<string | null> {
  const pair = load(...texts(p)), sem = semantics(pair, undefined, true), values = domains(pair), gen = await loadGenerated(pair, tmp, name);
  let bits: boolean[] = [];
  const out: Outbound[] = [], told: string[] = [], ask = () => bits.shift() ?? false;
  const rt = new R(gen, { externals: Object.fromEntries([...pair.service.externals.keys()].map((n) => [n, ask])), output: (o: Outbound) => { out.push(o); }, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onViolation: () => {}, onNotice: () => {}, clock: () => 1000 } as ConstructorParameters<typeof Runtime>[1]);
  const inner = rt as unknown as { instances: Map<string, unknown>; importInstance(e: string, d: unknown): void; exportInstance(e: string): unknown };
  const E = "#k", made = new Map<string, unknown>();
  /** what `f` does to the runtime of `at`: its answer, the instance after it, and the numbers of what it sent */
  const on = <T>(at: Place, what: string, f: () => T): { got: T; d: string; ids: string[] } => {
    // (the same word to the same instance has the same answer)
    const key = `${at.sent}|${what}|${at.d}`, was = made.get(key);
    if (was) return was as { got: T; d: string; ids: string[] };
    inner.instances.clear();
    out.length = told.length = 0;
    if (at.d) inner.importInstance(E, JSON.parse(at.d));
    const got = f(), ids = out.map((_o, k) => `m${at.sent + k}`);
    let text = inner.instances.has(E) ? JSON.stringify(inner.exportInstance(E)) : "";
    out.forEach((o, k) => { text = text.replaceAll(JSON.stringify(o.id), JSON.stringify(ids[k])); });
    const x = { got, d: text, ids };
    made.set(key, x);
    return x;
  };
  const first: Place = { s: (sem.initial({ key: E }) as { state: State }).state, d: "", came: [], co: [], owed: [], over: [], ended: [], told: [], jobs: 0, sent: 0, how: null };
  const known = new Set<string>(), start = seen.places;
  // (the places with fewer jobs first, so one that is known was reached with no more of them)
  const all: Place[][] = Array.from({ length: jobs + 1 }, () => []);
  all[0].push(first);
  const wrong = (at: Place, what: string, why: string) => `${named(p)}: ${steps([at.how, what])}: ${why}`;
  for (const [n, todo] of all.entries()) {
   while (todo.length) {
    if (seen.places - start >= limit) { seen.programs++; return null; }
    const at = todo.pop()!, k = same(at);
    if (known.has(k)) continue;
    known.add(k);
    seen.places++;
    const go = (what: string, x: Partial<Place>) => { all[x.jobs ?? at.jobs].push({ ...at, now: undefined, ...x, how: [at.how, what] }); };
    // (a word to the runtime: what the broker took has settled; the report of a dead letter. A settlement changes nothing of the broker's, so it is made right before the next thing that the runtime sees)
    for (const id of at.owed) go(`${id} settles${at.over.includes(id) ? " as unknown" : ""}`, { now: true, owed: at.owed.filter((x) => x !== id), over: at.over.filter((x) => x !== id), d: on(at, `settle ${id} ${at.over.includes(id)}`, () => { rt.settle(E, "jobs", id, at.over.includes(id) ? "unknown" : "taken"); }).d });
    const report = (f: Fly, from: Place, what: string, x: Partial<Place>) => { const { got, d } = on(from, `report ${f.id} ${f.nth}`, () => rt.deadLetter(E, "jobs", "Job", [], { id: f.id, delivery: f.nth } as never)); go(`${what} (${got.outcome})`, { ...x, d }); };
    for (const f of at.told) report(f, at, `the report of ${f.id}`, { told: at.told.filter((x) => x !== f) });
    for (const act of sem.enabled(at.s, values)) {
      if ((act.type === "env_send" && at.jobs === jobs) || (at.now && act.type !== "deliver")) continue;
      // (each answer of the externals, up to as many as the step asks)
      for (const said of act.type === "deliver" ? [...p.set.keys()].map((n) => Array.from({ length: p.set.length - 1 }, (_x, j) => j === n)) : [[]]) {
        const answers = [...said], r = sem.step(at.s, act as Action, () => answers.shift() ?? false);
        seen.steps++;
        if (r.k !== "ok") return wrong(at, JSON.stringify(act), `the model gives ${r.k}, of a program that is proved`);
        const s = r.state;
        if (act.type === "env_send") { const f = { id: `j${at.jobs}`, nth: 1 }; go(`${f.id} is sent`, { s, held: f, came: [...at.came, f], jobs: at.jobs + 1 }); }
        else if (act.type === "redeliver") {
          const f = at.held!;
          if (r.events.some((e) => e.msg === "DeadLetter")) {
            report(f, at, `${f.id} is given up, and reported`, { s, held: undefined });
            go(`${f.id} is given up`, { s, held: undefined, told: [...at.told, f] });
          } else { const f2 = { id: f.id, nth: f.nth + 1 }; go(`${f.id} is sent again`, { s, held: f2, came: [...at.came, f2] }); }
        } else if (act.type === "env_receive") {
          // (a late `Ack` whose time ended is taken after all, or the first on its way)
          const late = act.late_ack === "taken", id = late ? at.ended[0] : at.co[act.index ?? 0];
          const m = late ? undefined : at.s.cv![0][0].co[act.index ?? 0], over = !!m?.g && (m.m === "Ack" || m.m === "Nack");
          go(`the broker takes ${id}`, { s, owed: [...at.owed, id], ...(over ? { over: [...at.over, id] } : {}), ...(late ? { ended: at.ended.slice(1) } : { co: at.co.filter((x) => x !== id) }) });
        } else if (act.type === "lose") {
          // (the time of a late `Ack` ends; nobody is told)
          if (act.queue !== "from_component") return wrong(at, JSON.stringify(act), "a fault that this search does not have");
          const id = at.co[act.index];
          go(`the time of ${id} ends`, { s, co: at.co.filter((x) => x !== id), ended: [...at.ended, id] });
        } else if (act.type === "deliver") {
          const f = at.came[act.index ?? 0], word = `${f.id}#${f.nth} comes, for ${p.set[said.indexOf(true) < 0 ? 0 : said.indexOf(true) + 1].map((m) => MSGS[m]).join(" ")}`;
          const { got, d, ids } = on(at, `${f.id} ${f.nth} ${said}`, () => { bits = [...said]; return rt.receive(E, "jobs", "Job", [], { id: f.id, delivery: f.nth } as never) as Delivery; });
          const answer = got.violation ? `violation ${got.violation.kind}` : `${got.outcome}${got.reason ? ` ${got.reason}` : ""}`;
          if (told.length) return wrong(at, word, `the host is told ${told.join(" | ")}`);
          if (got.outcome === "deferred") {
            seen.waited++;
            if (got.events.length || ids.length) return wrong(at, word, `it is ${answer}, and the step is made`);
            if (!at.owed.length && !at.co.length && !at.ended.length) return wrong(at, word, `it is ${answer}, and nothing is on its way`);
            go(`${word}: ${answer}`, { d });
          } else if (got.outcome === "ignored" && f.nth > 1) {
            // (L4: the `Ack` crossed it; the run of the model is the one in which it is still on its way)
            continue;
          } else if (got.outcome !== "received") return wrong(at, word, `it is ${answer}`);
          else go(word, { s, d, told: [], came: at.came.filter((x) => x !== f), co: [...at.co, ...ids], sent: at.sent + ids.length });
        } else return wrong(at, JSON.stringify(act), "an action that this search does not know");
      }
    }
  }
   if (n) seen.whole[n] = (seen.whole[n] ?? 0) + 1;
  }
  seen.programs++;
  return null;
}
/** the programs that the checker proves, of the contracts that `pick` takes by their number; `all`: with each queue, and not only the least */
export function* programs(pick: (n: number) => boolean, all: boolean, tried = { n: 0, contracts: 0 }): Generator<Small> {
  let n = 0;
  for (const shape of shapes()) {
    if (!pick(n++)) continue;
    tried.contracts++;
    for (const set of wordSets(words(shape))) for (const letter of [1, 2]) for (let queue = 1; queue <= 4; queue++) {
      const p = { shape, set, letter, queue };
      tried.n++;
      if (check(...texts(p), { maxStates: 20_000 }).result !== "proved") continue;
      yield p;
      if (!all) break;
    }
  }
}

/** the contracts of the faults that were found, each with the words of its component */
const FOUND: Small[] = [
  // (after a dead letter the place "at the start" is kept, from where nothing was passed: a queue was counted full that no run of the model has full)
  { shape: [[2, 3], [2, 0], [1, 2], [3, 0]], set: [[2, 0, 3], [2, 1]], letter: 1, queue: 3 },
];
const MUTATIONS: Mutation[] = [
  { name: "a step with no room on a port in order is refused while something is on its way", file: "runtime/index.ts" as Mutation["file"], from: "if (!this.redelivers(j)) return false;", to: "if (!this.redelivers(j) || this.showsRoom(j)) return false;" },
  { name: "a step with no room is refused while less than a queue is on its way", file: "runtime/index.ts" as Mutation["file"], from: "? now.cut.length : 0) - passed(j, k) > 0;", to: "? now.cut.length : 0) - passed(j, k) > this.sem.ports[j].contract.queue - 1;" },
];
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2), long = argv.includes("--long"), part = argv.find((x) => /^[1-9]\d*\/[1-9]\d*$/.test(x))?.split("/").map(Number) ?? [1, 1];
  if (argv.some((x) => !["--long", "--queues", "--mutations"].includes(x) && !/^\d+\/\d+$/.test(x)) || part[0] > part[1]) { console.error("usage: tsx test/broker-small.ts [--long [K/N] [--queues] | --mutations]"); process.exit(2); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-small-")), began = Date.now();
  let failures = 0, made = 0;
  try {
    const none = (): Seen => ({ programs: 0, places: 0, steps: 0, waited: 0, whole: [] });
    if (argv.includes("--mutations")) await eachMutant(MUTATIONS, async (m, _c, from) => {
      const R = ((await from("runtime/index.ts")) as { Runtime: typeof Runtime }).Runtime;
      let why: string | null = null;
      for (const p of FOUND) why ??= await visit(R, p, 3, tmp, `m${made++}`, none());
      if (!why) failures++;
      console.log(`  ${why ? "ok  " : "FAIL"} mutation "${m.name}": ${why?.slice(-200) ?? "every run passes"}`);
    }, false, false);
    else {
      const seen = none(), tried = { n: 0, contracts: 0 };
      const play = async (p: Small) => {
        const why = await visit(Runtime, p, 3, tmp, `p${made++}`, seen, long ? 20_000 : 1_500);
        if (why && ++failures <= 10) console.log(`  FAIL ${why}`);
      };
      for (const p of FOUND) { if (check(...texts(p)).result !== "proved") throw new Error(`${named(p)}: the checker does not prove it`); if (!long) { const why = await visit(Runtime, p, 3, tmp, `p${made++}`, seen); if (why) { failures++; console.log(`  FAIL ${why}`); } } }
      for (const p of programs((n) => (long ? n % part[1] === part[0] - 1 : n % 120 === 7), argv.includes("--queues"), tried)) await play(p);
      if (seen.programs < 20 || !seen.waited) { failures++; console.log("  FAIL the search is empty"); }
      console.log(`${tried.contracts} contracts${long && part[1] > 1 ? ` (part ${part.join(" of ")})` : ""}, ${seen.programs} programs that the checker proves, ${seen.places} places, ${seen.steps} actions of the model, ${seen.waited} deliveries that waited; every run was visited with ${[1, 2, 3].map((j) => `${j} job${j > 1 ? "s" : ""} of ${seen.whole[j] ?? 0}`).join(", with ")} programs (${Math.round((Date.now() - began) / 1000)} s)`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(failures ? `\n${failures} FAILED` : argv.includes("--mutations") ? "\neach mutation fails" : "\nno step of a program that is proved is refused");
  console.log(`  what viz check says of these programs: proved ${columns.proved}, inconclusive with limit.broker_client_side ${columns.notProved.size}`);
  process.exit(failures ? 1 : 0);
}
