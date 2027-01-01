// The ledger of a broker (docs/design/f9-redelivery-proof.md): the step function against a model written apart from it, the search
// against the one that forgets nothing, the bound of the conversations against no bound, and mutations of each rule.
//   --long                more random programs, and the programs whose check takes seconds and catches no mutant alone (SLOW)
//   --count N, --seed S   random programs for each part (default 12, with --long 40), and the first seed
//   --find                every mutation on every program: the list of what finds it
import fs from "node:fs";
import { parseArgs } from "node:util";
import { runComponent, type OracleResult } from "../src/check/oracle.js";
import { check, key, met as columns } from "./search-alone.js";
import { disposePools, parStats } from "../src/check/par.js";
import { Renderer } from "../src/run/render.js";
import { Semantics, searchHooks, withAck } from "../src/run/step.js";
import { corpus } from "./broker-corpus.js";
import { alike, apart, returns, days, ANSWERS, answers, belled, bounds, type Check, coming, dated, follow, follows, frontend, hooked, keptAcks, kind, moved, saved, savedTwice, settled, speaksFirst, letters, LETTERS, marks, MARKS, model, rests, MODES, named, notes, NOTES, ordered, parallel, program, programs, replayed, seconds, spoken, SPOKEN, tardy, texts, told, twice, twoPorts, unhurried, walks, WHOLE, wide, words, WORDS } from "./broker-gates.js";
import { ledgerPrograms, type LedgerProgram } from "./broker-ledger-programs.js";
import { generateBroker, generateReplies } from "./broker-random.js";
import { eachMutant, type Mutation } from "./mutant.js";

const { values: args } = parseArgs({ options: { long: { type: "boolean", default: false }, count: { type: "string" }, seed: { type: "string", default: "1" }, find: { type: "boolean", default: false } } });
const long = args.long, count = Number(args.count ?? (long || args.find ? 40 : 12)), seed = Number(args.seed);
let passes = 0, failures = 0;
const line = (ok: boolean, what: string): void => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

