// Two instances of one runtime share nothing (docs/design/cutoff-proof.md, Lemma 9): what an entity's instance does, and all
// it holds, is what it does alone, whatever the other entities do in the same runtime between its steps, and inside them.
//
// For each program, traces of the model's state graph (test/conformance/harness.ts). Each is first run alone, on a
// runtime of its own, and held to `viz run` at every step, as the conformance suite does. Every call made on the runtime is
// written down: its arguments, and what came of it: what it returned or threw, every call it made of the host, and the whole
// instance after it (`exportInstance`), ids and generations included. Then two or three of these lists are played in one
// runtime, in a random order: between the calls of an entity, and from inside the functions of the host that a step calls
// (the externals, the clock, the counters, `output`, `schedule`, the hooks), where an entry on another entity is allowed.
// Each call must give, to the letter, what it gave alone.
//
// The instances are as close as two can be. They have the same values (but for the instance keys, which are never
// equal), the same ids on the messages of their peers, and names that could run into each other in a compound key. Only
// what an instance can be told apart by is its own: its clock, its counters and its externals' answers are those of its
// own trace, so a runtime that kept one of them for two instances would fail here.
//
//   npx tsx test/instances-apart.ts [--count N] [--from SEED] [--verbose]
//   npx tsx test/instances-apart.ts --mutations    the mutations: each must be found
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as source from "../src/runtime/index.js";
import { check } from "../src/check/oracle.js";
import type { Value } from "../src/lang/typecheck.js";
import { type Pair, type Trace, type Transport, compare, dateBase, load, loadGenerated, network, observed, traces, watchSends } from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { generateKeyed } from "./differential/generate-keyed.js";
import { generateTimed, rng } from "./differential/generate-timed.js";
import { generateFrontend } from "./differential/generate-frontend.js";
import { generateAsked, generateLines } from "./differential/generate-per.js";
import { perOf } from "./differential/shared.js";
import { generateBroker } from "./broker-random.js";
import { type Mutation, eachMutant } from "./mutant.js";

type Runtimes = typeof source;
/** what the host is, for one call on an entity: its clock, its counters, the answers of its externals, and the values that
 *  `new` avoids */
interface Env { now: number; lines: Record<string, number>; answers: boolean[]; avoid: Value[] }
interface Call { f: string; args: unknown[]; env: Env; gave: string }

/** names that a compound key without its quotes, or an object as a table, would take for one another */
const NAMES = ["a", "a|0", "a:1", "a|0|null", "__proto__", "b|cli", "constructor"];

/** The host of one runtime, and the players on it. */
class Stage {
  /** the calls going on, the innermost last: each its player, what the host is for it, and what it asked of the host */
  private on: { p: Player; env: Env; left: boolean[]; hooks: unknown[] }[] = [];
  readonly rt: source.Runtime;
  /** the calls made while another was going on */
  nested = 0;
  /** what may run before a function of the host answers: another player's turn */
  between: () => void = () => {};
  /** is told of each call of the host, with its answer (`at`: the messages that the handler had sent) */
  heard: (name: string, args: unknown[], result: unknown, at: number) => void = () => {};
  constructor(R: Runtimes, g: source.Generated, pair: Pair) {
    const top = () => this.on[this.on.length - 1], w = watchSends(g), pure = new Set(pair.service.pure ?? []);
    const told = (name: string, answer: (args: unknown[]) => unknown = () => undefined) => (...args: unknown[]) => {
      const me = top(), at = w.sends();
      this.between();
      me.hooks.push([name, ...args]);
      const result = answer(args);
      this.heard(name, args, result, at);
      return result;
    };
    this.rt = new R.Runtime(w.generated, {
      externals: Object.fromEntries([...pair.service.externals.keys()].map((name) => [name, told(name, (args) => {
        // (a pure one answers a call again as it did in this player's trace: another's answer is the other's)
        const me = top(), k = JSON.stringify([name, args]), had = me.p.known.get(k);
        if (had !== undefined && pure.has(name)) return had;
        if (!me.left.length) throw new Error(`the runtime called '${name}' more often than the trace`);
        const v = me.left.shift()!;
        me.p.known.set(k, v);
        return v;
      }) as (...a: unknown[]) => boolean])),
      checkPure: true,
      instanceKey: keyOf,
      fresh: { avoid: told("avoid", () => top().env.avoid) as () => string[] },
      clock: told("clock", () => top().env.now) as () => number,
      counters: Object.fromEntries((g.component.lines ?? []).map((l) => [l.name, told("counter", () => top().env.lines[l.name] ?? 0) as () => number])),
      output: told("output"), schedule: told("schedule"), unschedule: told("unschedule"),
      onViolation: told("onViolation"), onBreach: told("onBreach"), onOccurrences: told("onOccurrences"), onNotice: told("onNotice"),
    } as source.RuntimeOptions);
  }
  busy(p: Player) { return this.on.some((x) => x.p === p); }
  get depth() { return this.on.length; }
  /** makes one call for player `p`, and writes all that came of it */
  call(p: Player, f: string, args: unknown[], env: Env): { value: unknown; gave: string; error?: Error } {
    const me = { p, env, left: [...env.answers], hooks: [] as unknown[] };
    let value: unknown, error: Error | undefined;
    if (this.on.length) this.nested++;
    this.on.push(me);
    try { value = (this.rt as unknown as Record<string, (...a: unknown[]) => unknown>)[f](p.entity, ...p.given(args) as unknown[]); } catch (e) { error = e as Error; } finally { this.on.pop(); }
    if (me.left.length) error ??= new Error("the runtime made fewer external calls than the trace");
    return { value, ...(error ? { error } : {}), gave: p.text({ value, error: error && `${error.name}: ${error.message}`, hooks: me.hooks, instance: this.rt.exportInstance(p.entity) }, (this.rt as unknown as { run: string }).run) };
  }
}

