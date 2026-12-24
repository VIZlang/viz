// Item 11, the search with time (docs/design/item11-timed.md): a state is a record of the store, for its discrete part,
// and a zone. On random programs with time, of each generator, the search runs as it is, with the self-check
// (VIZ_SELFCHECK_ENCODING=1: the search keeps beside the store what it kept before, the text of each discrete part, of
// each state and the states of each text, and stops at the first decision that differs), and with the self-check and
// every hash the same, so that each look-up compares bytes with every stored record; each with the default options, a
// small budget, every order of every `for`, accelerated, and with the counterexample of the accelerated search itself, which
// is replayed through the periods it skipped. The three give the same result, byte for byte, and the same
// discrete parts. The corpus runs in encode-corpus.ts, and the states of its programs with time in encode.ts.
// Then what a step throws to ask for a choice; and the mutations, each of which must fail.
//
//   tsx test/encode-timed.ts [--count N] [--find [NAME]]     --find: the first program that finds each mutation (whose name has NAME)
import { check } from "../src/check/oracle.js";
import type { CheckOptions } from "../src/check/explore.js";
import { NeedChoice } from "../src/check/impl.js";
import { encodingHooks } from "../src/check/encode.js";
import { NeedTest } from "../src/run/step.js";
import { generateCollections } from "./differential/generate-collections.js";
import { generateEntryTime } from "./differential/generate-entry-time.js";
import { generateForgotten, generateFrontend } from "./differential/generate-frontend.js";
import { generatePeriodic } from "./differential/generate-periodic.js";
import { generateTimed } from "./differential/generate-timed.js";
import { generateZones } from "./differential/generate-zones.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else failed++; if (!ok) console.log(`  FAIL ${what}`); };
const args = process.argv.slice(2), at = args.indexOf("--count");
const COUNT = at >= 0 ? Number(args[at + 1]) : 25;
if (!Number.isInteger(COUNT) || COUNT < 1) throw new Error("--count takes a whole number of programs of each generator, 1 or more");

type Program = { service: string; component: string };
const generators: Record<string, (seed: number) => Program> = {
  timed: generateTimed, entries: generateEntryTime, periodic: (s) => generatePeriodic(s, true), frontend: generateFrontend, forgotten: generateForgotten, zones: generateZones,
};
const OPTIONS: [string, CheckOptions][] = [["", { maxStates: 3000 }], ["a small budget", { maxStates: 37 }], ["every order", { maxStates: 1000, everyOrder: true }], ["accelerated", { maxStates: 3000, accelerate: true }],
  ["the accelerated search's own counterexample", { maxStates: 3000, accelerate: true, ownTrace: true }]];

/** the result of a check and the discrete parts it met, as text; the environment is that of before at the end */
const outcome = (c: typeof check, p: Program, opts: CheckOptions, selfCheck: boolean, constantHash = false): string => {
  const env = process.env.VIZ_SELFCHECK_ENCODING;
  if (selfCheck) process.env.VIZ_SELFCHECK_ENCODING = "1"; else delete process.env.VIZ_SELFCHECK_ENCODING;
  encodingHooks.constantHash = constantHash;
  const discrete = new Set<string>();
  try { return JSON.stringify([c(p.service, p.component, { ...opts, discrete }), [...discrete]]); } catch (e) { return `threw: ${(e as Error).message}`; } finally {
    encodingHooks.constantHash = false;
    if (env === undefined) delete process.env.VIZ_SELFCHECK_ENCODING; else process.env.VIZ_SELFCHECK_ENCODING = env;
  }
};

