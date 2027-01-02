// The answers to one message of a broker (docs/design/f9-redelivery-proof.md, 9.4), over every case within bounds:
//   1. L5's rule, as its text says it, against every broker that keeps its own rules: what the settlements show, and what they cannot;
//   2. the runtime against that rule, after each settlement and each delivery of the same histories;
//   3. the breach `answer_in_time` against the checker: it is told exactly where a proof excludes the dead letter.
//   4. the dead letter that a next message shows (9.4, L3) against every run of the model: it is made only where each of them has it.
//   6. a message that the broker gave up and that an operator sends again under its id, before its report: where no step is made of the new enqueue, the host is told (9.6).
//   tsx test/broker-answers.ts [--long]           --long: greater bounds, some minutes
//   tsx test/broker-answers.ts --mutations [name]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { check, met as columns } from "./search-alone.js";
import { type Outbound, Runtime } from "../src/runtime/index.js";
import { eachMutant, type Mutation } from "./mutant.js";


const LONG = process.argv.includes("--long"), at = process.argv.indexOf("--mutations"), MUTATE = at > 0, ONLY = MUTATE ? process.argv[at + 1] : undefined;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-answers-"));
let failures = 0;
const line = (ok: boolean, text: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${text}`); };

// ---- 1. the rule and its worlds

type How = "taken" | "lost" | "unknown";
/** what is known of the message: its `Ack` was taken; it had an `Ack` that may have counted; only its dead letter is left; or nothing yet */
type End = "ack" | "presumed" | "dead" | null;
/** an answer as the runtime knows it: to the delivery `d`, and how it settled */
interface Said { ack: boolean; d: number; how?: How }
interface Case { N: number; most: number; ordered: boolean }
/** a part of the rule left out or changed, to show that the cases need it */
type Without = "1" | "2" | "the condition of 2" | "3" | "4" | "the mark" | "the condition of the mark";

/** L5, as the text has it: `k` settled last */
function rule(c: Case, said: readonly Said[], k: number, without?: Without): End {
  const ends = (x: Said) => x.ack || x.d >= c.N, now = said[k];
  if (now.how === "taken" && without === "4" && c.ordered) { const first = said.slice(0, k + 1).find((x) => ends(x) && (x.how === undefined || x === now)); if (first) return first.ack ? "ack" : "dead"; }
  if (now.how === "taken" && !(without === "1" && now.ack && said.some((x) => !x.ack && x.how === undefined))) return now.ack ? "ack" : ends(now) ? "dead" : null;
  const left = said.filter((x) => ends(x) && x.how !== "lost" && x.how !== "taken"), open = (x: Said) => x.how === undefined;
  if (without === "2" && now.ack && now.how === "unknown") return "presumed";
  if (without !== "the condition of 2" && left.some((x, n) => x.ack && !open(x) && !(c.ordered ? left.slice(0, n) : left).some((y) => !y.ack))) return "presumed";
  if (!left.length) return null;
  if (c.ordered || without === "3") return open(left[0]) ? null : left[0].ack ? "presumed" : "dead";
  return left.some(open) ? null : left.some((x) => x.ack) ? "presumed" : "dead";
}
/** the same for a `Nack` before the last that the broker does not know, which settled last: the `Ack`s that can be why. While one of them has not settled, a further delivery does not run */
const whys = (c: Case, said: readonly Said[], k: number, was: number[] | null): number[] | null => (said[k].ack || said[k].d >= c.N || said[k].how !== "unknown" ? was
  : said.flatMap((x, j) => (x.ack && x.how === undefined && (!c.ordered || (j < k && !said.slice(j).some((y) => y.how === "lost" || (!y.ack && y.how === "taken")))) && (was?.includes(j) ?? true) ? [j] : [])));
const isOut = (c: Case, s: { why: number[] | null; said: readonly Said[] }, without?: Without): boolean => without !== "the mark" && !!s.why && (without === "the condition of the mark" || s.why.some((k) => s.said[k].how === undefined && !(c.ordered && s.said.slice(k).some((y) => y.how === "lost" || (!y.ack && y.how === "taken")))));

/** the broker as it is: `end`, how the message ended there; `n`, its sends, and those still to arrive; what it did with each answer (none: on its way; "-": and the runtime was told) */
interface World { end: "" | "acked" | "dead"; n: number; road: number[]; did: (How | "-" | null)[] }
interface Step { ev: { is: "D"; d: number } | { is: "say"; ack: boolean } | { is: "settle"; k: number; how: How }; end: End; ignored?: boolean }
interface Seen { v: End; why: number[] | null; last: number; said: Said[]; worlds: Map<string, World>; path: Step[] }
const key = (w: World) => JSON.stringify(w);
/** every state that the broker can reach from these with no word to the runtime. It sends again when it likes, gives the message up after the last send, takes or refuses an answer, and its reply to one that it took can be lost: the
 *  next try finds nothing */
function closed(c: Case, ws: Map<string, World>): Map<string, World> {
  const todo = [...ws.values()], add = (w: World) => { const k = key(w); if (!ws.has(k)) { ws.set(k, w); todo.push(w); } };
  for (let w = todo.pop(); w; w = todo.pop()) {
    const from = w;
    if (!w.end) add(w.n < c.N ? { ...w, n: w.n + 1, road: [...w.road, w.n + 1] } : { ...w, end: "dead" });
    for (let k = 0; k < w.did.length; k++) if (w.did[k] === null) {
      const did = (how: How, end = from.end) => add({ ...from, end, did: from.did.map((x, j) => (j === k ? how : x)) }), a = answerOf.get(ws)![k];
      if (w.end) did("unknown");
      else {
        did("lost");
        const end = a.ack ? "acked" : a.d >= c.N ? "dead" : "";
        did("taken", end);
        if (end) did("unknown", end);
      }
      if (c.ordered) break;
    }
  }
  return ws;
}
/** an `Ack` was sent after an answer had settled as not known */
const after = (p: readonly Step[]): boolean => { const k = p.findIndex(({ ev }) => ev.is === "settle" && ev.how === "unknown"); return k >= 0 && p.slice(k).some(({ ev }) => ev.is === "say" && ev.ack); };
/** the answers that a set of worlds is about */
const answerOf = new WeakMap<Map<string, World>, Said[]>();

interface Told { histories: number; worlds: number; wrong: Map<string, [number, string]>; missed: number; paths: Step[][] }
const shown = (p: readonly Step[]): string => { const said: string[] = []; let d = 0; return p.map(({ ev }) => (ev.is === "D" ? `delivery ${d = ev.d}` : ev.is === "say" ? (said.push(`${ev.ack ? "Ack" : "Nack"} of ${d}`), said.at(-1)) : `the ${ev.k + 1}. answer settles as ${ev.how}`)).join(", "); };
function histories(c: Case, without?: Without): Told {
  const got: Told = { histories: 0, worlds: 0, wrong: new Map(), missed: 0, paths: [] };
  const wrong = (what: string, s: Seen) => { const x = got.wrong.get(what); if (x) x[0]++; else got.wrong.set(what, [1, shown(s.path)]); };
  const begin = (said: Said[], ws: Iterable<World>): Map<string, World> => { const m = new Map([...ws].map((w) => [key(w), w])); answerOf.set(m, said); return closed(c, m); };
  let front: Seen[] = [{ v: null, why: null, last: 0, said: [], worlds: begin([], [{ end: "", n: 1, road: [1], did: [] }]), path: [] }];
  while (front.length) {
    const next: Seen[] = [];
    for (const s of front) {
      got.histories++;
      got.worlds += s.worlds.size;
      const ws = [...s.worlds.values()], out = isOut(c, s, without), every = (end: World["end"]) => ws.every((w) => w.end === end), step = s.path.at(-1), low = s.said.some((x) => !x.ack && x.d < c.N && x.how === "unknown");
      if (s.v === "dead" && !every("dead")) wrong("a false dead letter", s);
      if (s.v === "ack" && !every("acked")) wrong("over with its Ack, and it is not", s);
      if (s.v === "presumed" && ws.some((w) => !w.end)) wrong("over, and the broker may still have it", s);
      if (s.v === "presumed" && step?.ev.is === "settle" && every("dead")) {
        // (what L5 names: a `Nack` before the last that is not known, of which it takes no word of the end; and, with no order, an `Ack` that was sent after another answer had settled as not known)
        if (low || (!c.ordered && after(s.path))) got.missed++; else wrong("a dead letter is missed that the settlements show", s);
      }
      if (!s.v && !low && s.said.length && s.said.every((x) => x.how) && ws.every((w) => w.end)) wrong("all have settled and it is over, and the rule does not say so", s);
      if (step?.ev.is === "D" && step.ignored && !(ws.every((w) => w.end) && ws.some((w) => w.end === "acked"))) wrong("a delivery does not run, though no Ack can have ended the message", s);
      if (step?.ev.is === "D" && !step.ignored && ws.every((w) => w.end) && ws.some((w) => w.end === "acked")) wrong("a delivery runs, though the message is over and may have had its Ack", s);
      const was = next.length;
      const go = (ev: Step["ev"], said: Said[], move: (w: World) => World | null, more: Partial<Seen>, ignored?: boolean) => {
        const to = ws.flatMap((w) => move(w) ?? []);
        if (to.length) next.push({ ...s, ...more, said, worlds: begin(said, to), path: [...s.path, { ev, end: more.v === undefined ? s.v : more.v, ...(ignored ? { ignored } : {}) }] });
      };
      if (!s.v) {
        const d = s.last + 1;
        if (d <= c.N) go({ is: "D", d }, s.said, (w) => (w.road[0] === d ? { ...w, road: w.road.slice(1) } : null), out ? {} : { last: d }, out);
        // (one that did not run may be the last, so no later one is asked for)
        if (s.last && s.said.length < c.most) for (const ack of [true, false]) go({ is: "say", ack }, [...s.said, { ack, d: s.last }], (w) => ({ ...w, did: [...w.did, null] }), {});
      }
      if (!s.v || s.v === "presumed") s.said.forEach((x, k) => {
        if (!x.how) for (const how of ["taken", "lost", "unknown"] as const) {
          const said = s.said.map((y, j) => (j === k ? { ...y, how } : y));
          go({ is: "settle", k, how }, said, (w) => (w.did[k] === how ? { ...w, did: w.did.map((y, j) => (j === k ? "-" : y)) } : null), { v: s.v ?? rule(c, said, k, without), why: whys(c, said, k, s.why) });
        }
      });
      if (next.length === was) got.paths.push(s.path);
    }
    front = next;
  }
  return got;
}

const CASES: Case[] = [[1, 3], [2, 2], [3, 1], ...(LONG ? [[1, 4], [2, 3], [3, 2], [3, 3]] : [])].flatMap(([N, most]) => [true, false].filter((ordered) => ordered || most < 4).map((ordered) => ({ N, most, ordered })));
const named = (c: Case) => `dead_letter ${c.N}, up to ${c.most} answers, ${c.ordered ? "in order" : "with no order"}`;

// ---- 2. the runtime

const answersSvc = (c: Case) => `type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 9 ${c.ordered ? "" : "order none"}  protocol { initial I  I ? Job -> W  W ! Ack -> V  W ! Nack -> V  V ! Ack -> V  V ! Nack -> V  V ? Job -> W } }
contract Say { key m: K  message A  message N  queue 9  protocol { initial S  S ? A -> S  S ? N -> S } }
service S { provides jobs: Deliver max 2  provides say: Say max 2  faults { redeliver on jobs, dead_letter ${c.N} on jobs, loss any on jobs } }`;
const ANSWERS = "component C for S { on jobs[m]?Job { } on say[m]?A { send jobs[m]!Ack } on say[m]?N { send jobs[m]!Nack } }";
const made = new Map<string, never>();
async function generated(svc: string, comp: string): Promise<never> {
  const k = svc + comp;
  if (!made.has(k)) made.set(k, await loadGenerated(load(svc, comp), tmp, `p${made.size}`) as never);
  return made.get(k)!;
}
/** what is wrong with the runtime on the histories `paths`, after each step and at the next message of the key */
async function follows(R: typeof Runtime, c: Case, paths: readonly Step[][], n: { paths: number; steps: number }): Promise<string | null> {
  const out: Outbound[] = [], rt = new R(await generated(answersSvc(c), ANSWERS), { output: (o: Outbound) => { if (o.port === "jobs") out.push(o); else rt.settle(o.entity, o.port, o.ref ?? o.id); }, onBreach: () => {}, onNotice: () => {}, clock: () => 1000, schedule: () => {} } as never);
  // (the component turns a delivery down while it owes an answer to the one before: the histories in which it does not)
  const turned = (p: readonly Step[]): boolean => { let owes = false; for (const { ev, ignored } of p) if (ev.is === "say") owes = false; else if (ev.is === "D" && !ignored) { if (owes) return true; owes = true; } return false; };
  for (const [i, p] of paths.entries()) if (!turned(p)) {
    n.paths++;
    const e = `e${i}`, send = (id: string, delivery: number) => rt.receive(e, "jobs", "Job", [], { id, key: "#k", delivery });
    out.length = 0;
    let end: End = null;
    for (const [j, { ev, end: want, ignored }] of p.entries()) {
      n.steps++;
      const so = (what: string) => `${named(c)}: ${shown(p.slice(0, j + 1))}: ${what}`;
      if (ev.is === "D") { const g = send("j", ev.d).outcome; if (g !== (ignored ? "ignored" : "received")) return so(`the delivery is ${g}`); }
      else if (ev.is === "say") { rt.receive(e, "say", ev.ack ? "A" : "N", [], { key: "#k" }); }
      else rt.settle(e, "jobs", out[ev.k].id, ev.how);
      end = want;
      const d = rt.exportInstance(e)!, kept = d.broker!.kept.some(([, x]) => x.id === "j"), conv = [...d.state.cv![0], ...d.broker!.rest.map(([, x]) => x)].find((x) => x.rd);
      const got: End = kept ? ((conv?.nk ?? 0) > c.N ? "dead" : null) : d.broker!.done.length ? "ack" : "presumed";
      if (got !== end) return so(`${got ?? "open"}, and not ${end ?? "open"}`);
    }
    if (end === "dead") { const g = send("j2", 1); if (!g.inferred) return `${named(c)}: ${shown(p)}: the next message shows no dead letter (${g.outcome} ${g.reason ?? ""})`; }
  }
  return null;
}

// ---- 3. answer_in_time

/** what the component sends in the step of a delivery, and in a later one before the next delivery: "A" an `Ack`, "N" a `Nack` */
type Row = [now: string, later: string];
const lateSvc = (N: number, order: string) => `type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 9 ${order}  protocol { initial I  I ? Job -> W  W ! Ack -> V  W ! Nack -> V  V ! Ack -> V  V ! Nack -> V  V ? Job -> W } }
contract Go { key m: K  message Go  queue 1  protocol { initial S  S ? Go -> S } }
service S { provides jobs: Deliver max 2  provides adm: Go max 1  faults { redeliver on jobs, dead_letter ${N} on jobs }  property p: never jobs~DeadLetter }`;
const sends = (r: string) => [...r].map((x) => `send jobs[m]!${x === "A" ? "Ack" : "Nack"}`).join(" ");
// (the first message's deliveries have the rows, and every later one an `Ack` in its step: only the first can be given up)
const lateComp = (N: number, rows: readonly Row[]) => `component C for S { var n: int[0..${N + 1}] = 0  var s: int[0..${N + 1}] = 0  var h: set K max 1
  on jobs[m]?Job { if n == 0 { add m to h } ${rows.map(([a], i) => `if n == ${i} { n = ${i + 1} ${sends(a)} } else { `).join("")} n = ${N + 1} send jobs[m]!Ack ${rows.map(() => "}").join(" ")} }
  on adm[m]?Go { if m in h { ${rows.map(([, b], i) => `if n == ${i + 1} and s < ${i + 1} { s = ${i + 1} ${sends(b)} }`).join(" ")} } } }`;
const verdicts = new Map<string, "dies" | "never">();
/** whether some run of the model has the dead letter */
function dies(N: number, order: string, rows: readonly Row[]): boolean {
  const k = JSON.stringify([N, order, rows]);
  if (!verdicts.has(k)) {
    const r = check(lateSvc(N, order), lateComp(N, rows)) as { result: string; kind?: string };
    if (r.result !== "proved" && r.kind !== "property") throw new Error(`${k}: ${JSON.stringify(r).slice(0, 300)}`);
    verdicts.set(k, r.result === "proved" ? "never" : "dies");
  }
  return verdicts.get(k) === "dies";
}
function rowsOf(N: number, later: boolean): Row[][] {
  const each = ["A", "N", "AN", "NA", ...(later ? [""] : [])].flatMap((a) => (later ? ["", "A", "N"] : [""]).map((b): Row => [a, b])).filter(([a, b]) => a || b);
  let all: Row[][] = [[]];
  for (let i = 0; i < N; i++) all = all.flatMap((x) => each.map((r) => [...x, r]));
  return all;
}
const LATE: [N: number, later: boolean][] = [[1, true], [2, false], ...(LONG ? [[2, true], [3, false]] as [number, boolean][] : [])];
async function inTime(R: typeof Runtime, N: number, later: boolean, n: { told: number; silent: number; open: number }): Promise<string | null> {
  for (const order of ["", "order none"]) for (const rows of rowsOf(N, later)) {
    const breaches: string[] = [], rt = new R(await generated(lateSvc(N, order), lateComp(N, rows)), { output: () => {}, onBreach: (_e: string, b: string[]) => { breaches.push(...b); }, onNotice: () => {}, onViolation: () => {}, clock: () => 1, schedule: () => {} } as never);
    const got: string[] = [];
    for (let d = 1; d <= N; d++) { got.push(rt.receive("e", "jobs", "Job", [], { id: "j", key: "#k", delivery: d }).outcome); if (rows[d - 1][1]) got.push(rt.receive("e", "adm", "Go", [], { key: "#k" }).outcome); }
    got.push(rt.deadLetter("e", "jobs", "Job", [], { id: "j", key: "#k" }).outcome);
    const so = `dead_letter ${N}${order && ", with no order"}, the answers ${rows.map(([a, b], i) => `of ${i + 1}: ${a || "none"}${b && `, later ${b}`}`).join("; ")}`;
    if (got.pop() !== "dead_letter" || got.some((x) => x !== "received")) return `${so}: ${got.join()}`;
    const told = breaches.some((b) => b.startsWith("answer_in_time: the broker gave"));
    // (and at a delivery that comes after one whose step sent its `Ack`: no run of the model has that delivery, whatever else the component sent. Once)
    const early = rows.findIndex(([a]) => a.includes("A")), again = breaches.filter((b) => b.startsWith("answer_in_time: the broker sent"));
    if (again.length !== (early >= 0 && early < N - 1 ? 1 : 0) || (again.length && !again[0].includes(`delivery ${early + 2})`))) return `${so}: at the deliveries the host is told ${again.join(" | ") || "nothing"}`;
    if (!dies(N, order, rows)) { n.told++; if (!told) return `${so}: a proof excludes the dead letter, and nothing is told`; continue; }
    // (a later answer need not come, and with two deliveries it can be of another message: the checker's run has this one's events for certain only with one delivery, and none without that answer)
    if ((N > 1 && later) || rows.some((r, i) => r[1] && (!r[0] || dies(N, order, rows.map((x, j): Row => (j === i ? [x[0], ""] : x)))))) { n.open++; continue; }
    n.silent++;
    if (told) return `${so}: the model has the dead letter, and the breach is told`;
  }
  return null;
}

// ---- 4. the dead letter that the next message shows

/** the protocols: `R` takes a Job, `W` is at work, and where the `Ack` leads */
const SHOWS: [name: string, lines: string, faults?: string, order?: string][] = [
  ["nothing comes after the Ack until the component sends more", "W ! Ack -> F  F ! More -> H  H ? Fin -> E  E ! Ack -> R"],
  ["another message comes after the Ack", "W ! Ack -> F  F ? Fin -> E  E ! Ack -> R"],
  ["the Ack leads to the start", "W ! Ack -> R  R ? Fin -> E  E ! Ack -> R"],
  ["a message after the Ack leads to where a Job can come", "W ! Ack -> F  F ! More -> H  H ? Job -> W  F ? Fin -> E  E ! Ack -> R"],
  ["a message after the Ack leads to the start", "W ! Ack -> F  F ! More -> R  F ? Fin -> E  E ! Ack -> R"],
  ["a message after the Ack that changes nothing", "W ! Ack -> F  F ! More -> F  F ? Fin -> E  E ! Ack -> R"],
  ["a message before the Ack, and the broker may not take the Ack where it is", "W ! More -> X  X ! Ack -> F  F ? Fin -> E  E ! Ack -> R"],
  ["a second Ack", "W ! Ack -> F  F ! Ack -> F  F ? Fin -> E  E ! Ack -> R"],
  ["two messages of the broker after the Ack", "W ! Ack -> F  F ? Fin -> E  E ! Ack -> G  G ! More -> F  G ? Fin -> Y  Y ! Ack -> R"],
  ["a loss", "W ! Ack -> F  F ! More -> H  H ? Job -> W  F ? Fin -> E  E ! Ack -> R", ", loss 1 on jobs"],
  ["a copy", "W ! Ack -> F  F ? Fin -> E  E ! Ack -> R", ", dup 1 on jobs"],
  ["no order", "W ! Ack -> F  F ! More -> H  H ? Job -> W  F ? Fin -> E  E ! Ack -> R", "", "order none"],
];
const SAYS = ["Ack", "Nack", "More"];
const showsSvc = ([, lines, faults, order]: (typeof SHOWS)[number], N: number, loss = "") => `type K = opaque
contract Deliver { key m: K  message Job  message Fin  message Ack  message Nack  message More  queue 9 ${order ?? ""}  protocol { initial R  R ? Job -> W  W ! Nack -> R  ${lines}${lines.includes("More") ? "" : "  W ! More -> W"} } }
contract Adm { ${SAYS.map((x) => `message T${x}(m: K)`).join("  ")}  queue 1  protocol { initial I  ${SAYS.map((x) => `I ? T${x} -> I`).join("  ")} } }
service S { provides jobs: Deliver max 2  provides adm: Adm  external up(): bool  faults { redeliver on jobs, dead_letter ${N} on jobs${faults ?? ""}${loss} } }`;
const showsComp = (now: string) => `component C for S { var a: bool = false  on jobs[m]?Job { a = up() ${now} } on jobs[m]?Fin { a = up() } ${SAYS.map((x) => `on adm?T${x}(m) { send jobs[m]!${x} }`).join(" ")} }`;
/** `odd`: the dead letters of histories that no broker of the model has, by the reason */
type Shown = { inferred: number; shown: number; not: number; example: string; odd: Map<string, number> };
/** every history of one message, its answers, each of which settles as unknown or not at all, what else the component says, which settles as taken or not at all, and more messages and sends of the broker, whose step is made or fails; and then each
 *  next message. The brokers are those of the model. One of a send whose step fails has it lost there, and what follows is a run: it sends the message again, or gives it up */
async function shows(R: typeof Runtime, p: (typeof SHOWS)[number], N: number, now: string, most: number, n: Shown): Promise<string | null> {
  const gen = await generated(showsSvc(p, N), showsComp(now)), rules = new Map([...`R ? Job -> W  W ! Nack -> R  ${p[1]}${p[1].includes("More") ? "" : "  W ! More -> W"}`.matchAll(/(\w) ([?!]) (\w+) -> (\w)/g)].map(([, a, d, m, b]) => [a + d + m, b]));
  const lossy = !!p[2]?.includes("loss"), wide = await generated(showsSvc([p[0], p[1], p[2]?.replace(/, loss \d+ on jobs/, ""), p[3]], N, ", loss any on jobs"), showsComp(now));
  /** `over`: the messages that the broker gave up, by their numbers */
  type At = { s: never; over: number[]; sends: number };
  /** what one move makes of the brokers `ws` of the set `j` */
  type Moved = (ws: At[], j: number) => At[];
  type Move = { is: "say"; m: string } | { is: "settle"; k: number } | { is: "again"; fails?: true } | { is: "next"; m: string; fails?: true };
  const word = (m: Move) => (m.is === "say" ? m.m : m.is === "settle" ? `message ${m.k + 1} settles` : `${m.is === "again" ? "it comes again" : `a ${m.m} comes`}${m.fails ? ", and its step fails" : ""}`);
  let up = true;
  const host = (out: Outbound[], told: string[]) => ({ externals: { up: () => { if (!up) throw new Error("down"); return true; } }, output: (o: Outbound) => { if (o.port === "jobs") out.push(o); }, onBreach: () => {}, onNotice: (x: string) => told.push(x), onViolation: () => {}, clock: () => 1000, schedule: () => {} } as never);
  type Sem = { initial(): { state: never }; enabled(s: never, f: () => string[]): { type: string; port: string; msg?: string; queue?: string; index?: number }[]; step(s: never, a: unknown, ext?: () => boolean): { k: string; state: never; events: { dir: string; msg: string }[]; outcome?: string } };
  // (the first set: the brokers of the port. With no `loss` that is those whose sends come, some of whose steps fail, which needs the budget. The second: those that lose more, looked at where the first has none)
  const semOf = (g: never) => new R(g, host([], [])).sem as unknown as Sem, sems = [semOf(lossy ? gen : wide), semOf(wide)];
  const conv = (x: At) => (x.s as { cv: { rd?: unknown; nk?: number; ci: { m: string; d?: 1 }[]; co: { l?: 1 }[] }[][] }).cv[0][0];
  const all = (j: number, from: At[], limit: number): At[] => {
    const sem = sems[j];
    const got = new Map(from.map((x) => [JSON.stringify(x), x])), open = [...from];
    for (let x = open.pop(); x; x = open.pop()) for (const a of sem.enabled(x.s, () => ["#k"])) {
      if (a.port !== "jobs" || !["env_send", "env_receive", "lose", "dup", "resend", "redeliver"].includes(a.type) || (a.type === "env_send" && x.sends >= limit)) continue;
      if (a.type === "lose" && !lossy && !(j && a.queue === "to_component") && !(a.queue === "from_component" && conv(x).co[a.index!].l)) continue;
      const r = sem.step(x.s, a);
      if (r.k !== "ok") continue;
      const y: At = { s: r.state, over: r.events.some((e) => e.msg === "DeadLetter") && !x.over.includes(x.sends) ? [...x.over, x.sends] : x.over, sends: x.sends + (a.type === "env_send" ? 1 : 0) }, k = JSON.stringify(y);
      if (!got.has(k)) { got.set(k, y); open.push(y); }
    }
    return [...got.values()];
  };
  /** the brokers of `ws` whose send `nth` of message `sends` comes, once its step is made with `outcome`, or fails (null) */
  const comes = (m: string, sends: number, nth: number, outcome: string | null): Moved => (ws, j) => all(j, ws, sends).flatMap((x): At[] => {
    const sem = sems[j], c = conv(x), head = c?.ci[0];
    if (x.sends !== sends || !head || head.m !== m || !!head.d !== nth > 1 || c.nk !== nth) return [];
    const r = sem.step(x.s, outcome === null ? { type: "lose", port: "jobs", key: "#k", queue: "to_component", index: 0 } : { type: "deliver", port: "jobs", key: "#k" }, () => true);
    return r.k === "ok" && (outcome === null || (r.outcome ?? "received") === outcome) ? [{ ...x, s: r.state }] : [];
  });
  /** the brokers after the moves `path`. (A settlement moves none of them, so many histories have the same ones) */
  const known = new Map<string, At[]>(), after = (path: string, f: () => At[]): At[] => { let x = known.get(path); if (!x) known.set(path, (x = f())); return x; };
  /** whether a send may be missing that the runtime cannot count yet, before the next message: the last one was `presumed`, or, with a `loss`, one before it */
  const unknowable = (d: ReturnType<Runtime["exportInstance"]>): boolean => !d?.broker?.kept.length || (lossy && d.broker.dead.some(([, x]) => x.how === "presumed"));
  const start = sems.map((sem): At[] => [{ s: sem.initial().state, over: [], sends: 0 }]);
  // (a runtime is slow to make, so each has an instance for each of some hundred histories)
  const fresh = (out: Outbound[], told: string[]) => { let n = 0, rt: Runtime; return () => { if (n++ % 500 === 0) rt = new R(gen, host(out, told)); out.length = told.length = 0; return [rt, `e${n}`] as const; }; };
  const out: Outbound[] = [], told: string[] = [], one = fresh(out, told), other = fresh([], []);
  for (let todo: Move[][] = [[]]; todo.length;) {
    const moves = todo.pop()!, shown = new Set<number>(), [rt, e] = one();
    const did: Moved[] = [];
    let ws = start[0], path = "", sent = 0, held = 0, nth = 0, last = "Job", state = "R", skip = false, wrong: string | null = null;
    const so = (then: string) => `${p[0]}, dead_letter ${N}, ${now ? "the Ack in the step; " : ""}${[...moves.map(word), then].join(", ")}`;
    /** what a dead letter of the message `held` says, against the brokers `runs`; `m`: the message that showed it */
    const judged = (runs: At[], more: () => At[], m: string, then: string, unseen: boolean): string | null => {
      n.inferred++;
      if (shown.has(held)) return `${so(then)}: a second dead letter of one message`;
      if (runs.some((x) => !x.over.includes(held))) return `${so(then)}: the runtime makes a dead letter, and a run of the model has none`;
      if (runs.length) return null;
      // (no broker of the model comes here. It is no failure in two ways: the broker breaks its contract, since none that ended the message sends `m`, and the message is over all the same; or, of a message that was `presumed` (L3's fourth row), a send of one after it was lost that the port's `loss` does not allow, which the runtime cannot know yet, and each broker that loses more gave the message up. In the third row the runtime counts those sends itself, so there it is a failure; but with a `loss`, where a message before was `presumed` and its report, which tells what it lost, is still to come)
      const why = !rules.has(`R?${m}`) ? `the broker breaks its contract, which has no ${m} at its start` : !unseen ? null : ((w) => (w.length && w.every((x) => x.over.includes(held)) ? "more was lost than the port's loss allows" : null))(more());
      if (!why) return `${so(then)}: the runtime makes a dead letter, and no run of the model has these messages`;
      n.odd.set(why, (n.odd.get(why) ?? 0) + 1);
      return null;
    };
    const move = (what: string, f: Moved): void => { path += `; ${what}`; did.push(f); ws = after(path, () => f(ws, 0)); }, wider = (f?: Moved): At[] => [...did, ...(f ? [f] : [])].reduce((w, g) => g(w, 1), start[1]);
    const step = (m: string, fails: boolean): void => {
      const was = told.length, unseen = unknowable(rt.exportInstance(e));
      let g: { outcome: string; inferred?: unknown } | null = null;
      up = !fails;
      try { g = rt.receive(e, "jobs", m, [], { id: `j${sent}`, key: "#k", delivery: nth }); } catch { /* its step fails */ } finally { up = true; }
      const none = !g || g.outcome === "deferred";
      if (g?.outcome === "ignored" || (fails && !none)) { skip = true; return; } // (the adapter acknowledges it; or it makes its step without the external, which is the other history)
      if (!fails && none) { skip = true; return; }
      move(`${m} ${sent} ${nth} ${none ? null : g!.outcome}`, comes(m, sent, nth, none ? null : g!.outcome));
      if (g?.inferred || told.slice(was).some((x) => x.includes("dead_letter_inferred"))) { wrong ??= judged(ws, wider, m, "and there", unseen); shown.add(held); }
      if (!none) { held = sent; if (g!.outcome === "received") state = rules.get(`${state}?${m}`) ?? state; }
    };
    const next = (m: string, fails: boolean) => { sent++; nth = 1; last = m; step(m, fails); };
    next("Job", false);
    for (const x of now.matchAll(/!(\w+)/g)) state = rules.get(`${state}!${x[1]}`)!;
    for (const m of moves) {
      if (m.is === "settle") rt.settle(e, "jobs", out[m.k].id, out[m.k].msg === "More" ? "taken" : "unknown");
      else if (m.is === "say") {
        rt.receive(e, "adm", `T${m.m}`, ["#k"], {});
        ((sent) => move(m.m, (w, j) => all(j, w, sent).flatMap((x): At[] => { const sem = sems[j]; const r = sem.step(sem.step(x.s, { type: "env_send", port: "adm", msg: `T${m.m}`, values: ["#k"] }).state, { type: "deliver", port: "adm" }); return r.k === "ok" ? [{ ...x, s: r.state }] : []; })))(sent);
        state = rules.get(`${state}!${m.m}`)!;
      } else if (m.is === "next") next(m.m, !!m.fails);
      else { nth++; if (sent === held) state = "W"; step(last, !!m.fails); }
      if (wrong) return wrong;
      if (skip || !ws.length) break;
    }
    // (no broker of the model does this)
    if (skip || !ws.length) continue;
    const kept = JSON.stringify(rt.exportInstance(e));
    for (const m of ["Job", "Fin"]) {
      const [r2, e2] = other();
      r2.importInstance(e2, JSON.parse(kept));
      const id = `j${sent + 1}`, g = r2.receive(e2, "jobs", m, [], { id, key: "#k", delivery: 1 });
      if (g.outcome === "deferred") continue;
      const last1 = comes(m, sent + 1, 1, g.outcome), runs = after(`${path}; ${m} ${g.outcome}`, () => last1(ws, 0)), then = `then ${m}`;
      if (g.inferred) { const w = judged(runs, () => wider(last1), m, then, unknowable(JSON.parse(kept) as never)); if (w) return w; }
      if (!g.inferred && !shown.has(held) && runs.length && runs.every((x) => x.over.includes(held))) { n.not++; n.example ||= so(then); }
      if (g.inferred) { const again = r2.deadLetter(e2, "jobs", "Job", [], { id: `j${held}`, key: "#k" }); if (held === 1 && `${again.outcome} ${again.reason}` !== "ignored told") return `${so(then)}: its report is ${again.outcome} ${again.reason}`; }
      if (runs.length) n.shown++;
    }
    if (moves.length >= most) continue;
    for (const m of SAYS) if (rules.has(`${state}!${m}`)) todo.push([...moves, { is: "say", m }]);
    const settled = new Set(moves.flatMap((m) => (m.is === "settle" ? [m.k] : [])));
    out.forEach((_o, k) => { if (!settled.has(k)) todo.push([...moves, { is: "settle", k }]); });
    for (const fails of lossy ? [false] : [false, true]) {
      if (nth < N && (sent !== held || rules.has(`${state}?${last}`) || fails)) todo.push([...moves, { is: "again", ...(fails ? { fails } : {}) }]);
      // (one more message is of use only with a move after it)
      if (sent < 3 && (LONG || moves.length < most - 1)) for (const m of ["Job", "Fin"]) todo.push([...moves, { is: "next", m, ...(fails ? { fails } : {}) }]);
    }
  }
  return null;
}

// ---- 5. each condition under which the next message shows it

/** `lines`: the protocol after `W`; the moves: a message with its id and its count, what the component says, how a message of the component settles, a report, and the component's contract timeout. The last
 *  one shows a dead letter, or shows none */
interface Strict { name: string; lines: string; N?: number; faults?: string; queue?: string; moves: string; shows?: true }
const TWO = "W ! Ack -> F  F ! More -> H  H ? Fin -> E  E ! Ack -> R", ONE = "Job:j Ack 0=unknown Job:k";
const STRICT: Strict[] = [
  { name: "all of them hold", lines: TWO, moves: ONE, shows: true },
  { name: "all of them hold, after two sends", lines: TWO, N: 2, moves: "Job:j Job:j:2 Ack 0=unknown Job:k", shows: true },
  { name: "all of them hold, after three sends", lines: TWO, N: 3, moves: "Job:j Job:j:2 Job:j:3 Ack 0=unknown Job:k", shows: true },
  { name: "all of them hold, and the message before the next one waited: it came once and was not seen again, so the port lost a send of it. It came, so the one with the Ack was given up", lines: TWO, N: 2, moves: "Job:j Nack Job:j:2 Ack Job:h 1=unknown Job:k", shows: true },
  { name: "the same, and it came twice and waited", lines: TWO, N: 2, moves: "Job:j Nack Job:j:2 Ack Job:h Job:h:2 1=unknown Job:k", shows: true },
  { name: "the broker can send another message after the Ack, which can have been given up before the next one", lines: "W ! Ack -> F  F ? Fin -> E  E ! Ack -> R", moves: ONE },
  { name: "the broker can send it after the Ack", lines: "W ! Ack -> F  F ? Job -> W", moves: ONE },
  { name: "the Ack leads to the start", lines: "W ! Ack -> R", moves: ONE },
  { name: "neither the start nor the place after the Ack sends it", lines: "W ! Ack -> F  F ! More -> E  E ! Ack -> Y  Y ? Odd -> Z  Z ! Ack -> R", moves: "Job:j Ack 0=unknown Odd:k" },
  { name: "a message sent after the Ack may have moved the broker", lines: "W ! Ack -> F  F ! More -> H  H ? Job -> W", moves: "Job:j Ack More 0=unknown Job:k" },
  { name: "the same, sent once the Ack had settled", lines: "W ! Ack -> F  F ! More -> H  H ? Job -> W", moves: "Job:j Ack 0=unknown More Job:k" },
  { name: "all of them hold, after a message before the Ack and a second send", lines: "W ! More -> X  X ! Ack -> F  F ! More -> H  H ? Fin -> E  E ! Ack -> R", N: 2, moves: "Job:j More Job:j:2 Ack 0=taken 1=unknown Job:k", shows: true },
  { name: "a message before the Ack did not come", lines: "W ! More -> X  X ! Ack -> F  F ! More -> H  H ? Fin -> E  E ! Ack -> R", moves: "Job:j More 0=lost Ack 1=unknown Job:k" },
  { name: "the port has a loss", lines: TWO, faults: ", loss 1 on jobs", moves: ONE },
  { name: "the port has a dup", lines: TWO, faults: ", dup 1 on jobs", moves: ONE },
  { name: "the queue has no order", lines: TWO, queue: "order none", moves: ONE },
  { name: "the broker may end the conversation by its time", lines: `${TWO}  F after 1s ! Late -> G`, moves: ONE },
  { name: "a send of the message did not come", lines: TWO, N: 2, moves: ONE },
  { name: "the next message comes with its second send", lines: TWO, N: 2, moves: "Job:j Job:j:2 Ack 0=unknown Job:k:2" },
  { name: "the message came first with its second send", lines: TWO, N: 2, moves: "Job:j:2 Ack 0=unknown Job:k" },
  { name: "the next message was over once", lines: TWO, moves: "Job:k Nack 0=taken !k Job:j Ack 1=unknown Job:k" },
  { name: "the message was over once", lines: TWO, moves: "Job:j Nack 0=taken !j Job:j Ack 1=unknown Job:k" },
  { name: "the next message has the id of the one before it", lines: TWO, moves: "Job:j Ack 0=unknown Note:j" },
  { name: "it came again after its Ack", lines: TWO, N: 2, moves: "Job:j Ack Job:j:2 0=unknown Job:k" },
  { name: "an answer to the message before it is still on its way", lines: TWO, moves: "Job:h Nack !h Job:j Ack 1=unknown Job:k" },
  { name: "a contract timeout took an answer to the message before it off", lines: `${TWO}  F after 1s ? Late -> G`, N: 2, moves: "Job:h Ack late Job:j Job:j:2 Ack 1=unknown Job:k" },
  { name: "a contract timeout ended the conversation", lines: `${TWO}  F after 1s ? Late -> G`, moves: "Job:j Ack late 0=unknown Job:k" },
  { name: "the Ack ends the conversation", lines: "W ! Ack -> D", moves: ONE },
];
const strictSvc = (x: Strict) => {
  const lines = `R ? Job -> W  R ? Note -> N  N ! Ack -> R  W ! Nack -> R  ${x.lines}`, all = [...new Set([...lines.matchAll(/([?!]) (\w+)/g)].map(([, d, m]) => `${d}${m}`))], says = all.filter((m) => m[0] === "!" && SAYS.includes(m.slice(1))).map((m) => m.slice(1));
  return [`type K = opaque
