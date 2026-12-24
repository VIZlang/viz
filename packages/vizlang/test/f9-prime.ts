// F9' (docs/design/f9-redelivery-proof.md): the broker's redelivery until it takes the Ack (`acked`, OI-1) and `dead_letter
// N` by deliveries (`counts`, OI-8 (b)), which await the owner's review of the outputs they change. No program has them:
// this test sets them on the typechecked service.
//   off      the typechecker never sets them, so every program is checked by F9 as before
//   runs     the two moves F9 lacks, step by step, and what stays as it was
//   lost     Theorem F1 on every state of the corpus and of random programs: with `acked` alone, every step of F9 is a step
//            of F9' with the same observation, so no violation, cut or goal of F9 is lost
//   bound    Lemma F2 on the same: no message has more than N deliveries before its Ack is taken or it is dead-lettered
//   review   the outputs that change, before and after: every example, conformance case and exactness case, and the broker
//            programs of the tests (the table of the note)
//   mutations   each fails the gate it names
//   tsx test/f9-prime.ts [--review]     (--review: prints the table for the programs above 5,000 states too)
import { DslComponent } from "../src/check/impl.js";
import { type CheckResult, explore } from "../src/check/explore.js";
import type { Action, State } from "../src/run/step.js";
import { type Parts, type Program, brokerPrograms, corpus, handler, load, sub, withF9Prime, worker } from "./broker-corpus.js";
import { Explorer, graph, listOf } from "./broker-explorer.js";
import { generateBroker } from "./broker-random.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const args = process.argv.slice(2);
for (const a of args) if (a !== "--review") throw new Error(`f9-prime: unknown option '${a}'`);

const ACKED: Parts = { acked: "taken" }, COUNTS: Parts = { counts: "deliveries" }, BOTH: Parts = { ...ACKED, ...COUNTS };
const checked = (p: Program, max: number): CheckResult => explore(p.service, new DslComponent(p.component, p.service), { maxStates: max });
const show = (r: CheckResult): string => r.result === "violation" ? `${r.kind}${r.property !== undefined ? ` of ${r.property}` : ""}, ${r.states} states, ${r.steps.length - 1} steps`
  : r.result === "proved" ? `proved, ${r.states} states, ${r.transitions} transitions` : `inconclusive, ${r.states} states`;

// ------------------------------------------------------------------ off
console.log("[off: no program has F9']");
{
  const all = [...corpus(), ...brokerPrograms()];
  line(all.every((p) => Object.values(p.service.broker ?? {}).every((b) => !("acked" in b) && !("counts" in b))), `the typechecker sets neither part on any of ${all.length} programs`);
}