/** the counterexamples of the accelerated search itself, after a jump and after a tail */
const own = { jumps: 0, tails: 0 };
const met = new Map<string, number>();
if (!args.includes("--find")) for (const [name, generate] of Object.entries(generators)) {
  for (let seed = 1; seed <= COUNT; seed++) {
    const p = generate(seed);
    for (const [how, opts] of OPTIONS) {
      const what = `${name} ${seed}${how ? `, ${how}` : ""}`, plain = outcome(check, p, opts, false);
      if (plain.startsWith("threw")) { line(false, `${what}: ${plain}`); continue; }
      const [r, parts] = JSON.parse(plain) as [{ result: string; acceleration?: { jumps: number; tails: number; counterexample?: string } }, string[]];
      if (r.acceleration?.counterexample) { if (r.acceleration.jumps) own.jumps++; if (r.acceleration.tails) own.tails++; }
      met.set(`${r.result}${parts.length ? "" : ", no state with time"}`, (met.get(`${r.result}${parts.length ? "" : ", no state with time"}`) ?? 0) + 1);
      const checked = outcome(check, p, opts, true);
      line(checked === plain, `${what}: with the self-check, ${checked.slice(0, 300)}`);
      if (opts.maxStates === 37) line(outcome(check, p, opts, true, true) === plain, `${what}: with every hash the same`);
    }
  }
  console.log(`  ${name}: ${COUNT} programs`);
}
console.log(`  results: ${[...met].map(([k, n]) => `${n} ${k}`).join(", ")}; the accelerated search's own counterexamples: ${own.jumps} after a jump, ${own.tails} after a tail`);
if (!args.includes("--find")) for (const r of ["proved", "violation", "inconclusive"]) line((met.get(r) ?? 0) > 0, `no program with time is ${r}`);

if (!args.includes("--find")) line(own.jumps > 0 && own.tails > 0, `the accelerated search gives no counterexample of its own after a jump (${own.jumps}) or a tail (${own.tails})`);

// what a step throws to ask for a choice is an Error to who tests it, though it has no stack trace
for (const e of [new NeedTest(), new NeedChoice()] as unknown[]) line(e instanceof Error && String(e) === `Error: ${e.message}` && e.message.startsWith("need-"), `what asks for a choice is an Error with its message: ${String(e)}`);