contract Deliver { key m: K  ${all.map((m) => `message ${m.slice(1)}`).join("  ")}  queue 9 ${x.queue ?? ""}  protocol { initial R  ${lines} } }
contract Adm { ${says.map((m) => `message T${m}(m: K)`).join("  ")}  queue 1  protocol { initial I  ${says.map((m) => `I ? T${m} -> I`).join("  ")} } }
service S { provides jobs: Deliver max 2  provides adm: Adm  faults { redeliver on jobs, dead_letter ${x.N ?? 1} on jobs${x.faults ?? ""} }${/after/.test(x.lines) ? "  time { timer lag 50ms }" : ""} }`,
  `component C for S { ${all.filter((m) => m[0] === "?").map((m) => `on jobs[m]${m} { }`).join(" ")} ${says.map((m) => `on adm?T${m}(m) { send jobs[m]!${m} }`).join(" ")} }`] as const;
};
async function strict(R: typeof Runtime, x: Strict): Promise<string | null> {
  const out: Outbound[] = [];
  let now = 1000, last: { outcome: string; inferred?: unknown } | undefined;
  const rt = new R(await generated(...strictSvc(x)), { output: (o: Outbound) => { if (o.port === "jobs") out.push(o); }, onBreach: () => {}, onNotice: () => {}, onViolation: () => {}, clock: () => now, schedule: () => {} } as never);
  for (const w of x.moves.split(" ")) {
    const [, k, how] = /^(\d)=(\w+)$/.exec(w) ?? [], [m, id, d] = w.split(":");
    if (k !== undefined) rt.settle("e", "jobs", out[+k].id, how as never);
    else if (w[0] === "!") { if ((last = rt.deadLetter("e", "jobs", "Job", [], { id: w.slice(1), key: "#k" })).outcome !== "dead_letter") return `${w}: ${last.outcome}`; }
    else if (id !== undefined) last = rt.receive("e", "jobs", m, [], { id, key: "#k", delivery: +(d ?? 1) });
    else if (w === "late") {
      now += 1000;
      const t = rt.exportInstance("e")!.due.map(([, y]) => y).find((y) => "msg" in y) as { port: string; msg: string; generation: number; key?: string };
      rt.timeout("e", t.port, t.msg, t.generation, t.key);
    } else if ((last = rt.receive("e", "adm", `T${w}`, ["#k"], {})).outcome !== "received") return `${w}: ${last.outcome}`;
  }
  return !!last?.inferred === !!x.shows && last!.outcome !== "deferred" ? null : `${x.name}: the last of ${x.moves} is ${last!.outcome}, and shows ${last!.inferred ? "a" : "no"} dead letter`;
}

// ---- 6. a message that is sent again under its id, before its report

/** Every history within bounds of a sound broker with no `Enqueue-Id`: the sends of the first enqueue, each with a step that is made or fails, and what the component says after a step; the broker gives it up, so it knows none of the
 *  answers; some have settled when the operator sends the message again, in any order; the sends of the second one and the rest of the settlements. A send that is answered `ignored` is acknowledged by the adapter: it is the last one, and
 *  no report comes. Else the broker gives the second one up too, and reports it. If no step was made of the second one, a notice or an event says so */
interface Again { histories: number; idle: number; told: Map<string, number>; silent: string[]; breaches: string[] }
async function again(R: typeof Runtime, N: number, n: Again, stop = false): Promise<void> {
  const gen = await generated(`type K = opaque