// ------------------------------------------------------------------ the parts
// What the default runs. test/differential/sweep-broker.ts says which case catches each mutant of the step function: the default has each random program that
// caught one first (KNOWN), and every program written by hand but SLOW. More random programs are more of the same cases, so they are under --long.
const KNOWN = { rests: [4, 32, 37], named: [21, 32], dated: [11], made: [13, 14, 20, 23, 29, 32, 39, 47, 49, 53, 55, 59, 60], wide: [7, 47, 56, 91, 105, 148, 3091], model: [16, 17, 19, 21, 22, 26, 28, 29], records: [35, 51, 52, 55], saved: [9, 16, 24, 32, 63], settled: [226] }; // (3091: a copy left on its way, taken out of order while its job waits)
/** A search of 10 s in both modes: `alike` has what it shows (rule 3, of messages alike that wait), and the walks still run it */
const SLOW = new Set(["four messages alike wait at once"]);
/** Runs with several answers on their way, whose sets of states take seconds for each: the runs of the other parts have these programs */
const SLOW_ALONE = new Set(["a component that speaks first to a key that the broker keeps", "a kept message is sent again", "an answer overtakes another: order none", "two reorders are two"]);
/** Two searches at each of many limits, of 8 s and more for each program: the five others with a second search show the same */
const SLOW_TOLD = new Set(["a key that only a body names: another job of it is no run", "the same, as a property", "a violation that the first search meets and cannot show"]);
const seeds = Array.from({ length: count }, (_x, i) => seed + i), upTo = (n: number, known: readonly number[] = []) => [...new Set([...Array.from({ length: n }, (_x, i) => seed + i), ...known])], first = <T>(xs: readonly T[], f: (x: T) => string | null): string | null => { for (const x of xs) { const w = f(x); if (w) return w; } return null; };
const RETURNS = ledgerPrograms.filter((p) => p.second), SOME = RETURNS.filter((p) => !p.name.startsWith("four")), WIDE = SOME.filter((p) => !p.svc.includes("time {")).slice(0, args.find ? undefined : 3); // (with time the search uses no worker here)
const timed = <T>(what: string, f: () => T): T => { const t = Date.now(), r = f(); console.log(`       (${what}: ${((Date.now() - t) / 1000).toFixed(1)} s)`); return r; };
if (!args.find) {
  console.log("[the programs of the proof, in both modes, their counterexamples by viz run]");
  /** a program of a broker's generators, as the sweep numbers them */
  const made = (n: number) => ({ name: `a broker's program ${n}`, ...(n % 2 ? generateReplies : generateBroker)(n) });
  timed("programs", () => { for (const p of ledgerPrograms) if (long || !SLOW.has(p.name)) { const w = programs(check, p); line(!w, `${p.name}: ${w ?? p.want.join(" or ")}`); } });
  { // what a user is told of these: no proof, as their contracts do not keep the conditions of docs/design/f9-redelivery-proof.md, 4.3 (search-alone.ts asks `viz check` first, for every program here, the random ones too)
    const NOT_PROVED = ["an answer after another, in order", "one reorder is one overtaking", "late Ack: the component may speak first", "the same, of a job with a record", "the peer's side is where no Ack is taken: with the Ack the message is settled, and it is back at the start",
      "answer_in_time: a broker that refuses the Ack for ever", "each message has its own count: the first Nack of a job, after another job of the key had a Nack, is not its last", "to come: a job that the component would reject is given up in the end",
      "rule 12: a client is answered once the next message of the key came", "rule 12: the Ack given again overtakes the first"];
    const got = ledgerPrograms.filter((p) => columns.notProved.has(key(p.svc, p.comp))).map((p) => p.name); line(JSON.stringify([...got].sort()) === JSON.stringify([...NOT_PROVED].sort()), `viz check says inconclusive, limit.broker_client_side, on ${got.length} programs, and the search alone proves them${JSON.stringify([...got].sort()) === JSON.stringify([...NOT_PROVED].sort()) ? "" : `; ${JSON.stringify(got)}`}`); }
  { const w = timed("states", () => first([...SOME.filter((p) => long || !SLOW_TOLD.has(p.name)), ...ledgerPrograms.filter((p, i) => !p.second && i % (long ? 8 : 24) === 0)], (p) => { const e = told(check, p); return e && `${p.name}: ${e}`; })); line(!w, `the number of states told is the least limit with that result${w ? `; ${w}` : ""}`); }
  { const w = timed("workers", () => first(long ? WIDE : WIDE.slice(0, 1), (p) => { const e = parallel(check, p); return e && `${p.name}: ${e}`; })); line(!w, `${long ? WIDE.length : 1} programs with a second search: the same output with two workers${w ? `; ${w}` : ""}`); }
  { const w = texts(ledgerPrograms.find((p) => p.name === "a kept message is sent again")!); line(!w, `the texts of a message that comes back without its key${w ? `; ${w}` : ""}`); }
  console.log("[the model written apart, and the step function]");
  { const w = timed("rests", () => first(upTo(count, KNOWN.rests), (n) => rests(n))); line(!w, `${upTo(count, KNOWN.rests).length} random programs that can come to rest beside a late Ack: the same deadlocks${w ? `; ${w}` : ""}`); }
  { const w = timed("model", () => first(upTo(count, KNOWN.model), (n) => model(n))); line(!w, `${upTo(count, KNOWN.model).length} random programs: the same sequences of events${w ? `; ${w}` : ""}`); }
  { const met = { again: 0, second: [] as number[] }, ns = upTo(count, KNOWN.records), w = timed("records", () => first(ns, (n) => keptAcks(n, Semantics, searchHooks, met)));
    line(!w && met.again >= ns.length / 3 && [35, 51, 55].every((n) => met.second.includes(n)), `${ns.length} random programs whose records take the Ack of a later step (rule 12): the same sequences of events and of answers given again; ${met.again} give such an Ack again, and ${met.second.length} the Ack of the first step after a second one${w ? `; ${w}` : ""}`); }
  { const met = moved(), ns = upTo(5 * count, KNOWN.settled), w = timed("settled", () => first(ns, (n) => settled(n, Semantics, met)) ?? speaksFirst());
    line(!w && [met.later, met.many, met.dups, met.above, met.held, met.never, met.marks, met.first, met.more].every((x) => x > 0), `Lemma C, played on ${met.runs} random runs: the same events and the same end, within the bound; ${met.above} were above it, ${met.later} have a later answer taken first (${met.held} one after a redelivery that the component held), ${met.never} a redelivery that is lost, ${met.many} three answers or more at once, ${met.dups} a dup, ${met.marks} a loss saved; the client opens ${met.first} conversations within it where the component may speak first, and ${met.more} other states there are above it${w ? `; ${w.slice(0, 900)}` : ""}`);
    for (const how of ["before the arrival", "from the dup", "at every moment"] as const) line(upTo(200, []).some((n) => settled(n, Semantics, moved(), how) !== null), `Lemma C read as "${how}" fails`); }
  { const met = { lost: [] as number[], dead: [] as number[], other: [] as number[], per: [] as number[], limit: 0 }, ns = upTo(count, KNOWN.saved), w = timed("saved", () => first(ns, (n) => saved(n, check, met)) ?? savedTwice());
    line(!w && KNOWN.saved.every((n) => met.dead.includes(n)) && met.other.includes(9) && met.per.length > 0, `one loss less: the search has the verdict of all the states of ${ns.length} programs (${met.limit} not to the end; ${met.per.length} that lose a late Ack so are of a component per key); ${met.dead.length} have a deadlock right after a late Ack that is lost behind a stale answer, and so have two ports${w ? `; ${w.slice(0, 900)}` : ""}`); }
  console.log("[what is still to come: checkState, and the actions enabled]");
  for (const [what, ps, least] of [
    ["the examples, the cases and the programs of the proof", [...corpus(), ...ledgerPrograms], 100],
    ["the programs of the table", fs.readFileSync(new URL("./broker-table.jsonl", import.meta.url), "utf8").trim().split("\n").map((x) => JSON.parse(x) as { name: string; svc: string; comp: string }).filter((_x, i) => i % 4 === seed % 4), 15],
    ["random programs of two ports", Array.from({ length: count * 6 }, (_x, i) => twoPorts(seed + i)), count],
    ["random programs of other generators", [...upTo(count, KNOWN.made).map(made), ...seeds.map(frontend)], count / 4],
    ["random programs whose answers come late", seeds.map(tardy), 0], ["the same with a time, a component `per` key or three ports with a broker", seeds.map(apart), 0],
  ] as const) {
    const n = { states: 0, rest: 0, stuck: 0, refused: 0 }, w = timed("to come", () => first([...ps.entries()], ([i, p]) => { const e = coming(check, Semantics, p, n, 400, MODES[i % 2]); return e && `${p.name}: ${e}`; }));
    line(!w && n.rest >= least && n.refused < ps.length / 4, `${ps.length} ${what}, ${n.refused} refused by the types: the same in ${n.states} states, ${n.rest} of them with nothing to come, ${n.stuck} with a message that has no place${w ? `; ${w.slice(0, 700)}` : ""}`);
  }
  console.log("[a trace of the search in which nothing returns is one of viz run]");
  { const p = ledgerPrograms.find((x) => x.name === "dedup: three refused jobs are given up, and no more")!, r = runComponent(p.svc, p.comp, { trace: [] }) as { enabled?: { type: string }[] }, n = r.enabled?.filter((x) => x.type === "env_send").length;
    line(n === 1, `the list of a run has the opening of a keyed port once, with no key (${n})`); }
  { const n = { steps: 0, kept: 0 }, w = spoken(Semantics, n); line(!w && n.steps === SPOKEN.length - 2, `a component that speaks first to a key that the broker keeps: ${n.steps} steps, and no other job of that key${w ? `; ${w}` : ""}`); }
  for (const [what, ps] of [
    ["the programs of the proof", ledgerPrograms], ["random programs with keys in their bodies", upTo(count * 5, KNOWN.named).map(named)],
    ["random programs with an instant or a value of a timeline in each job", Array.from({ length: count * 4 }, (_x, i) => dated(seed + i))],
    ["random programs", seeds.map(program)], ["random programs whose answers come late", seeds.map(tardy)], ["programs of a broker's generators", upTo(count * 2, KNOWN.made).map(made)],
  ] as const) {
    const n = { steps: 0, kept: 0 }, w = timed("walks", () => first(ps as readonly { name: string; svc: string; comp: string }[], (p) => walks(Semantics, p, n)));
    line(!w && n.steps > ps.length * 20 && (!what.includes("keys in their bodies") || n.kept > count), `${ps.length} ${what}: ${n.steps} steps, ${n.kept} with a key alone, whose return was left out${w ? `; ${w.slice(0, 900)}` : ""}`);
    const m = { steps: 0, kept: 0 }, v = timed("runs", () => first(ps as readonly { name: string; svc: string; comp: string }[], (p) => follows(Semantics, p, m)));
    line(!v && m.steps > ps.length * 20 && m.kept > ps.length, `the other way, runs of viz run: ${m.steps} steps, each one of the search too, ${m.kept} of them a return${v ? `; ${v.slice(0, 900)}` : ""}`);
  }
  { const w = unhurried(Semantics); line(!w, `with an Ack on its way, viz run has every action, and the search that one alone${w ? `; ${w}` : ""}`); }
  { const w = answers(Semantics, runComponent); line(!w, `${ANSWERS.length} runs and a timer: the time of a delivery may end before the Ack of a later step, and before no other answer; and that Ack may come after all${w ? `; ${w}` : ""}`); }
  { const w = marks(Semantics); line(!w, `${MARKS.length} runs: whether the late Ack of a job that comes back may still come${w ? `; ${w}` : ""}`); }
  { const w = words(Semantics); line(!w, `${WORDS.length} runs: what each step says of its message, and what is left after it${w ? `; ${w}` : ""}`); }
  for (const [by, need] of NOTES) { const w = notes(ledgerPrograms.find((p) => p.name === by)!, need); line(!w, `${need === "key" ? "the key of a forgotten message is noted only while no conversation has it" : "of the messages alike that wait, the search keeps no more than it counts"}${w ? `; ${w}` : ""}`); }
  { const ps = ledgerPrograms.filter((p) => /^(an order|answer_in_time|rule 12): |of a job with a record$/.test(p.name) && p.want[0] === "proved" && !p.name.includes("a Nack of a later step")), named = ps.filter((p) => ((check(p.svc, p.comp, {}) as { assumes?: { assumption: string }[] }).assumes ?? []).some((x) => x.assumption === "answer_in_time"));
    line(ps.length === 10 && named.length === 10, `a proof that an Ack in time gives names that assumption, also before the last delivery, without dead_letter, with loss any, and where a record gives the Ack of a later step again (${named.length} of ${ps.length})`); }
  { const p = ledgerPrograms.find((x) => x.name === "late Ack: the component may speak first")!, of = () => check(p.svc, p.comp, { maxStates: 5_000 }) as OracleResult & { states?: number }, r = of(), w = hooked({ forget: false }, of);
    line(r.result === "proved" && w.result === "proved" && r.states === w.states, `where the component may speak first the search forgets no job: ${r.states} states, and ${w.states} in the one that forgets nothing`); }
  { const none = [{ p: 0, k: "k", id: 1, r: [{ m: "Nack", a: [] }] }], one = withAck(none, 0, "k", 1, []);
    line(one[0].r.map((m) => m.m).join() === "Nack,Ack" && none[0].r.length === 1 && withAck(one, 0, "k", 1, []) === one && withAck(none, 0, "k", 2, []) === none && withAck(none, 0, "j", 1, []) === none, "rule 12: a record takes one Ack of a later step, behind what it has, and no other record does"); }
  { const w = replayed(Semantics); line(!w, `a job that comes again too late is answered by its record${w ? `; ${w}` : ""}`); }
  { const n = { none: 0, some: 0 }, w = bounds(Semantics, n); line(!w && n.none > 100 && n.some > 100, `the bound of the conversations in progress: ${n.some} contracts have one, and ${n.none}, where a message may cross the last answers, none${w ? `; ${w}` : ""}`); }
  { const w = alike(Semantics); line(!w, `of the messages alike that wait, as many come back as there are, and no more${w ? `; ${w}` : ""}`); }
  { const w = returns(Semantics); line(!w, `a message forgotten whole comes back only where there is room, and its key is known in each place; one kept without its key leaves those beside it as they were${w ? `; ${w}` : ""}`); }
  { const w = days(runComponent); line(!w, `a run with a date clock: its first unit, and the end of it${w ? `; ${w}` : ""}`); }
  { const n = { all: 0, broke: 0 }, w = timed("letters", () => first([...LETTERS, ...ledgerPrograms, ...seeds.map(twoPorts), ...seeds.map(dated)] as readonly { name: string; svc: string; comp: string }[], (p) => letters(Semantics, p, n)));
    line(!w && n.broke > 100, `${n.all} dead letters as the runtime takes them, ${n.broke} of them break a property: the event, the state and the monitors of the search's own step${w ? `; ${w.slice(0, 900)}` : ""}`); }
  console.log("[a run of viz run, which shares none of the search's shortcuts, is one of the search]");
  const few = upTo(Math.ceil(count / 2));
  for (const [what, ps] of [
    ["the programs of the proof", ledgerPrograms.filter((p) => long || !SLOW_ALONE.has(p.name))], ["random programs with keys in their bodies", few.map(named)], ["random programs with an instant or a value of a timeline in each job", few.map(dated)], ["random programs", few.map(program)],
    ["programs with a bell", few.map(belled)], ["random programs whose answers come late", few.map(tardy)], ["the same with a time, a component `per` key or three ports with a broker", few.map(apart)], ["random programs of two ports", few.map(twoPorts)], ["programs of a broker's generators", seeds.map(made)],
  ] as const) {
    const n = { steps: 0, kept: 0, left: 0 }, w = timed("runs", () => first(ps as readonly { name: string; svc: string; comp: string }[], (p) => follows(Semantics, p, n, true)));
    line(!w && n.steps > ps.length * 100 && n.left < ps.length * 4, `${ps.length} ${what}: ${n.steps} steps, each one of the search too, ${n.kept} of them a return; ${n.left} runs left where the answers on their way give too many states${w ? `; ${w.slice(0, 900)}` : ""}`);
  }
  {
    const ns = upTo(long ? count : 2, KNOWN.wide), w = timed("wide", () => first(ns, (n) => wide(n)));
    line(!w, `${ns.length} setups with more keys, copies and answers out of order: the model and the step function have the same traces${w ? `; ${w.slice(0, 900)}` : ""}`);
    const os = upTo(long ? count : 6), v = timed("ordered", () => first(os, (n) => ordered(n)));
    line(!v, `${os.length} setups with a reorder and jobs of two texts in a queue of four: the same${v ? `; ${v.slice(0, 900)}` : ""}`);
    const met = { n: 0 }, u = timed("seconds", () => first(upTo(12), (n) => seconds(n, Semantics, met)));
    line(!u && met.n > 50, `in ${met.n} queues whose first two messages have the same text, the second may be taken too${u ? `; ${u.slice(0, 900)}` : ""}`);
  }
  console.log("[the search, and one that forgets nothing, takes nothing first and has no bound]");
  // (the search that forgets nothing often has no end: then a proof is compared with the states it had, and a violation there is the failure)
  const both = (ps: LedgerProgram[], what: string, hooks: Partial<typeof searchHooks>, least: number, max: number): void => timed(what, () => {
    const met = new Map<string, number>(), wrong: string[] = [];
    for (const [i, p] of ps.entries()) {
      const { k, a, wrong: w } = twice(check, Semantics, p, hooks, max, MODES[i % 2]);
      met.set(k, (met.get(k) ?? 0) + 1);
      if (w || a.startsWith("error")) wrong.push(`${p.name}: ${w ?? a}`);
    }
    const ended = [...met].filter(([k]) => !/^(limit|no result|different|two violations)/.test(k)).reduce((n, [, x]) => n + x, 0);
    line(!wrong.length && ended >= least, `${ps.length} ${what}: ${[...met].map(([k, n]) => `${k} ${n}`).join(", ")}${wrong.length ? `; ${wrong[0]}` : ""}`);
  });
  const some = upTo(long ? count : 6), least = (x: number) => Math.floor(some.length * x);
  both(some.map(program), "random programs", WHOLE, least(0.3), 2_500);
  both(upTo(long ? count * 2 : 8).map((n) => ({ ...named(n), want: [] })), "random programs with keys in their bodies", WHOLE, least(0.3), 2_500);
  both(upTo(long ? count : 4, KNOWN.dated).map(dated), "random programs with an instant or a value of a timeline in each job", WHOLE, least(0.1), 2_500);
  both(some.map(tardy), "random programs whose answers come late", WHOLE, least(0.3), 2_500);
  both(few.map(apart), "the same with a time, a component `per` key or three ports with a broker", WHOLE, 0, 1_000);
  both(some.map(belled), "programs with a bell, with the bound and without", { room: Infinity }, least(0.3), 2_500);
}