/** One entity of a runtime. The ids that the runtime makes are random: each is written as the place where it was first seen. */
class Player {
  readonly known = new Map<string, boolean>();
  private ids: string[] = [];
  constructor(readonly entity: string) {}
  /** what a call gave, as text, with the ids of this entity's messages by their order */
  text(x: unknown, run: string): string {
    const t = JSON.stringify(x, (_k, v) => (Object.is(v, -0) ? "-0" : v)), e = JSON.stringify(this.entity).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return t.replace(new RegExp(`${e}:${run}:x?\\d+(~r${run}\\.\\d+)?`, "g"), (id) => `<id ${this.ids.includes(id) ? this.ids.indexOf(id) : this.ids.push(id) - 1}>`);
  }
  private map(x: unknown, f: (s: string) => string): unknown {
    return typeof x === "string" ? f(x) : Array.isArray(x) ? x.map((y) => this.map(y, f)) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, this.map(y, f)])) : x;
  }
  /** the arguments of a call that was written down, with this runtime's ids in their places */
  given(x: unknown): unknown { return this.map(x, (s) => this.ids[Number(/^<id (\d+)>$/.exec(s)?.[1] ?? -1)] ?? s); }
  /** and back: an id of this runtime as its place */
  place(x: unknown): unknown { return this.map(x, (s) => (this.ids.includes(s) ? `<id ${this.ids.indexOf(s)}>` : s)); }
}

/** the key of an entity's instance: the model's one (`#1`) is another value for each */
const keyOf = (entity: string) => `#1@${NAMES.indexOf(entity)}`;