// ------------------------------------------------------------------ runs
const KEY = { port: "jobs", key: "#1" }, send = { type: "env_send", ...KEY, msg: "Job", values: ["#2"] } as Action, deliver = { type: "deliver", ...KEY } as Action;
const take = { type: "env_receive", ...KEY } as Action, again = { type: "redeliver", ...KEY } as Action, dup = { type: "dup", ...KEY, queue: "to_component", index: 0 } as Action;
const loseAck = { type: "lose", ...KEY, queue: "from_component", index: 0 } as Action;
type Sem = Explorer["sem"];
/** A run: the events of each step, or "off" from the first action that is not enabled. */
function follow(p: Program, actions: Action[], make = (q: Program) => new Explorer(q)): { events: string[]; state: State; sem: Sem } {
  const { sem } = make(p);
  let s = (sem.initial() as { state: State }).state;
  const events: string[] = [];
  for (const a of actions) {
    try {
      const r = sem.step(s, a);
      if (r.k !== "ok" && r.k !== "violation") throw new Error(r.k);
      events.push(r.events.map((e) => `${e.dir}${e.msg}`).join(" ") + (r.k === "violation" ? ` !! ${r.kind}` : r.outcome === "replayed" ? " (replayed)" : ""));
      s = r.state;
    } catch { events.push("off"); break; }
  }
  return { events, state: s, sem };
}
const std = (faults: string, body: string, port = "provides jobs: Deliver max 1") => load("a run", worker(faults, "", "", port), handler(body));
const DEDUP = "provides jobs: Deliver max 1 dedup", ACK = "send jobs[m]!Ack", NACK = "send jobs[m]!Nack";
interface Run { name: string; p: Program; parts: Parts; acts: Action[]; f9: string; now: string }
const RUNS: Run[] = [
  { name: "a lost Ack, no dedup: the message comes again, and the handler runs", p: std("redeliver on jobs, loss 1 on jobs", ACK), parts: ACKED, acts: [send, deliver, loseAck, again, deliver, take], f9: "|?Job !Ack||off", now: "|?Job !Ack|||?Job !Ack|" },
  { name: "a lost Ack, dedup: the copy is answered from the record", p: std("redeliver on jobs, loss 1 on jobs", ACK, DEDUP), parts: ACKED, acts: [send, deliver, loseAck, again, deliver, take, again], f9: "|?Job !Ack||off", now: "|?Job !Ack||| (replayed)||off" },
  { name: "an Ack taken: no redelivery", p: std("redeliver on jobs, loss 1 on jobs", ACK), parts: ACKED, acts: [send, deliver, take, again], f9: "|?Job !Ack||off", now: "|?Job !Ack||off" },
  { name: "after a lost Ack the key may open again, as in F9", p: std("redeliver on jobs, loss 1 on jobs", ACK), parts: ACKED, acts: [send, deliver, loseAck, send, deliver], f9: "|?Job !Ack|||?Job !Ack", now: "|?Job !Ack|||?Job !Ack" },
  { name: "OI-8 with redeliver: a Nack replayed counts, and the second delivery dead-letters", p: std("redeliver on jobs, dead_letter 2 on jobs", NACK, DEDUP), parts: COUNTS, acts: [send, deliver, take, again, deliver, take, again], f9: "|?Job !Nack||| (replayed)||", now: "|?Job !Nack|||~DeadLetter (replayed)||off" },
  { name: "OI-8 with dup alone", p: std("dead_letter 2 on jobs, dup 1 on jobs", NACK, DEDUP), parts: COUNTS, acts: [send, dup, deliver, deliver], f9: "||?Job !Nack| (replayed)", now: "||?Job !Nack|~DeadLetter (replayed)" },
  { name: "the same without dedup, in F9 and in F9'", p: std("dead_letter 2 on jobs, dup 1 on jobs", NACK), parts: COUNTS, acts: [send, dup, deliver, take, deliver], f9: "||?Job !Nack||?Job !Nack ~DeadLetter", now: "||?Job !Nack||?Job !Nack ~DeadLetter" },
  { name: "no reply: the message is not delivered a third time", p: std("redeliver on jobs, dead_letter 2 on jobs", ""), parts: COUNTS, acts: [send, deliver, again, deliver, again], f9: "|?Job|||", now: "|?Job|||off" },
  { name: "both parts: every Ack lost, and the broker gives up at the bound", p: std("redeliver on jobs, dead_letter 2 on jobs, loss 2 on jobs", ACK), parts: BOTH, acts: [send, deliver, loseAck, again, deliver, loseAck, again, again], f9: "|?Job !Ack||off", now: "|?Job !Ack|||?Job !Ack||~DeadLetter|off" },
];
const wrongRun = (r: Run, make?: (q: Program) => Explorer): string | null => {
  const got = follow(withF9Prime(r.p, r.parts), r.acts, make).events.join("|");
  return got === r.now ? null : got;
};
console.log("[runs: what F9' adds, beside F9]");
for (const r of RUNS) {
  const f9 = follow(r.p, r.acts).events.join("|"), bad = wrongRun(r);
  line(f9 === r.f9 && !bad, `${r.name}${f9 !== r.f9 ? `; F9: ${f9}` : ""}${bad ? `; F9': ${bad}` : ""}`);
}

// ------------------------------------------------------------------ lost, bound
/** The state of F9 under a state of F9' (`acked`): without what the broker keeps after the component's Ack. */
function under(x: Explorer, s: State): State {
  const t = JSON.parse(JSON.stringify(s)) as State;
  for (const cs of t.cv!) for (const c of cs) if (c.rd?.d) delete c.rd;
  // (twice: a memo entry or a used key goes once the conversations that held its value did)
  x.sem.tidy(t);
  x.sem.tidy(t);
  return t;
}
/** Theorem F1 on the graph of `p` (at most `max` nodes; null past it): every entry of F9's successor list at the state under
 *  a node is under an entry of the node's own, and the two observe the same. */
function nothingLost(p: Program, max: number, make = (q: Program) => new Explorer(q)): { nodes: number; more: number; bad: string | null } | null {
  const r = new Explorer(p), x = make(withF9Prime(p, ACKED)), g = graph(x, max);
  if (!g) return null;
  let more = 0;
  const seen = new Map<string, string[]>();
  for (const k of g.keys) {
    const s = JSON.parse(k) as State, u = under(r, s), uk = r.key(u);
    if (r.observe(u) !== x.observe(s)) return { nodes: g.keys.length, more, bad: `checkState observes '${r.observe(u)}' and '${x.observe(s)}' at ${k}` };
    let want = seen.get(uk);
    if (!want) seen.set(uk, (want = listOf(r, JSON.parse(uk) as State, (t) => r.key(t)).map((o) => `${o.obs}>${o.to}`)));
    const own = listOf(x, s, (t) => r.key(under(r, t))).map((o) => `${o.obs}>${o.to}`), has = new Set(own);
    if (own.some((o) => !want!.includes(o))) more++;
    const lost = want.find((o) => !has.has(o));
    if (lost !== undefined) return { nodes: g.keys.length, more, bad: `the step '${lost}' of F9 is not one of ${k}` };
  }
  return { nodes: g.keys.length, more, bad: null };
}
/** Lemma F2 on the graph of `p` with both parts (null past `max` nodes): between a new send of the peer and the taking of its
 *  Ack or its dead letter, a message of a port with `dead_letter N` has at most N - 1 copies delivered (and the `dup` budget more) and N
 *  Nacks, the replayed ones with them. Counted beside the state, one pair for each conversation, not read from it. */
function bounded(p: Program, max: number, make = (q: Program) => new Explorer(q)): { nodes: number; most: number; bad: string | null } | null {
  const x = make(withF9Prime(p, BOTH)), at = p.service.ports.flatMap((q, i) => { const n = p.service.broker?.[q.name]?.deadLetter; return n === undefined ? [] : [{ i, n, port: q.name, dup: Math.max(0, ...p.service.faults.list.filter((f) => f.kind === "dup" && f.ports.includes(q.name)).map((f) => (f.n === "any" ? Infinity : f.n))) }]; });
  type Counts = [copies: number, nacks: number][][];
  const seen = new Set<string>(), todo: [string, Counts][] = [];
  const push = (s: State, c: Counts) => { const k = x.key(s), id = `${k} ${JSON.stringify(c)}`; if (!seen.has(id)) { seen.add(id); todo.push([k, c]); } };
  push(x.initial(), at.map(() => []));
  let most = 0;
  for (let k = 0; k < todo.length; k++) {
    if (seen.size > max) return null;
    const s = JSON.parse(todo[k][0]) as State, c = todo[k][1];
    for (const { a, out } of x.successors(s)) {
      if (out.k !== "edge") continue;
      let bad: string | null = null;
      push(out.to, at.map(({ i, n, port, dup }, j) => out.to.cv![i].map((y): [number, number] => {
        const w = s.cv![i].findIndex((z) => z.k === y.k), was = s.cv![i][w], mine = "port" in a && a.port === port && ((a as { key?: string }).key ?? y.k) === y.k;
        if (!was || !y.rd || (mine && a.type === "env_send")) return [0, 0];
        const nack = mine && a.type === "deliver" && y.co.length > was.co.length && y.co[y.co.length - 1].m === "Nack";
        const now: [number, number] = [c[j][w][0] + (mine && a.type === "deliver" && was.ci[(a as { index?: number }).index ?? 0].d ? 1 : 0), c[j][w][1] + (nack ? 1 : 0)];
        most = Math.max(most, ...now);
        // (the N-th Nack dead-letters, and leaves no message to count)
        if (now[0] > n - 1 + dup || now[1] > n - 1) bad = `${now[0]} copies and ${now[1]} Nacks with dead_letter ${n}`;
        return now;
      })));
      if (bad) return { nodes: seen.size, most, bad };
    }
  }
  return { nodes: seen.size, most, bad: null };
}
const DIRECTED: Program[] = [
  ...RUNS.map((r) => ({ ...r.p, name: r.name })),
  { ...load("", worker("redeliver on jobs, loss any on jobs").replace("type Body = opaque", "type Body = int[0..0]"), handler(ACK)), name: "loss any, one body" }, ...RUNS.map((r) => load(`${r.name}, one body`, r.p.svc.replace("type Body = opaque", "type Body = int[0..0]"), r.p.comp)), std("redeliver on jobs, dead_letter 2 on jobs, loss 1 on jobs", "if ok(b) { send jobs[m]!Ack } else { send jobs[m]!Nack }"),
  load("loss and dup, dedup, for each", worker("redeliver on jobs, loss 1 on jobs, dup 1 on jobs", "  property once: for each k: at_most 1 jobs[k]?Job\n  goal g: reach jobs!Ack, jobs?Job\n", "", DEDUP), handler(ACK)),
  load("an obligation with a lost Ack", worker("redeliver on jobs, loss 1 on jobs", "  property answered: after jobs?Job respond jobs!Ack\n"), handler("if ok(b) { send jobs[m]!Ack }")),
  load("a per component", worker("redeliver on jobs, loss 1 on jobs", "", "", "provides jobs: Deliver"), "component W for Worker per m: MsgKey { on jobs?Job(b) { if ok(b) { send jobs!Ack } } }"),
  { ...load("", worker("redeliver on jobs, loss 1 on jobs").replace("type Body = opaque", "type Body = int[0..1]"), handler("if last == m and seen != b { send jobs[m]!Nack } else { last = m  seen = b  send jobs[m]!Ack }", "  var last: MsgKey\n  var seen: Body = 0\n")), name: "the key again, with another body" },
  { ...load("", sub(worker("redeliver on jobs, loss 1 on jobs", "", "  provides more: More\n", "provides jobs: Deliver"), ["service Worker {", "contract More { key m: MsgKey  message Go  message Ok  queue 1  protocol { initial I  I ? Go -> X  X ! Ok -> E } }\nservice Worker {"]),
    "component W for Worker per m: MsgKey { on jobs?Job(b) { send jobs!Ack }  on more?Go { } }"), name: "a reply owed on another port" },
];
const random = (n: number): Program[] => Array.from({ length: n }, (_x, i) => generateBroker(70_000 + i, { time: 0, loss: 0.7, small: true })).filter((g) => !g.has.includes("time")).map((g) => load(`random program ${g.seed}`, g.svc, g.comp));
const fromCorpus = [...corpus().filter((p) => p.service.broker), ...brokerPrograms()];
const NODES = 500, all = [...DIRECTED, ...fromCorpus, ...random(140)];
console.log(`[Theorem F1: no run of F9 is lost; Lemma F2: the deliveries are bounded; graphs up to ${NODES} nodes]`);
{
  let graphs = 0, nodes = 0, more = 0, bounds = 0, most = 0;
  const wrong: string[] = [];
  for (const p of all) {
    const f1 = nothingLost(p, NODES), f2 = bounded(p, NODES);
    if (f1) { graphs++; nodes += f1.nodes; more += f1.more; if (f1.bad) wrong.push(`${p.name}: ${f1.bad}`); }
    if (f2) { if (p.service.ports.some((q) => p.service.broker?.[q.name]?.deadLetter !== undefined)) bounds++; most = Math.max(most, f2.most); if (f2.bad) wrong.push(`${p.name}: ${f2.bad}`); }
  }
  line(!wrong.length && graphs > 60 && more > 100, `F1 on ${graphs} graphs, ${nodes} nodes, ${more} of them with a step that F9 has not${wrong.length ? `; ${wrong[0].slice(0, 400)}` : ""}`);
  line(!wrong.length && bounds > 40 && most >= 2, `F2 on ${bounds} graphs of programs with dead_letter, up to ${most} copies or Nacks of one message`);
}

// ------------------------------------------------------------------ the review
/** The programs whose output changes with F9' (docs/design/f9-redelivery-proof.md, section 5): F9, then each part, then both. */
const CHANGES: Record<string, [f9: string, acked: string, counts: string, both: string]> = {
  "brokers.ts: the design's Worker (loss 1)": ["proved, 90 states, 332 transitions", "proved, 2864 states, 9621 transitions", "proved, 90 states, 332 transitions", "proved, 2864 states, 9621 transitions"],
};
const BIG = args.includes("--review") ? 300_000 : 5_000;
console.log(`[the review: the outputs that F9' changes, of the programs of up to ${BIG} states]`);
{
  let compared = 0, over = 0;
  const wrong: string[] = [], found: string[] = [];
  for (const p of fromCorpus) {
    const f9 = checked(p, BIG);
    if (f9.result === "inconclusive") { over++; continue; }
    compared++;
    const others = [ACKED, COUNTS, BOTH].map((parts) => checked(withF9Prime(p, parts), BIG)), want = CHANGES[p.name];
    const change = others.some((r) => JSON.stringify(r) !== JSON.stringify(f9));
    if (change) found.push(p.name);
    if (change !== !!want) wrong.push(`${p.name}: ${change ? `changes, and is not listed (${[f9, ...others].map(show).join(" / ")})` : "is listed, and does not change"}`);
    else if (want && [f9, ...others].map(show).join("|") !== want.join("|")) wrong.push(`${p.name}: ${[f9, ...others].map(show).join(" / ")}`);
  }
  line(!wrong.length && found.length === Object.keys(CHANGES).length && compared >= 20, `${compared} programs compared byte for byte, ${over} above the bound; changed: ${found.join(", ")}${wrong.length ? `; ${wrong.join("; ")}` : ""}`);
}

// ------------------------------------------------------------------ mutations
console.log("[mutations of F9' in src/run/step.ts]");
{
  const file = "run/step.ts" as const, named = (n: string) => { const p = DIRECTED.find((x) => x.name === n); if (!p) throw new Error(`no program is named '${n}'`); return p; };
  /** what each mutant must fail: a run by its name, F1 or F2 on a program, or the end of the search with `loss any` */
  type Gate = { run: string } | { f1: string } | { f2: string } | { ends: string };
  const LOST = "a lost Ack, no dedup: the message comes again, and the handler runs", DUP = "OI-8 with dup alone", REPLAY = "OI-8 with redeliver: a Nack replayed counts, and the second delivery dead-letters";
  const M: [name: string, from: string, to: string, by: Gate][] = [
    ["none (the control)", "const awaits = (c: Conv): boolean =>", "const awaits = (c: Conv): boolean =>", { run: LOST }],
    ["the message forgotten when the component sends its Ack", "c.rd = copyOf(c.rd); else delete c.rd;", "delete c.rd; else delete c.rd;", { run: LOST }],
    ["the conversation removed with a lost Ack", "x.co.length || x.rd?.d)", "x.co.length)", { run: LOST }],
    ["the taking of the Ack does not end the redeliveries", 'if (m.m === "Ack" && c.rd?.d) { delete c.rd; delete c.nk; }', "", { run: "an Ack taken: no redelivery" }],
    ["a kept conversation takes room", "if (open.length < this.cap(i)) {", "if (cs.length < this.cap(i)) {", { f1: "a per component" }],
    ["the key of a kept conversation opens no other", "!open.some((c) => c.k === v)", "!cs.some((c) => c.k === v)", { f1: "the key again, with another body" }],
    ["a kept conversation counts in checkState", "all.some(awaits) ? all.filter((c) => !awaits(c)) : all", "all", { f1: "a reply owed on another port" }],
    ["every kept conversation is kept", "if (c && awaits(c) && cs.filter(awaits).length > this.cap(i)) delete c.rd;", "", { ends: "loss any, one body" }],
    ["a replayed Nack not counted", 'if (conv && this.spent(p.name, conv) && rec.r.some((x) => x.m === "Nack"))', "if (conv && !conv)", { run: REPLAY }],
    ["a copy's delivery not counted", "Math.min(bk.deadLetter, (conv.nk ?? 0) + 1)", "Math.max(1, conv.nk ?? 0)", { run: DUP }],
    ["a redelivery past the bound", "(awaits(c) || !this.spent(port, c))", "(awaits(c) || true)", { f2: "no reply: the message is not delivered a third time" }],
    ["no dead letter when every Ack was lost", "if (this.spent(p.name, c)) { // F9'", "if (this.spent(p.name, c) && !awaits(c)) { // F9'", { run: "both parts: every Ack lost, and the broker gives up at the bound" }],
  ];
  const fails = (by: Gate, make?: (q: Program) => Explorer): string | null => {
    if ("run" in by) { const r = RUNS.find((x) => x.name === by.run); if (!r) throw new Error(`no run is named '${by.run}'`); return wrongRun(r, make); }
    if ("f1" in by) { const g = nothingLost(named(by.f1), 3_000, make); return g ? g.bad : "too many nodes"; }
    if ("f2" in by) { const g = bounded(named(by.f2), 3_000, make); return g ? g.bad : "too many nodes"; }
    return graph((make ?? ((q) => new Explorer(q)))(withF9Prime(named(by.ends), ACKED)), 400) ? null : "the search does not end";
  };
  line(M.every(([, , , by]) => fails(by) === null), "the code as it is passes the gate of every mutation");
  const list = M.map(([name, from, to]): Mutation => ({ name, file, from, to }));
  // (the redelivery past the bound is refused by the step as well as by the list of the actions)
  list.find((m) => m.name === "a redelivery past the bound")!.also = [["(this.spent(p.name, c) && !awaits(c))) throw", "false) throw"], ["if (this.spent(p.name, c)) { // F9'", "if (this.spent(p.name, c) && awaits(c)) { // F9'"]];
  await eachMutant(list, async (m, _check, loadFile) => {
    const { Semantics } = (await loadFile(file)) as { Semantics: ConstructorParameters<typeof Explorer>[1] };
    const by = M.find(([n]) => n === m.name)![3];
    let bad: string | null;
    try { bad = fails(by, (q) => new Explorer(q, Semantics)); } catch (e) { bad = (e as Error).message; }
    const control = m.name.startsWith("none");
    line((bad === null) === control, `${m.name}: ${control ? "passes" : bad === null ? "NOT FOUND" : `fails ${Object.entries(by)[0].join(" '")}': ${bad.slice(0, 140)}`}`);
  }, true, false);
}
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