contract D { key m: K  message Job  message Ack  message Nack  queue 9  protocol { initial I  I ? Job -> W  W ! Ack -> V  W ! Nack -> V  V ! Ack -> V  V ! Nack -> V  V ? Job -> W } }
contract A { message TAck(m: K)  message TNack(m: K)  protocol { initial I  I ? TAck -> I  I ? TNack -> I } }
service S { provides jobs: D max 2  provides adm: A  external up(): bool  faults { redeliver on jobs, dead_letter ${N} on jobs } }`,
  "component C for S { var u: bool = false  on jobs[m]?Job { u = up() }  on adm?TAck(m) { send jobs[m]!Ack }  on adm?TNack(m) { send jobs[m]!Nack } }");
  let up = true, rt!: Runtime, made = 0;
  const out: Outbound[] = [], notes: string[] = [], bad: string[] = [];
  const says = [[], ["Ack"], ["Nack"], ["Ack", "Nack"], ["Nack", "Ack"]];
  const orders = (xs: number[]): number[][] => (xs.length ? xs.flatMap((x) => orders(xs.filter((y) => y !== x)).map((o) => [x, ...o])) : [[]]);
  const sends = (last: string[][]): (string[] | null)[][] => Array.from({ length: N }).reduce<(string[] | null)[][]>((ps) => ps.flatMap((p) => [...last, null].map((s) => [...p, s])), [[]]);
  const kinds = (l: string[]) => l.map((x) => /: (\w+): /.exec(x)?.[1] ?? x.split(":")[0]);
  for (const first of sends(says)) {
    const answers = first.reduce((k, s) => k + (s?.length ?? 0), 0);
    if (answers > 2) continue;
    for (const order of orders([...Array(answers).keys()])) for (let before = 0; before <= answers; before++) for (const second of sends([[]])) {
      if (made++ % 500 === 0) rt = new R(gen, { externals: { up: () => { if (!up) throw new Error("down"); return true; } }, output: (o: Outbound) => { if (o.port === "jobs") out.push(o); }, onBreach: (x: { kind?: string }) => bad.push(String(x.kind ?? JSON.stringify(x))), onNotice: (x: string) => notes.push(x), onViolation: () => {}, clock: () => 1000, schedule: () => {} } as never);
      out.length = notes.length = bad.length = 0;
      const e = `a${made}`, log: string[] = [];
      const send = (d: number, runs: boolean): string => { up = runs; let got = "failed"; try { const g = rt.receive(e, "jobs", "Job", [], { id: "j", key: "#k", delivery: d }); got = g.replayed ? "again" : g.outcome; if (g.inferred) got += ", with the event"; } catch { /* its step failed */ } up = true; log.push(`#${d} ${got}`); return got; };
      let skip = false, ran = false, event = false;
      first.forEach((s, k) => { if (skip) return; const got = send(k + 1, !!s); if (s && got !== "received") { skip = true; return; } for (const a of s ?? []) { rt.receive(e, "adm", `T${a}`, ["#k"], {}); log.push(a); } });
      if (skip || out.length !== answers) continue; // (a send that crossed an answer does not run, so the component says nothing after it)
      const settle = (k: number) => { rt.settle(e, "jobs", out[k].id, "unknown"); log.push(`answer ${k + 1} unknown`); };
      order.slice(0, before).forEach(settle);
      log.push("sent again");
      const was = notes.length;
      let waits = false, done = false;
      second.forEach((s, k) => { if (done) return; const got = send(k + 1, !!s); waits ||= got === "deferred"; ran ||= got.startsWith("received"); event ||= got.includes("event"); done = got.startsWith("ignored"); });
      order.slice(before).forEach(settle);
      if (waits) continue; // (it is answered 503, so the adapter hands it over again: another history)
      const g = done ? undefined : rt.deadLetter(e, "jobs", "Job", [], { id: "j", key: "#k" });
      log.push(g ? `reported: ${g.outcome} ${g.reason ?? ""}` : "acknowledged by the adapter");
      n.histories++;
      if (first.every(Boolean) && second.every(Boolean) && bad.length) n.breaches.push(`${log.join(", ")}: ${bad.join(", ")}`);
      if (ran) continue;
      n.idle++;
      const how = event || g?.outcome === "dead_letter" ? "the event" : [...new Set(kinds(notes.slice(was)))].sort().join(" and ") || (bad.length ? "a breach" : "");
      if (!how) { n.silent.push(log.join(", ")); if (stop) return; } else n.told.set(how, (n.told.get(how) ?? 0) + 1);
    }
  }
}