/** Runs a trace alone, on entity `entity` of a runtime of its own, held to `viz run`: the calls it made of the runtime. */
async function alone(R: Runtimes, pair: Pair, g: source.Generated, trace: Trace, entity: string): Promise<{ calls: Call[]; why: string | null }> {
  const st = new Stage(R, g, pair), p = new Player(entity), calls: Call[] = [], key = keyOf(entity), per = !!pair.component.per;
  const base = dateBase(g.component.clocks), env = { now: base, lines: {} as Record<string, number> };
  // the host's side, for the harness: the messages sent, the generations asked for, and the calls of the externals
  const out: source.Outbound[] = [], gens = new Map<string, number>(), asked: { name: string; args: Value[]; at: number; result: boolean }[] = [];
  const due = (what: string, k: unknown) => `${what}|${JSON.stringify(k ?? null)}`;
  st.heard = (name, args, result, at) => {
    const t = args[0] as { timer?: string; port: string; msg: string; key?: Value; generation: number };
    if (name === "output") out.push(args[0] as source.Outbound);
    else if (name === "schedule") gens.set(due(t.timer ?? `${t.port}|${t.msg}`, t.key), t.generation);
    else if (pair.service.externals.has(name)) asked.push({ name, args: [...args] as Value[], at, result: result as boolean });
  };
  // the instance's key, which the trace calls `#1`, there and back
  const to = (x: unknown): unknown => (!per ? x : x === "#1" ? key : Array.isArray(x) ? x.map(to) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, to(y)])) : x);
  const back = <T>(x: T): T => (per && x !== undefined ? JSON.parse(JSON.stringify(x).split(key).join("#1")) as T : x);
  const call = <T>(f: string, args: unknown[], answers: boolean[] = []): T => {
    const its: Env = { now: env.now, lines: { ...env.lines }, answers: [...answers], avoid: per ? ["#1", ...network.values] : [...network.values] }, placed = p.place(to(args)) as unknown[];
    const r = st.call(p, f, placed, its);
    calls.push({ f, args: placed, env: its, gave: r.gave });
    if (r.error) throw r.error;
    return back(r.value as T);
  };
  const did = (f: string, args: unknown[], answers?: boolean[]) => observed(call<source.Delivery>(f, args, answers)), only = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
  const text = (k: Value | undefined) => (typeof k === "string" ? k : undefined);
  const net: Transport = {
    base: () => base,
    async advance(ms) { env.now += ms; return { late: call<{ late: string[] }>("tick", []).late }; },
    async move(line, delta) { env.lines[line] = (env.lines[line] ?? 0) + delta; },
    async fire(timer, ext, k) { return did("fire", [timer, gens.get(due(timer, to(k))) ?? -1, ...(k === undefined ? [] : [k])], ext); },
    async timeout(port, msg, ext, k) { return did("timeout", [port, msg, gens.get(due(`${port}|${msg}`, to(k))) ?? -1, ...(k === undefined ? [] : [k])], ext); },
    async read(port, read, args, sender) { return call<Value>("read", [port, read, args, only({ sender })]); },
    async dead(port, msg, values, id, delivery, k, sender) { return did("deadLetter", [port, msg, values, only({ id, delivery, key: text(k), sender })]); },
    async deliver(port, msg, values, id, ext, k, sender, delivery) { return did("receive", [port, msg, values, only({ id, delivery, key: text(k), sender })], ext); },
    async settle(port, id, how) { call("settle", [port, id, how]); },
    async snapshot() { return call("snapshot", []); },
    async drain() { return back(out.splice(0)); },
    async calls() { return back(asked.splice(0)); },
  };
  try { return { why: await compare(pair, trace, net), calls }; } catch (e) { return { why: `error: ${(e as Error).message}`, calls }; }
}

/** Plays the calls of each trace in one runtime, in an order that `rnd` chooses, some inside others: the first that gives
 *  something else than it gave alone, or null. */
function together(R: Runtimes, pair: Pair, g: source.Generated, lists: { entity: string; calls: Call[] }[], rnd: () => number): { why: string | null; nested: number } {
  const st = new Stage(R, g, pair), all = lists.map((l) => ({ p: new Player(l.entity), calls: l.calls, at: 0 }));
  let why: string | null = null;
  const turn = (): boolean => {
    const may = all.filter((x) => x.at < x.calls.length && !st.busy(x.p));
    if (!may.length || why) return false;
    const x = may[Math.floor(rnd() * may.length)], k = x.at++, c = x.calls[k], got = st.call(x.p, c.f, c.args, c.env).gave;
    if (got !== c.gave) {
      let i = 0;
      while (got[i] === c.gave[i]) i++;
      why ??= `call ${k + 1} of '${x.p.entity}', ${c.f}(${JSON.stringify(c.args)}), gives …${got.slice(Math.max(0, i - 60), i + 60)}… beside ${all.length - 1} other(s), and …${c.gave.slice(Math.max(0, i - 60), i + 60)}… alone`;
    }
    return true;
  };
  st.between = () => { while (st.depth < 3 && rnd() < 0.25 && turn()); };
  while (turn());
  return { why, nested: st.nested };
}