// ------------------------------------------------------------------ mutations
{
  const S = "run/step.ts" as const, K = "check/keyed.ts" as const;
  type Gate = "walk" | "alike" | "returns" | "follow" | "coming" | "programs" | "bound" | "told" | "parallel" | "model" | "rests" | "days" | "texts" | "twice" | "answers" | "words" | "marks" | "seconds" | "records" | "settled" | "saved";
  const M: (Mutation & { gate?: Gate; by: string | number })[] = [
    { name: "rule 0: a message with an instant is kept whole", file: S, from: "if (!awaits(c) || (c.k !== null && named.has(c.k as string)))", to: "if (!awaits(c) || (c.k !== null && (named.has(c.k as string) || fields.some((f) => f.type.k === \"time\"))))", by: "R0: an instant, always Ack" },
    { name: "rule 0: a message with a timeline value does not come back", file: S, from: "      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", to: "      if (fields.some((f) => f.type.k === \"timeline\")) continue;\n      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", gate: "follow", by: "a dated job, 7" },
    { name: "rule 0: a message with an instant does not come back", file: S, from: "      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", to: "      if (fields.some((f) => f.type.k === \"time\")) continue;\n      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", gate: "follow", by: "a dated job, 14" },
    { name: "rule 1: a key in the state is forgotten too", file: S, from: "(c.k !== null && named.has(c.k as string))", to: "false", by: "dedup: each refusal once" },
    { name: "rule 2: always forgotten whole (dead letters seen)", file: S, from: "if (!this.deadSeen(p.name) && (next", to: "if ((next", by: "2 jobs refused, at most 1 dead letters" },
    { name: "rule 2: comes back only with the first delivery", file: S, from: "to(n ?? 0).slice(1)", to: "to(n ?? 0).slice(9)", by: "a new body after a dead letter that nobody saw" },
    { name: "the same, by the search that forgets nothing", file: S, from: "to(n ?? 0).slice(1)", to: "to(n ?? 0).slice(9)", gate: "twice", by: "the same, and a queue that is full after more steps" },
    { name: "rule 3: no 'more than many'", file: S, from: "of n > searchHooks.many ? [false, true] : [false]", to: "of [false]", gate: "alike", by: "4 alike" },
    { name: "rule 3: the count of deliveries is not kept", file: S, from: "d: Conv = c.k === null ? c : { ...c, k: null,", to: "d: Conv = c.k === null ? c : { ...c, k: null, nk: c.nk && 1,", by: "the count of the waiting messages, one refusal more" },
    { name: "rule 3: the bool fields are not kept", file: S, from: "named1(fields[k].type) ? null : v", to: "named1(fields[k].type) ? null : fields[k].type.k === \"bool\" ? true : v", by: "a bool comes back as it was, refused twice" },
    { name: "rule 3: the record of dedup is not kept", file: S, from: "r === rec ? { ...r, k: null,", to: "r === rec ? { ...r, k: \"gone\",", by: "dedup: a redelivery answered from the record, with a body" },
    { name: "rule 6: the key of a forgotten message is not kept", file: S, from: "(s.wk ??= this.ports.map(() => []))[i].push(c.k);", to: "", by: "a key that only a body names: another job of it is no run" },
    { name: "the same, by the walks", file: S, from: "(s.wk ??= this.ports.map(() => []))[i].push(c.k);", to: "", gate: "walk", by: 2 },
    { name: "rule 6: only a key that no waiting message has in its body is kept", file: S, from: "const present = opaqueIn({ ...s, uk: null, wk: null, fg: null });", to: "const present = opaqueIn({ ...s, uk: null, wk: null, fg: null, cv: s.cv!.map((cs) => cs.filter((c) => !awaits(c))) });", gate: "walk", by: 2 },
    { name: "rule 6: the key goes from every port with a conversation of it on one", file: S, from: "present.has(k as string) && !s.cv![i].some((c) => c.k === k)", to: "present.has(k as string) && !s.cv!.some((cs) => cs.some((c) => c.k === k))", gate: "walk", by: 62 },
    { name: "rule 7: the key of a forgotten message is not offered", file: S, from: "else if (this.hasKey(s, i, k)) sends(", to: "else if (false) sends(", by: "a key that only a body names: its own job comes back" },
    { name: "rule 7: the new message is no return", file: S, from: "{ ...this.keyProp(i, k), from: -1 }", to: "this.keyProp(i, k)", also: [["if (n.wk?.[i].includes(key!) && a.from === undefined) throw", "if (false) throw"]], by: "a key that only a body names: another job of it is no run" },
    { name: "rule 7: a name in the body of a waiting message is no key", file: S, from: "[...c.ci, ...c.co, c.last, c.rd].some((m) => inMsg(j, m))", to: "[...c.ci, ...c.co].some((m) => inMsg(j, m))", by: "a key that the body of a waiting message names comes back before that message" },
    { name: "rule 7: a goal reached by a return needs no run without dead_letter", file: K, from: "some((b) => b.redeliver || b.deadLetter !== undefined)", to: "some((b) => b.deadLetter !== undefined)", by: "a key that only a body names: another job of it is no run" },
    { name: "Lemma X: also where the component speaks first", file: S, from: "&& ![...p.contract.trans.get(p.contract.initial)!.keys()].some((dm) => dm[0] === Semantics.peerRecvDir(p))", to: "", gate: "walk", by: SPOKEN[0] },
    { name: "Lemma T: also where the first message is the component's", file: S, from: "first.length === 1 && dm[0] === \"?\" && ", to: "first.length === 1 && ", gate: "follow", by: "the component alone speaks first, and gives the answer too" },
    { name: "Lemma S: a late copy of a forgotten message asks for a place", file: S, from: "if (dup) for (const x of n", to: "if (dup && !this.held(s, i, null)) for (const x of n", gate: "follow", by: "a late copy needs no place" },
    { name: "Lemma S: no late copy of a message whose last Nack was taken", file: S, from: "for (const x of n !== undefined ? to(n + 1) : [{}])", to: "for (const x of n !== undefined ? to(n) : [{}])", gate: "follow", by: 45 },
    { name: "Lemma S: a delivery that came back is no copy", file: S, from: "ci: type === \"redeliver\" ? [copyOf(m)] : []", to: "ci: type === \"redeliver\" ? [m] : []", gate: "follow", by: 751 },
    { name: "Lemma S: the peer's side is never back at the start", file: S, from: "ways.push({ type: \"resend\", ...x, start: true });", to: "void 0;", gate: "follow", by: 45 },
    { name: "Lemma R: no new message after a give-up that nobody saw", file: "check/waiting.ts", from: "if (plain) return plain;", to: "return plain;", by: "a new job of a key that only a body names, after a give-up that nobody saw" },
    { name: "rule 4: the key is always a new one", file: S, from: "v === fresh || (present.has(v as string)", to: "v === fresh || (false && present.has(v as string)", by: "a violation that only a wrong name gives: the second search proves" },
    { name: "rule 4: also a key that a property watches", file: S, from: "&& !watched.has(v) &&", to: "&&", by: "a watched key is not the key of a forgotten one" },
    { name: "rule 4: also a key of an open conversation", file: S, from: "&& !s.cv![i].some((c) => c.k === v)", to: "", by: "a new body after a dead letter that nobody saw" },
    { name: "c: only when nothing is on its way", file: S, from: "((!c.ci.length && !c.co.length) || this.due(this.ports[i].name, c) || this.budget(s, \"dup\", i) >= 0)", to: "(!c.ci.length && !c.co.length)", by: "the give-up overtakes the job" },
    { name: "c: past what is on its way, without a dup", file: S, from: "((!c.ci.length && !c.co.length) || this.due(this.ports[i].name, c) || this.budget(s, \"dup\", i) >= 0)", to: "true", by: "a violation that only a wrong name gives: the second search proves" },
    { name: "c: the dup is not spent", file: S, from: "if ((c.ci.length || c.co.length) && !this.due(p.name, c)) this.spend(n, this.budget(n, \"dup\", i));", to: "", by: "one dup is one overtaking" },
    { name: "A1: the message on its way holds the place of its own redelivery", file: S, from: "!(x === c && c.rd) && ", to: "", by: "the redelivery overtakes the job" },
    { name: "the last Nack: the give-up at the take", file: S, from: "rd: body(rd), nk: nk! + 1, ev: p.contract.initial });", to: "rd: body(rd), nk: nk! + 1, ev: p.contract.initial }); { const d = this.giveUp(i, c, this.keyProp(i, c.k)), v = this.observe(n, d); return v ? { k: \"violation\", kind: \"property\", property: v, state: n, events: [d] } : { k: \"ok\", state: n, events: [d], outcome: \"received\" }; }", by: "2 jobs refused, at most 1 dead letters" },
    { name: "the last Nack: what is on its way is not made stale", file: S, from: "            gone(c);\n            Object.assign", to: "            Object.assign", by: "an Ack after the last Nack says nothing" },
    { name: "no message of a key while the component works on the one given up", file: S, from: "if (this.maySend(s, i, c)) sends", to: "if (this.maySend(s, i, c) && !(this.brokerOf(port) && c.gu && c.o === 1)) sends", by: "a dead letter of a job that was never received" },
    { name: "the end of a job with no answer is not to come", file: S, from: "return this.due(p, c) || (!!c.rd && this.spent(p, c) &&", to: "return this.due(p, c) || (false && this.spent(p, c) &&", by: "the end of a job with no answer is still to come: its dead letter is owed" },
    { name: "the end of a job is to come with a delivery left", file: S, from: "return this.due(p, c) || (!!c.rd && this.spent(p, c) &&", to: "return this.due(p, c) || (!!c.rd &&", by: "with a delivery left, the broker may never send again" },
    { name: "with reads a state is not checked on arrival", file: K, from: "const c = stateFailure(s);\n      if (c) return c;", to: "const c = stateFailure(s);\n      if (c?.kind === \"runtime_error\") return c;", by: "a read in a state where an answer is owed" },
    { name: "a new message is to come also where the port has no place", file: S, from: "const can = (this.mayOpen(s, i) && (", to: "const can = (cs.length < this.cap(i) && (", by: "a silent component of all the keys: its place is taken, so nothing comes" },
    { name: "the same, by the model", file: S, from: "const can = (this.mayOpen(s, i) && (", to: "const can = (cs.length < this.cap(i) && (", gate: "model", by: 6 },
    { name: "a new message is to come under the key of one that the broker keeps, on an instance's port", file: S, from: "this.freeKey(s, i, this.kind[i] === \"inst\" ? s.ik! : null)", to: "!(this.kind[i] === \"inst\" && this.usedKey(s, i, s.ik))", by: "a client that waits, and a broker that need not send again" },
    { name: "the same, by the actions", file: S, from: "this.freeKey(s, i, this.kind[i] === \"inst\" ? s.ik! : null)", to: "!(this.kind[i] === \"inst\" && this.usedKey(s, i, s.ik))", gate: "coming", by: "a client that waits, and a broker that need not send again" },
    { name: "a used key is free, by the actions", file: S, from: "return !this.usedKey(s, i, k) && !s.cv![i].some((c) => c.k === k && c.rd); }", to: "return !s.cv![i].some((c) => c.k === k && c.rd); }", gate: "coming", by: "a frontend's program 19" },
    { name: "the last Nack: its end is not to come (obligation)", file: S, from: " || s.cv![i].some((c) => this.ends(i, c))) free", to: " ) free", by: "the end is still to come: an obligation" },
    { name: "the end of a message needs a place", file: S, from: "(c.o === 0 && !this.spent(p, c))", to: "c.o === 0", by: "an answered job given up at the cost of a dup, while another has the place" },
    { name: "the bound: max + 1 also with dup", file: S, from: "(n, f) => n + (f.kind === \"dup\"", to: "(n, f) => n + (false && f.kind === \"dup\"", by: "an answered job given up at the cost of a dup, while another has the place" },
    { name: "first: the settlement alone, with a loss left", file: S, from: "...(c.co[0].l || (c.rd && !c.co[0].g && this.budget(s, \"loss\", i) >= 0) ?", to: "...(false ?", by: "a lost Ack after a refusal" },
    { name: "first: only the loss of the answer", file: S, from: "return [take, ...(this", to: "return [...(this", by: "a lost Ack after a refusal" },
    { name: "first: also with a dup left", file: S, from: " || this.budget(s, \"dup\", i) >= 0) continue;", to: ") continue;", by: "an answered job given up at the cost of a dup, while another has the place" },
    { name: "a violation with a message that comes back is given as the search has it", file: K, from: "if (r.steps.some((x) => comesBack(x.act))) return real(", to: "if (false) return real(", by: "2 jobs refused, at most 1 dead letters" },
    { name: "a message that comes back is the last one sent, and no other", file: "check/waiting.ts", from: "  const go = (list", to: "  left = 3; const go = (list", by: "2 jobs refused, at most 1 dead letters" },
    { name: "a violation that no run gives ends the search", file: K, from: "if (unsures === known) return r;", to: "return r;", by: "a violation that only a wrong name gives: the second search proves" },
    { name: "no second search, and a proof is claimed", file: K, from: "  if (unsures) return again();\n", to: "", also: [["      if (unsures >= MISSES) return again();\n", ""]], by: "the key named after it was forgotten" },
    { name: "no second search for a goal", file: K, from: "    if (!sure) return again();\n", to: "", by: "a goal that only a wrong name reaches" },
    { name: "no second search for a goal, with time", file: K, from: "if (goalAt[i].every((id) => byReturn.has(id))) return again();", to: "", by: "the same with time" },
    { name: "the second search forgets too", file: K, from: "workers: undefined }, undefined, true);", to: "workers: undefined }, undefined, false);", by: "the same with time" },
    { name: "the text of a kept message that is sent again", file: "run/render.ts", from: "if (a.from !== undefined) return `FAULT", to: "if (false) return `FAULT", gate: "texts", by: "a kept message is sent again" },
    { name: "names of forgotten messages are used again", file: S, from: "    if (this.opts.noteForgotten) this.note(n, [key, ...values]);", to: "    ", by: "2 lost answers, at most 1 dead letters" },
    { name: "the ends of unseen messages are not added", file: "run/run.ts", from: "opts.ends && (a", to: "false && (a", by: "the ends of unseen messages: one message" },
    { name: "only one end is added", file: "run/run.ts", from: "{ const end = apply(a, []); if (end) return end; }\n    opts.atEnd", to: "{ const end = apply(a, []); if (end) return end; break; }\n    opts.atEnd", by: "the ends of unseen messages: two messages" },
    { name: "no ends in a plain counterexample", file: K, from: "{ trace: r.steps, maxStates, ends: atRest(r) }", to: "{ trace: r.steps, maxStates }", by: "the ends of unseen messages: one message" },
    { name: "no ends after a return", file: K, from: "{ ...how, maxStates, ends: atRest(f) }, (x)", to: "{ ...how, maxStates }, (x)", by: "the ends of unseen messages: after a message of another port came back" },
    { name: "no ends with time", file: K, from: "{ trace: acts, maxStates, ...how, ends: atRest(f) }", to: "{ trace: acts, maxStates, ...how }", by: "the ends of unseen messages: with time" },
    { name: "no ends for a deadlock", file: K, from: "f.kind === \"obligation\" || f.kind === \"deadlock\"", to: "f.kind === \"obligation\"", by: "a deadlock after the ends of unseen messages: one message" },
    { name: "no ends with a timeline", file: K, from: "{ trace: acts, maxStates, ends: atRest(f) }", to: "{ trace: acts, maxStates }", by: "the ends of unseen messages: with a timeline" },
    { name: "a date of a message that comes back is written as the search has it", file: K, from: "a.type === \"env_send\" || comesBack(a) ?", to: "a.type === \"env_send\" ?", by: "a message that comes back has a date" },
    { name: "the ends are given to viz run and not shown", file: K, from: "return { ...r, steps: ran.steps };", to: "return r;", by: "the ends of unseen messages: one message" },
    { name: "the bound: one less", file: S, from: "this.max(i) + (isDeliver(p) ? 0 : 1)", to: "this.max(i) + (isDeliver(p) ? 0 : 1) - 1", gate: "bound", by: 33 },
    { name: "rule 9: none", file: S, from: "const late = snd.msg === \"Ack\" && ", to: "const late = false && ", by: "an order: the Ack of a later step, and then the dead letter of its job" },
    { name: "rule 9: of a Nack too", file: S, from: "const late = snd.msg === \"Ack\" && ", to: "const late = ", gate: "answers", by: "late Ack: a Nack is none" },
    { name: "rule 9: of the last delivery alone", file: S, from: "!!c.rd && !(by", to: "this.spent(pj.name, c) && !(by", gate: "answers", by: "late Ack: of two deliveries" },
    { name: "rule 9: of the last delivery alone, by a verdict", file: S, from: "!!c.rd && !(by", to: "this.spent(pj.name, c) && !(by", by: "an order: two refusals after the Ack of a later step" },
    { name: "rule 9: only with a dead letter", file: S, from: "!!c.rd && !(by", to: "c.nk !== undefined && !(by", gate: "answers", by: "late Ack: no dead letter" },
    { name: "a job goes on with the count of the one before it", file: S, from: "deadLetter !== undefined) c.nk = 1; }", to: "deadLetter !== undefined) c.nk = (c.nk ?? 0) + 1; }", also: [["delete c.rd; delete c.nk;", "delete c.rd;"]], by: "each message has its own count: the first Nack of a job, after another job of the key had a Nack, is not its last" },
    { name: "rule 12: no record has the Ack of a later step", file: S, from: "late && !c.gu && pj.dedup ? withAck(", to: "late && !c.gu && pj.dedup && !this ? withAck(", by: "rule 12: the Ack comes behind a message that was sent after it" },
    { name: "to come: a port where only the component can send is no deadlock at rest", file: S, from: "(this.kind[i] === \"plain\" ? owes(p, s.mv[i]) :", to: "(this.kind[i] === \"plain\" ? false :", gate: "rests", by: 25 },
    { name: "to come: a message that waits without a mark counts", file: S, from: "if (!m?.l || this.held(s, i, c)) return false;", to: "if (!m || this.held(s, i, c)) return false;", gate: "saved", by: 24 },
    { name: "the bound leaves out the dup (Lemma C, played)", file: S, from: "(f.kind === \"dup\" && f.ports.includes(i) ? Number(f.n) : 0), this.max(i)", to: "0, this.max(i)", gate: "settled", by: 11 },
    { name: "the bound is one less (Lemma C, played)", file: S, from: "this.max(i) + (isDeliver(p) ? 0 : 1));", to: "this.max(i) - (isDeliver(p) ? 1 : 0));", gate: "settled", by: 11 },
    { name: "rule 12: no record has the Ack of a later step (random programs)", file: S, from: "late && !c.gu && pj.dedup ? withAck(", to: "late && !c.gu && pj.dedup && !this ? withAck(", gate: "records", by: 0 },
    { name: "rule 12: a second Ack goes into the record too", file: S, from: " && !r.r.some((m) => m.m === \"Ack\"));", to: ");", gate: "records", by: 51 },
    { name: "rule 12: sending the job again does nothing where the record has the Ack", file: S, from: "this.brokerOf(p.name)!.deadLetter !== undefined || p.dedup) return true;", to: "this.brokerOf(p.name)!.deadLetter !== undefined) return true;", by: "rule 12: a client is answered once the next message of the key came" },
    { name: "rule 12: the Ack does not have the id of its message", file: S, from: "...(kept !== done.dd ? { id: c.rd!.id } : {}),", to: "", by: "rule 12: the Ack given again overtakes the first" },
    { name: "rule 12: the one given again does not have it", file: S, from: "{ ...x, id: rec.id } : x));", to: "x : x));", by: "rule 12: the Ack given again overtakes the first" },
    { name: "rule 12: the Ack of the record is not given", file: S, from: "for (const x of rec.r) {", to: "for (const x of rec.r) if (rec.r.length < 1 || x !== rec.r.at(-1) || x.m !== \"Ack\") {", by: "rule 12: the Ack comes behind a message that was sent after it" },
    { name: "rule 9: with no broker too", file: S, from: "!!c.rd && !(by", to: "!(by", gate: "answers", by: "late Ack: no broker" },
    { name: "rule 9: of the step of the delivery too", file: S, from: " && !(by && by.i === j && (kind === \"exchange\" || by.key === key));", to: ";", gate: "answers", by: "late Ack: none, the step of the delivery answers" },
    { name: "rule 9: the step of another key is that of the delivery", file: S, from: "(kind === \"exchange\" || by.key === key)", to: "true", gate: "answers", by: "late Ack: the step of another job" },
    { name: "rule 9: the step of another port is that of the delivery", file: S, from: "by.i === j && (kind", to: "(kind", gate: "answers", by: "late Ack: another port with the key of the job" },
    { name: "rule 9: a timer's step is that of the delivery", file: S, from: "!(by && by.i === j", to: "!(!by || by.i === j", gate: "answers", by: "late Ack: a timer" },
    { name: "rule 9: a lost answer that is not late may still come", file: S, from: "if (late && c.rd) c.rd =", to: "if (c.rd) c.rd =", gate: "answers", by: "late Ack: the record of dedup answers" },
    { name: "the same, by the model", file: S, from: "if (late && c.rd) c.rd =", to: "if (c.rd) c.rd =", gate: "model", by: 9 },
    { name: "the second of two alike messages left out on a port with a broker", file: S, from: "apart(qu, !!this.brokerOf(port), f)", to: "apart(qu, false, f)", gate: "seconds", by: 2 },
    { name: "rule 9: it costs a loss", file: S, from: "const b = late ? -1 : this.budget(n, \"loss\", i);", to: "const b = this.budget(n, \"loss\", i);", gate: "answers", by: "late Ack: beside a loss" },
    { name: "rule 9: the Ack of a job that was given up too", file: S, from: "c.gu ? { g: 1 as const } : late ? { l: 1 as const } : {}", to: "late ? { l: 1 as const } : c.gu ? { g: 1 as const } : {}", gate: "answers", by: "late Ack: a later step" },
    { name: "rule 9: the give-up leaves the mark", file: S, from: "const { l: _l, ...x } = m; q[k] = { ...x, g: 1 };", to: "q[k] = { ...m, g: 1 };", gate: "answers", by: "late Ack: beside a dup" },
    { name: "rule 9: only with a loss, in the search's first step", file: S, from: "...(c.co[0].l || (c.rd && !c.co[0].g && this.budget(s, \"loss\", i) >= 0) ?", to: "...((c.rd && !c.co[0].g && this.budget(s, \"loss\", i) >= 0) ?", gate: "answers", by: "late Ack: a later step" },
    { name: "rule 9: not listed", file: S, from: "if (this.timeEnds(i, c.co, index)) out.push({ type: \"lose\"", to: "if (false) out.push({ type: \"lose\"", gate: "answers", by: "late Ack: a later step" },
    { name: "rule 9: the time of an Ack ends before the broker took what is before it", file: S, from: "!!q[index]?.l && (index === 0 || !!this.ports[i].contract.orderNone)", to: "!!q[index]?.l", gate: "answers", by: "late Ack: behind another message" },
    { name: "rule 9: with order none too only the first", file: S, from: "!!q[index]?.l && (index === 0 || !!this.ports[i].contract.orderNone)", to: "!!q[index]?.l && index === 0", gate: "answers", by: "late Ack: behind another message, order none" },
    { name: "rule 10: none", file: S, from: "!!c.rd?.l && !c.rd.g && (c.o === 1 || !!c.ci.length)", to: "false", by: "the late Ack comes after all: the next job of the key is rejected and given up" },
    { name: "rule 10: only with a dead letter", file: S, from: "!!c.rd?.l && !c.rd.g && (c.o === 1", to: "!!c.rd?.l && c.nk !== undefined && !c.rd.g && (c.o === 1", by: "the late Ack comes after all: another message of the key after a refusal" },
    { name: "rule 10: also while the message waits", file: S, from: "!!c.rd?.l && !c.rd.g && (c.o === 1 || !!c.ci.length)", to: "!!c.rd?.l && !c.rd.g", gate: "answers", by: "late Ack: a later step" },
    { name: "rule 10: not while a delivery is on its way", file: S, from: "!!c.rd?.l && !c.rd.g && (c.o === 1 || !!c.ci.length)", to: "!!c.rd?.l && !c.rd.g && c.o === 1", gate: "answers", by: "late Ack: of two deliveries" },
    { name: "rule 10: the message is still kept", file: S, from: "          gone(c);\n          c.ev = p.contract.trans.get(c.ev)!.get(Semantics.peerRecvDir(p) + \"Ack\") ?? p.contract.initial;", to: "          c.ev = p.contract.trans.get(c.ev)!.get(Semantics.peerRecvDir(p) + \"Ack\") ?? p.contract.initial;", gate: "answers", by: "late Ack: of two deliveries" },
    { name: "rule 11: the late Ack may come after a later answer", file: S, from: "if (c.rd?.l && !past && !a.index && !p.contract.orderNone) c.rd = settles(m.m) && !m.d ? body(c.rd) : { ...c.rd, g: 1 };", to: "", gate: "answers", by: "late Ack: then refused" },
    { name: "rule 11: out of order too", file: S, from: "if (c.rd?.l && !past && !a.index && !p.contract.orderNone)", to: "if (c.rd?.l && !past && !a.index)", gate: "answers", by: "late Ack: then refused, order none" },
    { name: "rule 11: a reorder does not keep the mark", file: S, from: "if (c.rd?.l && !past && !a.index", to: "if (c.rd?.l && !a.index", gate: "answers", by: "late Ack: then refused, a reorder" },
    { name: "rule 11: the reorder is not spent", file: S, from: "          this.spend(n, this.budget(n, \"reorder\", i));\n", to: "", gate: "answers", by: "late Ack: then refused, a reorder" },
    { name: "rule 11: a copy ends the mark", file: S, from: "settles(m.m) && !m.d ? body(c.rd)", to: "settles(m.m) ? body(c.rd)", gate: "answers", by: "late Ack: then refused by a copy" },
    { name: "rule 11: refused also at the next delivery", file: S, from: "if (conv.rd?.g) conv.rd = body(conv.rd);", to: "", gate: "answers", by: "late Ack: then refused by a copy" },
    { name: "to come: a job with no mark is sent again for certain", file: S, from: "if (!m?.l || this.held(s, i, c)) return false;", to: "if (!m || this.held(s, i, c)) return false;", gate: "answers", by: "late Ack: beside a job that is held for good" },
    { name: "to come: a job that has no place is sent again", file: S, from: "if (!m?.l || this.held(s, i, c)) return false;", to: "if (!m?.l) return false;", gate: "answers", by: "late Ack: beside a job that is held for good" },
    { name: "to come: a job whose late Ack was refused is not sent again", file: S, from: "if (!m?.l || this.held(s, i, c)) return false;", to: "if (!m?.l || m.g || this.held(s, i, c)) return false;", gate: "answers", by: "late Ack: refused, and it handles the job again" },
    { name: "to come: the component handles each job that is sent again", file: S, from: "p.contract.trans.get(c.mv)!.has(Semantics.peerSendDir(p) + m.m) && ", to: "", by: "a broker that never takes the late Ack: a deadlock" },
    { name: "to come: the same, by the model", file: S, from: "p.contract.trans.get(c.mv)!.has(Semantics.peerSendDir(p) + m.m) && ", to: "", gate: "rests", by: 37 },
    { name: "to come: a job whose date has gone by is handled again", file: S, from: " && !this.outOfWindow(s, i, m);", to: ";", gate: "days", by: "the same, of a job whose date has gone by" },
    { name: "to come: a job is given up only when the component handles none", file: S, from: "this.brokerOf(p.name)!.deadLetter !== undefined || p.dedup) return true;", to: "p.dedup) return true;", gate: "coming", by: "to come: a job that the component would reject is given up in the end" },
    { name: "rule 6: the last Nack leaves the mark", file: S, from: "Object.assign(c, { rd: body(rd), nk", to: "Object.assign(c, { rd, nk", gate: "answers", by: "late Ack: then refused, order none" },
    { name: "rule 2: a message forgotten whole leaves no marker", file: S, from: "if (c.rd!.l && !c.rd!.g) s.wl =", to: "if (false) s.wl =", by: "the same, of a job that the search forgot" },
    { name: "rule 2: with a marker, no return without the mark", file: S, from: "ways.push(...ways.map((w) => ({ ...w, marked: true as const })),", to: "ways.splice(0, ways.length, ...ways.map((w) => ({ ...w, marked: true as const })),", gate: "marks", by: "late Ack: then refused" },
    { name: "rule 2: with a marker and no dead letter, no marked redelivery", file: S, from: "n === undefined && !this.held(s, i, null) ? [{ type: \"redeliver\" as const, marked", to: "false ? [{ type: \"redeliver\" as const, marked", by: "the same, of a job that the search forgot" },
    { name: "rule 3: the mark is not kept", file: S, from: "c.rd!.a, c.rd!.l ?? 0, c.nk", to: "c.rd!.a, c.nk", gate: "marks", by: "the same, beside a job that waits alike and has no late Ack" },
    { name: "the late Ack that may still come is nothing to come", file: S, from: "if (!m?.l || this.held(s, i, c)) return false;", to: "return false;", by: "the late Ack may still come: no deadlock" },
    { name: "the same, by the model", file: S, from: "if (!m?.l || this.held(s, i, c)) return false;", to: "return false;", gate: "rests", by: 11 },
    { name: "the same, by the actions", file: S, from: "if (!m?.l || this.held(s, i, c)) return false;", to: "return false;", gate: "coming", by: "the late Ack may still come: no deadlock" },
    { name: "the first step of the search: a late Ack is not passed", file: S, from: "...(this.passesLate(s, i, c) ? [{ ...take, late_ack: \"passed\" as const }] : []),", to: "", gate: "marks", by: "late Ack: then refused, a reorder" },
    { name: "rule 5: any answer to the last delivery is its Nack", file: S, from: "else if (m.m === \"Nack\" && this.spent(p.name, c))", to: "else if (this.spent(p.name, c))", by: "a note at the last delivery is no refusal: the Ack after it counts" },
    { name: "rule 2: forgotten whole wherever the peer's side is", file: S, from: "(next(c.ev, c.rd!.m) ?? c.ev) === next(p.contract.initial, c.rd!.m)", to: "true", gate: "words", by: "a note, then a Nack that is lost: the peer's side stays at the note" },
    { name: "a copy of an answer of a job that was given up is one of the next job", file: S, from: "if (qu[a.index].g) qu.at(-1)!.g = 1;", to: "", gate: "words", by: "late Ack: beside a dup" },
    { name: "forgotten messages come back past the bound", file: S, from: "open >= this.room(i)) return;", to: "false) return;", gate: "returns", by: "a worker that refuses each job" },
    { name: "one forgotten message more than the bound", file: S, from: "open >= this.room(i)) return;", to: "open > this.room(i)) return;", gate: "returns", by: "a worker that refuses each job" },
    { name: "a forgotten message is sent again with no place", file: S, from: "if (!this.held(s, i, null)) ways.push(", to: "ways.push(", gate: "returns", by: "a worker that refuses each job" },
    { name: "the key that a set has is not known", file: S, from: "(typeof v !== \"string\" || mine(", to: "(false || mine(", gate: "returns", by: "a key that only a set names" },
    { name: "a job that comes back takes the record of one that waits", file: S, from: ".filter((r) => more || r !== rec)", to: ".filter((r) => r !== rec)", gate: "returns", by: "dedup: three refused jobs are given up, and no more" },
    { name: "a job that comes back has the id of one that waits", file: S, from: "const own = more && f.rd!.id !== undefined ?", to: "const own = false ?", gate: "returns", by: "dedup: three refused jobs are given up, and no more" },
    { name: "one delivery more than the last", file: S, from: "if (this.spent(p.name, c)) { // F9'", to: "if (false) { // F9'", gate: "words", by: "late Ack: beside a dup" },
    { name: "an external is never asked", file: S, from: "if (hit !== undefined) {", to: "if (true) {", by: "an external decides what is refused: its answer is asked for, and may be yes" },
    { name: "a resend of a job that is over marks the copy before it", file: S, from: "if (c.last.g) c.ci.at(-1)!.g = 1;", to: "if (c.last.g) c.ci[0].g = 1;", gate: "words", by: "the redelivery overtakes the job" },
    { name: "an answer of a job that was given up is said to be received", file: S, from: "if (m.g) return { k: \"ok\", state: n, events: [], outcome: \"ignored\" };", to: "if (m.g) return { k: \"ok\", state: n, events: [], outcome: \"received\" };", gate: "words", by: "late Ack: a later step" },
    { name: "parallel: a violation of a worker is not looked at again", file: K, from: "redo: store.inlined !== inl || (!!f && !!service.broker),", to: "redo: store.inlined !== inl,", gate: "parallel", workers: true, by: "a violation that only a wrong name gives: the second search proves" },
    { name: "the states told are those of the second search alone", file: K, from: "{ states: spent + r.states }", to: "{ states: r.states }", gate: "told", by: "the key named after it was forgotten" },
  ];
  const fails = (gate: Gate, by: string | number, run: Check, Sem?: typeof Semantics, hooks?: typeof searchHooks, stats?: typeof parStats, Show?: typeof Renderer, viz?: typeof runComponent): string | null => {
    const p = typeof by === "string" && by.startsWith("late answers apart") ? apart(Number(/\d+$/.exec(by)![0])) : typeof by === "string" && by.startsWith("late answers") ? tardy(Number(/\d+$/.exec(by)![0])) : typeof by === "string" && by.startsWith("a dated job") ? dated(Number(/\d+$/.exec(by)![0])) : ledgerPrograms.find((x) => x.name === by);
    if (gate === "follow") { if (typeof by === "number") return follows(Sem!, named(by)); for (let k = 1; k <= 200; k++) { const w = follow(Sem!, p!, k) ?? follow(Sem!, p!, k, undefined, 30, true); if (w) return w; } return null; }
    if (gate === "walk") return by === SPOKEN[0] ? spoken(Sem!) : walks(Sem!, typeof by === "number" ? named(by) : p!);
    if (gate === "coming") return coming(run, Sem!, typeof by === "number" ? twoPorts(by) : p ?? frontend(Number(/\d+$/.exec(by)![0])));
    if (gate === "alike") return alike(Sem!);
    if (gate === "returns") return returns(Sem!);
    if (gate === "answers") return answers(Sem!, viz!, by as string);
    if (gate === "marks") return marks(Sem!);
    if (gate === "words") return words(Sem!, by as string);
    if (gate === "days") return days(viz!);
    if (gate === "rests") return rests(by as number, Sem, hooks);
    if (gate === "records") return keptAcks(by as number, Sem, hooks);
    if (gate === "settled") return settled(by as number, Sem);
    if (gate === "saved") return saved(by as number, run, undefined, undefined, 60_000);
    if (gate === "seconds") return seconds(by as number, Sem);
    if (gate === "model") return model(by as number, Sem, hooks);
    if (gate === "bound") { const b = belled(by as number), f = () => kind(run(b.svc, b.comp, { maxStates: 2_500 }) as OracleResult), w = hooked({ room: Infinity }, () => kind(check(b.svc, b.comp, { maxStates: 2_500 }) as OracleResult)), a = f(); return a === w || [a, w].includes("limit") ? null : `${a}, and ${w} with no bound`; }
    if (!p) throw new Error(`no program named ${by}`);
    if (gate === "twice") return twice(run, Sem!, p, WHOLE, 2_500).wrong;
    return gate === "programs" ? programs(run, p) : gate === "told" ? told(run, p) : gate === "texts" ? texts(p, Show) : parallel(run, p, stats);
  };
  console.log("[mutations; each must fail on the program that it names]");
  await eachMutant(M, async (m, run, loadFile) => {
    const { gate = "programs", by } = m as (typeof M)[number], { runComponent: viz } = (await loadFile("check/oracle.ts")) as { runComponent: typeof runComponent }, step = (await loadFile(S)) as { Semantics: typeof Semantics; searchHooks: typeof searchHooks }, { Renderer: Show } = (await loadFile("run/render.ts")) as { Renderer: typeof Renderer }, par = (await loadFile("check/par.ts")) as { parStats: typeof parStats; disposePools(): void };
    step.searchHooks.closed = false;
    const bad = (x: string | number) => { try { return fails(gate, x, run, step.Semantics, step.searchHooks, par.parStats, Show, viz); } catch (e) { return (e as Error).message.slice(0, 150); } };
    if (args.find) {
      const hits: [number, string | number][] = [];
      for (const x of gate === "model" || gate === "records" || gate === "rests" || gate === "settled" || gate === "saved" || gate === "bound" ? seeds : gate === "coming" || gate === "walk" || gate === "follow" ? Array.from({ length: count * 6 }, (_x, i) => seed + i) : (gate === "parallel" ? WIDE : ledgerPrograms).map((p) => p.name)) { const t = Date.now(); if (hits.length < 5 && bad(x)) hits.push([Date.now() - t, x]); }
      par.disposePools();
      console.log(`FIND ${m.name}\t${JSON.stringify(hits.sort((x, y) => x[0] - y[0])[0]?.[1] ?? null)}\t${JSON.stringify(hits)}`);
      return;
    }
    const t = Date.now(), w = bad(by), s = Math.round((Date.now() - t) / 1000);
    par.disposePools(); // (its workers hold the copy's files)
    line(w !== null, `${m.name}: ${w === null ? "NOT FOUND" : `fails '${by}': ${w.slice(0, 130)}`}${s > 4 ? ` (${s} s)` : ""}`);
  }, true);
}
disposePools();
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