// ---- mutations of the runtime

const I = "runtime/index.ts";
const MUTATIONS: Mutation[] = ([
  ["an answer that is stale leaves its queue as one that counts", " || this.gaveUp(Number(a.off.slice(0, a.off.indexOf(\"|\"))), L.rest.get(a.off) ?? live.get(a.off))", ""],
  ["a Nack before the last excuses the assumption, in the step", "if ((kept.own && !this.hasFault(j, \"loss\")) || (last && [...", "if ((kept.own && !this.hasFault(j, \"loss\")) || ([..."],
  ["a Nack before the last excuses the assumption, with no order", "&& last && kept.on === a.d) {", "&& kept.on === a.d) {"],
  ["the last Nack excuses the Ack of an earlier delivery, with no order", "&& last && kept.on === a.d) {", "&& last) {"],
  ["the last Nack does not excuse the assumption, in the step", "if ((kept.own && !this.hasFault(j, \"loss\")) || (last && [...L.ans.values()].some((x) => !x.ack && x.d === a.d && this.isHeld(kept, x)))) return;", "if (kept.own) return;"],
  ["the last Nack does not excuse the assumption, with no order", "if (!this.inOrder(j) && last && kept.on === a.d) { saved(kept); delete kept.own; delete kept.on; } return;", "return;"],
  ["in order, a Nack after the Ack excuses the assumption", "if (!this.inOrder(j) && last", "if (last"],
  ["the next message shows an end wherever the runtime knows the places", "if (after!.some((e) => [...this.sem.ports[i].contract.trans.get(e)?.keys() ?? []].some((dm) => dm[0] === S)) || ", "if ("],
  ["another message that the broker can send after the Ack is not looked at", "some((dm) => dm[0] === S)) || ", "some((dm) => dm === S + m)) || "],
  ["what the component sent after the Ack is not counted", "if (ack || x.after) x.after =", "if (ack) x.after ="],
  ["the next message shows an end on a queue that the runtime does not see whole", "if (!this.exact(i) || (inst.inflight", "if ((inst.inflight"],
  ["a message that the broker did not take moved it", "if (inst.broker && how !== \"taken\" && !(how", "if (inst.broker && how === null && !(how"],
  ["the next message shows an end where no broker sends it", " || this.peerMove(i, this.sem.ports[i].contract.initial, S, m) === undefined) return", ") return"],
  ["what the component sends once the Ack has settled is not counted", "for (const x of [inst.broker!.kept.get(qk), ...inst.broker!.dead.values()])", "for (const x of [inst.broker!.kept.get(qk)])"],
  ["the broker's own timeout is not looked at", " || all.some((e) => this.peerEnds(i, e))) return", ") return"],
  ["what is on its way when a message comes is not looked at", "(inst.inflight.get(qk)?.length ?? 0) > left || ", ""],
  ["what a contract timeout took off is not looked at", "[...inst.broker!.ans.values()].some((x) => x.off === qk) || ", ""],
  ["a send that did not come is not looked at", "    if (this.holes(inst, i, Math.max(0, N - Math.max(x.d, x.came ?? 0)), false)) return undefined;\n    ", "    "],
  ["a next message with a later send shows it", "!arrival.was && !arrival.late) ended", "!arrival.was) ended"],
  ["a next message that was over once shows it", "!arrival.was && !arrival.late) ended", "!arrival.late) ended"],
  ["a next message with the same id shows it", "&& !twice && !arrival.was", "&& !arrival.was"],
  ["a message that came first with a later send is followed", "!a.late && !a.was ? this.placed", "!a.was ? this.placed"],
  ["a message that was over once is followed", "!a.late && !a.was ? this.placed", "!a.late ? this.placed"],
  ["a message that came again after its Ack is followed", "if (x.after || m === undefined) {", "if (m === undefined) {"],
  ["a conversation that ended is followed", "if (x.after && live.get(x.q!)?.o !== 1) this.unplaced(x);", "if (x.after && live.get(x.q!)?.o === 2) this.unplaced(x);"],
  ["a message whose Ack was sent in the step that took it shows it", "if (!it || it[1].own || N === undefined)", "if (!it || N === undefined)"],
  ["the next message never shows it", "!arrival.late) ended = this.shown(", "!arrival.late && !key) ended = this.shown("],
  ["a delivery runs, though the message is over and may have had its Ack", "kept!.out?.some((x) => L.ans.has(x) && !L.ans.get(x)!.had)", "!i && i > 0"],
  ["a delivery does not run, though the broker gave the message up", "kept!.out?.some((x) => L.ans.has(x) && !L.ans.get(x)!.had)", "kept!.out"],
  ["the same, by an Ack sent after that Nack", "this.inOrder(i) ? all.findIndex(([x]) => x === id) : all.length;", "all.length;"],
  ["the same, by an Ack sent before an answer that was refused", "saved(y).had = 1;", "saved(y).had = undefined;"],
  ["L5, clause 1", "if (how === \"taken\") return a.ack ? \"ack\" : ends(a) ? \"dead\" : null;", "if (how === \"taken\" && a.ack && [...L.ans].some(([x, y]) => x !== id && !y.ack && this.isHeld(kept, y))) return null;\n    if (how === \"taken\") return a.ack ? \"ack\" : ends(a) ? \"dead\" : null;"],
  ["L5, clause 2", "if (how === \"unknown\") { saved(a).h = 1;", "if (how === \"unknown\" && a.ack) return \"presumed\";\n    if (how === \"unknown\") { saved(a).h = 1;"],
  ["L5, the condition of clause 2", "    if (all.some((x, n) => x.ack && x.h && !(this.inOrder(i) ? all.slice(0, n) : all).some((y) => !y.ack))) return \"presumed\";\n", ""],
  ["L5, clause 3", "if (!all.length || (this.inOrder(i) ? !all[0].h : all.some((x) => !x.h))) return null;\n    return (this.inOrder(i) ? all[0].ack : all.some((x) => x.ack)) ?", "if (!all.length || !all[0].h) return null;\n    return all[0].ack ?"],
  ["L5, clause 4", "this.answerSettles(entity, inst, s, j, qk, conv, ids, k, how, fresh);", "[...earlier.filter((x) => q[x].m === \"Nack\"), k].map((x) => this.answerSettles(entity, inst, s, j, qk, conv, ids, x, how, fresh)).some(Boolean);"],
  ["a message that the next one replaced is given up, though more sends are missing than the loss allows", "else if (N !== undefined && !this.holes(inst, i, lost, false)) {", "else if (N !== undefined) {"],
  ["a message sent again, whose Nack was not known, is told only where the sends that made no step fit the loss", "(enq === undefined || kept!.enq === undefined)) this.note", "(enq === undefined || kept!.enq === undefined) && !this.holes(inst, i, Math.max(0, N - kept!.d!) + d! - 2, false)) this.note"],
  ["the same, whose Ack was not known", "N !== undefined ? \"maybe\"", "N !== undefined && !this.holes([...this.instances.values()].find((y) => y.broker === L)!, i, Math.max(0, N - x.d) + d - 1 - (x.d < d ? 1 : 0), false) ? \"maybe\""],
] as [string, string, string][]).map(([name, from, to]) => ({ name, file: I, from, to } as Mutation));