/** what a program has, for the count of the forms compared */
const FORMS: [string, (p: Pair) => boolean][] = [
  ["per", (p) => !!p.component.per], ["a keyed port with max", (p) => p.service.ports.some((x) => x.max !== undefined)], ["key exchange", (p) => p.service.ports.some((x) => !!x.contract.exchange)],
  ["dedup", (p) => p.service.ports.some((x) => x.dedup)], ["a broker", (p) => Object.keys(p.service.broker ?? {}).length > 0], ["a timer", (p) => p.component.timers.length > 0],
  ["a timeout", (p) => p.service.ports.some((x) => !!x.contract.timeouts?.size)], ["a clock of dates", (p) => !!p.component.clocks?.length], ["a timeline", (p) => !!p.component.lines?.length],
  ["a pure external", (p) => !!p.service.pure?.length], ["an external that is not pure", (p) => p.service.externals.size > (p.service.pure?.length ?? 0)], ["request clauses", (p) => p.service.ports.some((x) => !!x.contract.requests)],
  ["a map or a set", (p) => p.component.vars.some((v) => v.type.k === "map" || v.type.k === "set")], ["new", (p) => /\bnew\b/.test(p.componentSrc)],
];
interface Tally { programs: number; rounds: number; calls: number; nested: number; cut: number; forms: Map<string, number>; failures: string[] }

let modules = 0;
/** One program: its traces alone, and `rounds` times two or three of them together. */
async function program(R: Runtimes, name: string, svc: string, comp: string, tmp: string, rounds: number, seed: number, t: Tally): Promise<void> {
  const pair = load(svc, comp), rnd = rng(seed), all = traces(pair, 800).traces.filter((x) => x.steps.length > 1).sort((a, b) => b.steps.length - a.steps.length);
  if (!all.length) return;
  const g = await loadGenerated(pair, tmp, `apart${++modules}`);
  t.programs++;
  for (const [f, has] of FORMS) if (has(pair)) t.forms.set(f, (t.forms.get(f) ?? 0) + 1);
  for (let r = 0; r < rounds; r++) {
    const names = [...NAMES].sort(() => rnd() - 0.5).slice(0, rnd() < 0.5 ? 2 : 3);
    // the longest traces half of the time: the others end soon
    const lists: { entity: string; calls: Call[] }[] = [];
    for (const entity of names) {
      const trace = all[Math.floor((rnd() < 0.5 ? rnd() * 0.2 : rnd()) * all.length)], a = await alone(R, pair, g, trace, entity);
      // (a trace that the conformance suite does not hold may part from `viz run`: a `new` takes another name where the runtime keeps a record that
      // the model dropped, and then the rest of the trace names a value that is not there. The calls up to there are played all the same)
      if (a.why) { t.cut++; if (verbose) console.log(`  (${name}, the trace to "${trace.target}", ends early: ${a.why})`); }
      lists.push({ entity, calls: a.calls });
    }
    const got = together(R, pair, g, lists, rnd);
    t.rounds++; t.calls += lists.reduce((n, l) => n + l.calls.length, 0); t.nested += got.nested;
    if (got.why) { t.failures.push(`${name}, round ${r + 1}: ${got.why}`); return; }
  }
}

/** Programs for what the others seldom have: a step that an external, the clock or `avoid` cuts between two `new`, two
 *  reads of the memo, or two instants; and a port of each instance's own, with every table of the runtime in use */
const DIRECTED: [name: string, svc: string, comp: string][] = [
  ["two new around an external", `type Id = opaque
contract C { key c: Id  message Go(v: Id)  message Out(a: Id, b: Id)  queue 2  protocol { initial I  I ? Go -> J  J ! Out -> I } }
contract L { key l: Id  message Ask(v: Id)  message Ans  protocol { initial I  I ? Ask -> W  W ! Ans -> D } }
service S { provides cli: C  requires up: L max 2  external ok(v: Id): bool  external pure same(v: Id): bool }`,
  `component X for S per id: Id { var a: Id  var b: Id
  on cli?Go(v) { a = new  if ok(a) { b = new } else { b = v }  if same(v) { b = new }  send up[b]!Ask(a)  if same(v) { send cli!Out(a, b) } else { send cli!Out(b, a) } }
  on up[l]?Ans { if l == b { a = new } } }`],
  ["a timer around an external", `type Id = opaque
contract C { key c: Id  message Go(at: time[0ms..5ms])  message Out  queue 2  protocol { initial I  I ? Go -> J  J ! Out -> I } }
service S { provides cli: C  external ok(): bool  time { timer lag 2ms }  property soon: after cli?Go respond cli!Out within 20ms }`,
  `component X for S per id: Id { var t: time  timer tm
  on cli?Go(at) { t = now  if ok() { start tm at at } else { start tm after 3ms } }
  on tm { if ok() and now >= t { send cli!Out } else { t = now + 1ms  start tm after 1ms } } }`],
];