/** what is wrong with a checker on one program: the self-check stops it, or its result is not the one of the sources */
const wrong = (c: typeof check, [name, seed, how]: Found): string => {
  const p = all[name](seed), opts = OPTIONS[how][1];
  const got = outcome(c, p, opts, true);
  if (got.startsWith("threw")) return got.slice(0, 160);
  return outcome(c, p, opts, false) === outcome(check, p, opts, false) ? "" : "another result";
};
/** the generators of the mutations: also one without time, whose maps and sets have more entries */
const all: typeof generators = { ...generators, collections: generateCollections, pieces: () => PIECES };
// one action gives two successors with one discrete part and two zones, after and before 2 ms, and only the second one fails
// at the next step, where the timer due at once lets no time pass; with a map, the replay takes the first that is the state
const PIECES: Program = {
  service: `type K = opaque
contract C { message Put(k: K)  message Ask(k: K)  message Ok  message Bad
  protocol { initial A  A ? Put -> B  B ! Ok -> E  E ? Ask -> F  F ! Ok -> A  F ! Bad -> A } }
service S { provides cli: C  time { timer lag 0ms }  property p: never cli!Bad }`,
  component: `component X for S {
  var m: map K -> { since: time } max 1
  var x: K
  timer t
  on cli?Put(k) { if size(m) == 0 { m[k] = { since: now } }  send cli!Ok }
  on cli?Ask(k) { x = k  if k in m { if now < m[k].since + 2ms { x = k } else { x = k } }  start t after 0ms }
  on t { if x in m { if now < m[x].since + 2ms { send cli!Bad } else { send cli!Ok } } else { send cli!Ok }  x = none }
}`,
};
type Found = [generator: string, seed: number, options: number];
const K = "check/keyed.ts" as const;
const MUTATIONS: (Mutation & { by: Found })[] = [
  // the encoder leaves out a part of time, or orders it otherwise
  { name: "the deadlines of the timers are not in the record", by: ["timed", 1, 0], file: K, from: "if (!omitted(s.tm)) { a = w.mark(); w.json(s.tm);", to: "if (!omitted(s.tm)) { a = w.mark(); w.json(s.tm!.map(() => null));" },
  { name: "the instants of the properties are not in the record", by: ["timed", 1, 0], file: K, from: "if (!omitted(s.tc)) { a = w.mark(); w.json(s.tc);", to: "if (!omitted(s.tc)) { a = w.mark(); w.json(s.tc!.map(() => []));" },
  { name: "the units of the dates are not in the record", by: ["zones", 1, 0], file: K, from: "{ a = w.mark(); w.json(s.dk); w.field(14, a); }", to: "{ a = w.mark(); w.json({ ...s.dk, t: [] }); w.field(14, a); }" },
  { name: "the timeout of a conversation is not in the record", by: ["periodic", 1, 0], file: K, from: "(!omitted(c.te) ? 128 : 0)", to: "0", also: [["if (!omitted(c.te)) w.json(c.te);", ""]] },
  { name: "the used keys are not sorted", by: ["forgotten", 1, 0], file: K, from: "w.json(s.uk.map((ks) => (ks.map(rv) as Value[]).sort()));", to: "w.json(s.uk.map((ks) => (ks.map(rv) as Value[]).reverse()));" },
  { name: "an entry with no name yet is sorted by its own name", by: ["collections", 40, 0], file: K, from: "return `\"${vmap.get(x) ?? \"#?\"}\"`;", to: "return `\"${vmap.get(x) ?? x}\"`;" },
  // the states of a record
  { name: "the zones are compared the other way round", by: ["timed", 1, 0], file: K, from: "known = k.zone.within(zones[same[i]]);", to: "known = zones[same[i]].within(k.zone);" },
  { name: "only the first zone of a record is compared", by: ["periodic", 1, 0], file: K, from: "i < same.length && !known; i++", to: "i < 1 && i < same.length && !known; i++" },
  { name: "a state is found by its zone alone", by: ["timed", 1, 0], file: K, from: "const same = (byRecord[k.d] ??= [])", to: "const same = (byRecord[0] ??= [])" },
  { name: "the state expanded is the record of its own number", by: ["periodic", 1, 0], file: K, from: "const recordOf = (id: number) => (timed ? disc[id] : id);", to: "const recordOf = (id: number) => id;" },
  { name: "one value too many is present", by: ["timed", 1, 0], file: K, from: "opaqueNames1(store.count(r))", to: "opaqueNames1(store.count(r) + (timed ? 1 : 0))" },
  { name: "the replay takes any zone of the discrete part", by: ["pieces", 1, 0], file: K, from: "sameAs(c.state, disc[id]) && c.zone.encode() === zones[id].encode();", to: "sameAs(c.state, disc[id]);" },
  { name: "only the first discrete part is given to the tests", by: ["timed", 1, 0], file: K, from: "if (opts.discrete && !same", to: "if (opts.discrete && !id && !same" },
  // a key that a checker adds to the state, and one that it adds to a conversation (the encoder and `canonical` leave both out)
  { name: "a new key of the state is lost", by: ["timed", 1, 0], file: "run/step.ts", from: "    if (this.timed) {\n      state.now = 0;", to: "    if (this.timed) {\n      (state as unknown as Record<string, unknown>).pos = 0;\n      state.now = 0;" },
  { name: "a new key of a conversation is lost", by: ["periodic", 1, 0], file: "run/step.ts", from: "  private enter(c: Conv, i: number, to: string) {\n", to: "  private enter(c: Conv, i: number, to: string) {\n    (c as unknown as Record<string, unknown>).pos = 0;\n" },
];
if (args.includes("--find")) {
  await eachMutant(MUTATIONS.filter((m) => m.name.includes(args[args.indexOf("--find") + 1] ?? "")), (m, mutated) => {
    for (let seed = 1; seed <= COUNT; seed++) for (const name of Object.keys(all)) for (const how of [0, 3]) {
      const why = wrong(mutated, [name, seed, how]);
      if (why) { console.log(`FOUND ${JSON.stringify([name, seed, how])} ${m.name}: ${why}`); return; }
    }
    console.log(`NOT FOUND ${m.name}`);
  }, true);
} else {
  for (const m of MUTATIONS) line(wrong(check, m.by) === "", `the sources as they are, on ${m.by.join(" ")}`);
  await eachMutant(MUTATIONS, (m, mutated) => {
    const why = wrong(mutated, MUTATIONS.find((x) => x === m)!.by);
    line(!!why, `mutation "${m.name}": not caught`);
    if (why) console.log(`  ok   mutation "${m.name}": ${why}`);
  }, true);
}
console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