try {
  const told = CASES.map((c) => ({ c, t: histories(c) }));
  if (!MUTATE) {
    console.log("[L5's rule, against every broker]");
    for (const { c, t } of told) { const [w] = t.wrong; line(!w, `${named(c)}: ${t.histories} histories of ${t.worlds} brokers: ${w ? `${w[0]}, ${w[1][0]} times: ${w[1][1]}` : `no false dead letter, and ${t.missed ? `${t.missed} that are missed in the two ways that L5 names` : "none missed"}`}`); }
    for (const w of ["1", "2", "the condition of 2", "3", "4", "the mark", "the condition of the mark"] as Without[]) {
      const found = CASES.slice(0, 4).flatMap((c) => [...histories(c, w).wrong].map(([what, [, p]]) => `${what}: ${named(c)}: ${p}`))[0];
      line(!!found, `${/^\d/.test(w) ? `without clause ${w}` : `without ${w}`}: ${found ?? "every case passes"}`);
    }
    console.log("[the runtime, against the rule]");
    for (const { c, t } of told.filter(({ c }) => c.most < 4 && c.N * c.most < 9)) { const n = { paths: 0, steps: 0 }, w = await follows(Runtime, c, t.paths, n); line(!w, `${named(c)}: ${n.paths} histories to their end, ${n.steps} steps${w ? `: ${w}` : ""}`); }
    console.log("[answer_in_time, against the checker]");
    for (const [N, later] of LATE) { const n = { told: 0, silent: 0, open: 0 }, w = await inTime(Runtime, N, later, n); line(!w, `dead_letter ${N}${later ? ", with answers of later steps" : ""}: ${n.told} programs that cannot have the dead letter, each told; ${n.silent} that can, none told${n.open ? `; ${n.open} where the checker's run can be another one` : ""}${w ? `: ${w}` : ""}`); }
    console.log("[the dead letter that the next message shows, against every run of the model]");
    for (const p of SHOWS) for (const N of p === SHOWS[0] ? [1, 2, 3] : [1, 2]) {
      const n: Shown = { inferred: 0, shown: 0, not: 0, example: "", odd: new Map() }, w = await shows(Runtime, p, N, "", LONG ? 6 : 4, n) ?? await shows(Runtime, p, N, "send jobs[m]!Ack", 3, n).catch((e) => { if (/Ack/.test(String(e))) return null; throw e; });
      line(!w && n.shown > 0, `${p[0]}, dead_letter ${N}: ${n.shown} next messages, ${n.inferred} show a dead letter${n.not ? `; ${n.not} show one that the runtime does not make: ${n.example}` : ""}${[...n.odd].map(([why, k]) => `; ${k} more where ${why}`).join("")}${w ? `: ${w}` : ""}`);
    }
    console.log("[and where a condition does not hold]");
    for (const x of STRICT) { const w = await strict(Runtime, x); line(!w, w ?? `${x.name}: ${x.shows ? "it shows one" : "it shows none"}`); }
    console.log("[a message that is sent again under its id before its report, and of which no step is made]");
    for (const N of [1, 2, 3]) {
      const n: Again = { histories: 0, idle: 0, told: new Map(), silent: [], breaches: [] };
      await again(Runtime, N, n);
      line(!n.silent.length && !n.breaches.length && n.idle > 0, `dead_letter ${N}: ${n.histories} histories, ${n.idle} with no step of the new enqueue: ${[...n.told].map(([how, k]) => `${k} told by ${how}`).join("; ")}${n.silent.length ? `; ${n.silent.length} NOT TOLD: ${n.silent[0]}` : ""}${n.breaches.length ? `; ${n.breaches.length} false breaches: ${n.breaches[0]}` : ""}`);
    }
  } else await eachMutant(MUTATIONS.filter((m) => !ONLY || m.name.includes(ONLY)), async (m, _c, from) => {
    const { Runtime: R } = (await from(I)) as { Runtime: typeof Runtime };
    let w: string | null = null;
    for (const x of STRICT) w ??= await strict(R, x);
    // (the broker refused the first Nack, so it still had the message after the Ack: what it does not know at the second is no Ack)
    w ??= await follows(R, { N: 2, most: 3, ordered: true }, [([{ is: "D", d: 1 }, { is: "say", ack: true }, { is: "say", ack: false }, { is: "say", ack: false }, { is: "settle", k: 1, how: "lost" }, { is: "settle", k: 2, how: "unknown" }, { is: "D", d: 2 }] as Step["ev"][]).map((ev) => ({ ev, end: null }))], { paths: 0, steps: 0 });
    if (!w) { const n: Again = { histories: 0, idle: 0, told: new Map(), silent: [], breaches: [] }; await again(R, 2, n, true); w = n.silent[0] ? `not told: ${n.silent[0]}` : null; }
    w ??= await shows(R, SHOWS[0], 1, "send jobs[m]!Ack", 1, { inferred: 0, shown: 0, not: 0, example: "", odd: new Map() });
    w ??= await shows(R, SHOWS[0], 2, "", 1, { inferred: 0, shown: 0, not: 0, example: "", odd: new Map() });
    w ??= await shows(R, SHOWS[1], 1, "", 3, { inferred: 0, shown: 0, not: 0, example: "", odd: new Map() });
    for (const [N, later] of LATE.slice(0, 2)) w ??= await inTime(R, N, later, { told: 0, silent: 0, open: 0 });
    for (const { c, t } of told.slice(0, 4)) w ??= await follows(R, c, t.paths, { paths: 0, steps: 0 });
    line(!!w, `mutation "${m.name}": ${w ?? "every case passes"}`);
  }, true, false);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
if (!MUTATE) { const n = columns.notProved.size, ok = n > 0 && n === [...verdicts.values()].filter((v) => v === "never").length; if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} viz check says inconclusive, limit.broker_client_side, on each of the ${n} programs without the dead letter`); }
console.log(failures ? `\n${failures} FAILED` : "\nthe answers to one message: all passed");
process.exit(failures ? 1 : 0);