const argv = process.argv.slice(2), num = (name: string, d: number) => { const i = argv.indexOf(name); return i < 0 ? d : Number(argv[i + 1]); };
const count = num("--count", 30), from = num("--from", 1), verbose = argv.includes("--verbose");
if (!(count >= 1)) { console.log(`instances-apart FAILED: --count takes at least one program`); process.exit(1); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-instances-apart-")), t0 = Date.now();
const fresh = (): Tally => ({ programs: 0, rounds: 0, calls: 0, nested: 0, cut: 0, forms: new Map(), failures: [] });
const RANDOM: [string, (seed: number) => { service: string; component: string } | null][] = [
  ["keyed", generateKeyed], ["timed", generateTimed], ["frontend", generateFrontend], ["asked", generateAsked], ["lines", generateLines],
  ["broker", (s) => { const g = generateBroker(s, { small: true }), x = { service: g.svc, component: g.comp }; return perOf(x) ?? x; }],
];
/** the programs: those of the repository, and random ones */
function* pool(): Generator<[name: string, svc: string, comp: string]> {
  yield* DIRECTED;
  for (const p of corpus()) yield [p.name, p.svc, p.comp];
  for (let s = from; s < from + count; s++) for (const [what, g] of RANDOM) { const x = g(s); if (x) yield [`${what} ${s}`, x.service, x.component]; }
}

/** Each is a part of an instance that two would share, or a step that one inside it leaves changed; with programs that find it */
const MUTATIONS: (Mutation & { on: string[] })[] = [
  { name: "the ids seen are one table for all instances", file: "runtime/index.ts", from: "seen: this.sem.ports.map(() => new Map()), exch", to: "seen: ((this as any).all ??= this.sem.ports.map(() => new Map())), exch", on: ["two new around an external"] },
  { name: "the messages in flight are one table for all instances", file: "runtime/index.ts", from: "return { state, inflight: new Map(),", to: "return { state, inflight: ((this as any).all ??= new Map()),", on: ["two new around an external"] },
  { name: "the generations are one table for all instances", file: "runtime/index.ts", from: "exch: this.sem.ports.map(() => null), gen: new Map(),", to: "exch: this.sem.ports.map(() => null), gen: ((this as any).all ??= new Map()),", on: ["a timer around an external"] },
  { name: "the peers' sides are one table for all instances", file: "runtime/index.ts", from: "late: new Set(), lagged: new Set(), peer: new Map(), replies: new Map(), ...(thi", to: "late: new Set(), lagged: new Set(), peer: ((this as any).all ??= new Map()), replies: new Map(), ...(thi", on: ["two new around an external"] },
  { name: "the clock of the runtime is that of its latest step", file: "runtime/index.ts", from: "    return t;\n  }\n  /** the error of the clock", to: "    return ((this as any).top = Math.max((this as any).top ?? t, t));\n  }\n  /** the error of the clock", on: ["a timer around an external"] },
  { name: "one entry at a time in the runtime, not on each entity", file: "runtime/index.ts", from: "      was = this.holding(entity);", to: "      was = this.holding(entity) ?? [...this.holds.values()].at(-1);", on: ["two new around an external"] },
  { name: "the memo of the pure externals is one for all instances", file: "run/step.ts", from: "const memo: readonly Memo[] = n.px ?? [], added: Memo[] = [];", to: "const memo: readonly Memo[] = ((this as any).all = [...(this as any).all ?? [], ...n.px ?? []]), added: Memo[] = [];", on: ["two new around an external"] },
  { name: "the values made are those of the step inside", file: "runtime/index.ts", from: "      } finally {\n        this.made = made;\n        this.current = s;", to: "      } finally {\n        this.current = s;", on: ["two new around an external"] },
  { name: "the state of the step is that of the step inside", file: "runtime/index.ts", from: "      } finally {\n        this.made = made;\n        this.current = s;", to: "      } finally {\n        this.made = made;", on: ["two new around an external"] },
  { name: "the clock of a step is that of the step inside", file: "run/step.ts", from: "      this.ck = outer.ck;\n      this.lsym = outer.lsym;", to: "      this.lsym = outer.lsym;", on: ["a timer around an external"] },
];

/** The programs that the document shows (docs/design/cutoff-proof.md): what it says of each is so */
async function shown(): Promise<string[]> {
  const no: string[] = [], text = fs.readFileSync(new URL("../../../docs/design/cutoff-proof.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  // 7.3: `for each` is within one instance. `proved`, and two orders charge one card, each once
  const [svc, comp] = /### 7\.3[^]*?```\n([^]*?)\n\n(component [^]*?)```/.exec(text)?.slice(1) ?? [];
  if (!svc || !comp) return ["section 7.3 has no program"];
  if (check(svc, comp).result !== "proved") no.push("the program of section 7.3 is not proved");
  const sent: string[] = [], rt = new source.Runtime(await loadGenerated(load(svc, comp), tmp, "shown_cards"), { output: (o) => { sent.push(`${o.entity} pay[${o.key}]!${o.msg}`); } });
  for (const e of ["order-1", "order-2", "order-1"]) rt.receive(e, "cli", "Pay", ["#visa"]);
  if (sent.join() !== "order-1 pay[#visa]!Charge,order-2 pay[#visa]!Charge") no.push(`two orders with one card sent: ${sent.join()}`);
  // O6: two moves back that the declaration allows, between two steps, are reported as one that it does not (when this is repaired, the document changes with it)
  const svc2 = "type K = opaque\ntype H = timeline back 2 max 2\ncontract C { key k: K  message Req  message Ok  protocol { initial I  I ? Req -> W  W ! Ok -> I } }\nservice S { provides cli: C }\n";
  const line = load(svc2, "component X for S per id: K { var h: H  on cli?Req { h = now(H)  send cli!Ok } }\n"), told: unknown[] = [];
  let at = 10;
  const rt2 = new source.Runtime(await loadGenerated(line, tmp, "shown_moves"), { counters: { H: () => at }, output: () => {}, onBreach: (...b) => { told.push(b); } });
  rt2.receive("a", "cli", "Req", []);
  at = 6; // (by 8)
  rt2.receive("a", "cli", "Req", []);
  if (told.length !== 1) no.push(`O6: two moves back by 2 gave ${told.length} breaches`);
  return no;
}

let failed = 0;
try {
  if (argv.includes("--mutations")) {
    // (the runtime as it is passes on all that the mutants are held to)
    const sound = fresh();
    for (const [name, svc, comp] of DIRECTED) await program(source, name, svc, comp, tmp, 40, 1, sound);
    for (const f of [...sound.failures, ...(sound.cut ? [`${sound.cut} traces end early`] : [])]) { failed++; console.log(`  FAIL without a mutation: ${f}`); }
    await eachMutant(MUTATIONS, async (m, _check, load_) => {
      const R = (await load_("runtime/index.ts")) as Runtimes, t = fresh(), its = [...pool()].filter(([n]) => (m as typeof MUTATIONS[number]).on.includes(n));
      for (const [name, svc, comp] of its) await program(R, name, svc, comp, tmp, 40, 1, t);
      const ok = its.length > 0 && t.failures.length > 0;
      if (!ok) failed++;
      console.log(`  ${ok ? "ok  " : "FAIL"} ${m.name}: ${ok ? t.failures[0]!.slice(0, verbose ? 900 : 110) : "NOT FOUND"}`);
    }, true, false);
  } else {
  const t = fresh(), rounds = num("--rounds", 4);
  let seed = from;
  for (const [name, svc, comp] of pool()) {
    const t1 = Date.now();
    await program(source, name, svc, comp, tmp, rounds, seed++, t);
    if (verbose) console.log(`  ${name}: ${Date.now() - t1} ms`);
  }
  t.failures.push(...await shown());
  for (const f of t.failures) console.log(`  FAIL ${f}`);
  failed += t.failures.length;
  console.log(`two or three instances of one runtime: ${t.programs} programs, ${t.rounds} runs, ${t.calls} calls, ${t.nested} of them inside a call of another instance; ${t.cut} traces end early`);
  for (const [f] of FORMS) console.log(`  with ${f}: ${t.forms.get(f) ?? 0}`);
  for (const [f] of FORMS) if (!t.forms.get(f)) { failed++; console.log(`  FAIL no program has ${f}`); }
  if (t.cut > t.rounds / 10) { failed++; console.log("  FAIL too many traces end early"); }
  if (t.nested < t.calls / 20) { failed++; console.log("  FAIL too few calls inside another"); }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`${failed ? `instances-apart FAILED: ${failed}` : argv.includes("--mutations") ? `instances-apart PASSED: each of the ${MUTATIONS.length} mutations is found` : "instances-apart PASSED: each instance does what it does alone"} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
if (failed) process.exit(1);
