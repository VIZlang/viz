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
import { fileURLToPath } from "node:url";
import ts from "typescript";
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

const frozen = (x: unknown): void => { if (typeof x === "object" && x !== null) { Object.values(Object.freeze(x)).forEach(frozen); } };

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
    // (two instances may hold one object of these, which the runtime works out once for each port: one that is written in place throws)
    const its = this.rt as unknown as { sem: { ports: unknown[] }; peerStarts(i: number): unknown };
    its.sem.ports.forEach((_p, i) => { frozen(its.peerStarts(i)); });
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
  why ??= tablesApart(st.rt, lists.map((l) => l.entity));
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
interface Tally { programs: number; rounds: number; calls: number; nested: number; cut: number; none: string[]; forms: Map<string, number>; failures: string[] }

let modules = 0;
/** One program: its traces alone, and `rounds` times two or three of them together. */
async function program(R: Runtimes, name: string, svc: string, comp: string, tmp: string, rounds: number, seed: number, t: Tally): Promise<void> {
  const rnd = rng(seed);
  let pair: Pair, all: Trace[];
  // (only the model runs here. A random program may be one that `perOf` left without its `max`, or that the harness, or the search behind it, has no trace of: it is named, and counted)
  try { pair = load(svc, comp); all = traces(pair, 800).traces.filter((x) => x.steps.length > 1).sort((a, b) => b.steps.length - a.steps.length); }
  catch (e) { if (!RANDOM.some(([what]) => name.startsWith(`${what} `))) throw e; t.none.push(`${name}: ${(e as Error).message}`); return; }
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
const fresh = (): Tally => ({ programs: 0, rounds: 0, calls: 0, nested: 0, cut: 0, none: [], forms: new Map(), failures: [] });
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

/** Each is a part of an instance that two would share, or a step that one inside it leaves changed; with programs that find it, or the check that does (`by`) */
const MUTATIONS: (Mutation & { on: string[]; by?: "ends" | "listed" })[] = [
  { name: "whether a step was left half made is read off the last entry alone", file: "runtime/index.ts", from: "return !!this.partly(entity)?.half;", to: "return this.last?.of === entity && !!this.partly(entity)?.half;", on: [], by: "ends" },
  { name: "whether breaches were left untold is read off the last entry alone", file: "runtime/index.ts", from: "return !!this.partly(entity)?.untold;", to: "return this.last?.of === entity && !!this.partly(entity)?.untold;", on: [], by: "ends" },
  { name: "an entry that returned leaves what one before it left half made", file: "runtime/index.ts", from: "if (part) this.parts.set(entity, part); else this.parts.delete(entity);", to: "if (part) this.parts.set(entity, part);", on: [], by: "ends" },
  { name: "an entry that an error of the engine cut at its start leaves what one before it left half made", file: "runtime/index.ts", from: "this.cuts.set(entity, { e }); this.parts.delete(entity); throw e; }", to: "this.cuts.set(entity, { e }); throw e; }", on: [], by: "ends" },
  { name: "a new field of the runtime is on no list", file: "runtime/index.ts", from: "  private readonly parts = new Map<string, Part>();", to: "  private readonly parts = new Map<string, Part>();\n  private readonly more = new Map<string, Part>();", on: [], by: "listed" },
  { name: "a new field of an instance is on no list", file: "runtime/index.ts", from: "interface Instance {\n", to: "interface Instance {\n  more?: number;\n", on: [], by: "listed" },
  { name: "a new field of the state is on no list", file: "run/step.ts", from: "export interface State {\n", to: "export interface State {\n  more?: number;\n", on: [], by: "listed" },
  { name: "the step function adds to a field that is on no list", file: "run/step.ts", from: "    this.readsDone.add(at);", to: "    this.readsDone.add(at);\n    this.timers.push();", on: [], by: "listed" },
  { name: "a new table of a module is on no list", file: "runtime/index.ts", from: "const tops = new WeakMap<Map<string, number>, number>();", to: "const tops = new WeakMap<Map<string, number>, number>();\nconst moreTables = new Map<string, object>();", on: [], by: "listed" },
  { name: "the deadlines told are one table for all instances", file: "runtime/index.ts", from: "late: new Set(), lagged: new Set(), peer: new Map(), replies: new Map(), ...(thi", to: "late: new Set(), lagged: ((this as any).all ??= new Set()), peer: new Map(), replies: new Map(), ...(thi", on: ["two new around an external"] },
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
  const no: string[] = [], text = proofText;
  // 7.3: `for each` is within one instance. `proved`, and two orders charge one card, each once
  const [svc, comp] = /### 7\.3[^]*?```\n([^]*?)\n\n(component [^]*?)```/.exec(text)?.slice(1) ?? [];
  if (!svc || !comp) return ["section 7.3 has no program"];
  if (check(svc, comp).result !== "proved") no.push("the program of section 7.3 is not proved");
  const sent: string[] = [], rt = new source.Runtime(await loadGenerated(load(svc, comp), tmp, "shown_cards"), { output: (o) => { sent.push(`${o.entity} pay[${o.key}]!${o.msg}`); } });
  for (const e of ["order-1", "order-2", "order-1"]) rt.receive(e, "cli", "Pay", ["#visa"]);
  if (sent.join() !== "order-1 pay[#visa]!Charge,order-2 pay[#visa]!Charge") no.push(`two orders with one card sent: ${sent.join()}`);
  // Lemma 6: a counter that two instances share keeps to its declaration, so neither is told a breach: not the one that has a step after each move
  // back, nor the one for which the two are one fall of more than R
  const svc2 = "type K = opaque\ntype H = timeline back 2 max 2\ncontract C { key k: K  message Req  message Ok  protocol { initial I  I ? Req -> W  W ! Ok -> I } }\nservice S { provides cli: C }\n";
  const line = load(svc2, "component X for S per id: K { var h: H  on cli?Req { h = now(H)  send cli!Ok } }\n"), told: string[] = [];
  let at = 10;
  const rt2 = new source.Runtime(await loadGenerated(line, tmp, "shown_moves"), { counters: { H: () => at }, output: () => {}, onBreach: (e, b) => { told.push(`${e}: ${b.join()}`); } });
  const step = (to: number, ...on: string[]) => { at = to; for (const e of on) { const d = rt2.receive(e, "cli", "Req", []); for (const o of d.sent) rt2.settle(e, "cli", o.id); } };
  step(10, "a", "b"); step(8, "a"); step(6, "a", "b");
  if (told.length) no.push(`two moves back by 2, allowed by 'back 2 max 2', gave: ${told.join("; ")}`);
  step(5, "b"); // (a third move back: it is one too many for each)
  if (told.length !== 1 || !/^b: .*more than the 2 time/.test(told[0]!)) no.push(`a third move back gave: ${told.join("; ") || "no breach"}`);
  return no;
}

/** All that a runtime keeps, by the text of its modules: the fields of `Runtime`, of an instance, of its state and of `Semantics` (one that is not `readonly`, or
 *  that the class adds to), and what each module loaded with them keeps in a variable or in a table of its own */
function kept(src: string): Map<string, Set<string>> {
  const all = new Map<string, Set<string>>(["State", "Semantics", "Instance", "Runtime", "modules"].map((k) => [k, new Set()])), done = new Set<string>();
  const TABLES = ["Map", "Set", "WeakMap", "WeakSet"], ADDS = ["set", "add", "delete", "clear", "push", "pop", "shift", "unshift", "splice", "sort"];
  const visit = (file: string): void => {
    if (done.has(file)) return;
    done.add(file);
    const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    for (const s of sf.statements) {
      if (ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text.startsWith(".")) visit(path.join(path.dirname(file), s.moduleSpecifier.text.replace(/\.js$/, ".ts")));
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
        const made = d.initializer && ts.isNewExpression(d.initializer) && TABLES.includes(d.initializer.expression.getText()) && !d.initializer.arguments?.length;
        if (made || !(s.declarationList.flags & ts.NodeFlags.Const)) all.get("modules")!.add(d.name.getText());
      }
      if (ts.isInterfaceDeclaration(s) && ["State", "Instance"].includes(s.name.text)) for (const m of s.members) all.get(s.name.text)!.add(m.name!.getText());
      if (!ts.isClassDeclaration(s) || !["Runtime", "Semantics"].includes(s.name!.text)) continue;
      const its = all.get(s.name!.text)!, written = new Set<string>();
      // (what a field holds, through the indices: `this.seen[i].push`)
      const field = (e: ts.Expression): string | undefined => (ts.isElementAccessExpression(e) || ts.isNonNullExpression(e) ? field(e.expression) : ts.isPropertyAccessExpression(e) && e.expression.kind === ts.SyntaxKind.ThisKeyword ? e.name.text : undefined);
      const look = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ADDS.includes(n.expression.name.text)) written.add(field(n.expression.expression) ?? "");
        if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && ts.isElementAccessExpression(n.left)) written.add(field(n.left) ?? "");
        ts.forEachChild(n, look);
      };
      look(s);
      for (const m of s.members) {
        const name = m.name?.getText(), fixed = !!(ts.getCombinedModifierFlags(m as ts.Declaration) & ts.ModifierFlags.Readonly);
        if (ts.isPropertyDeclaration(m) && !(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) && (s.name!.text === "Runtime" || !fixed || written.has(name!))) its.add(name!);
        if (ts.isConstructorDeclaration(m)) for (const q of m.parameters) if (ts.getCombinedModifierFlags(q) && s.name!.text === "Runtime") its.add(q.name.getText());
      }
    }
  };
  visit(path.join(src, "runtime", "index.ts"));
  return all;
}
/** The tables of the document that say whose each of them is: name, and what its row says */
function whose(text: string): Map<string, Map<string, string>> {
  const all = new Map<string, Map<string, string>>();
  for (const [, head, rows] of text.matchAll(/^\| (Part|Of `\w+`|Of the modules) \|[^\n]*\n\|[-|]+\n((?:\|[^\n]*\n)+)/gm)) {
    const its = new Map<string, string>();
    for (const row of rows!.trim().split("\n")) { const [first, ...rest] = row.slice(1, -1).split(" | "); for (const [, n] of first!.matchAll(/`(\w+)[^`]*`/g)) its.set(n!, rest.at(-1)!.trim()); }
    all.set(head === "Part" ? "State" : head === "Of the modules" ? "modules" : head!.slice(4, -1), its);
  }
  return all;
}
/** That each thing of `kept` has a row in the document, and each row names one: a new field comes in with a word on whose it is */
function listed(src: string, text: string): string[] {
  const no: string[] = [], doc = whose(text), now = kept(src);
  for (const [of, names] of now) {
    const its = doc.get(of) ?? new Map<string, string>(), what = of === "modules" ? "the runtime's modules" : `\`${of}\``;
    if (!names.size) no.push(`no field of ${what} was found`);
    for (const n of names) if (!its.has(n)) no.push(`'${n}' of ${what} has no row in docs/design/cutoff-proof.md: say there whose it is, one instance's or all`);
    for (const n of its.keys()) if (!names.has(n)) no.push(`docs/design/cutoff-proof.md has a row for '${n}' of ${what}, which is gone`);
  }
  return no;
}
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const proofText = fs.readFileSync(new URL("../../../docs/design/cutoff-proof.md", import.meta.url), "utf8").replace(/\r\n/g, "\n"), tablesOf = whose(proofText).get("Runtime") ?? new Map<string, string>();
/** What the document says of the fields of a runtime, on one that had entries on `names`: a table by entity, or by instance key, has those names alone; and no
 *  two instances hold one object, but for what the document gives to the program */
function tablesApart(rt: source.Runtime, names: string[]): string | null {
  const its = rt as unknown as Record<string, unknown>;
  for (const [f, says] of tablesOf) {
    const by = /^by (entity|instance key)/.exec(says)?.[1];
    if (!by) continue;
    const t = its[f], keys = by === "entity" ? names : names.map(keyOf);
    if (!(t instanceof Map)) return `'${f}' is no table ${says}`;
    for (const k of t.keys()) if (!keys.includes(k as string)) return `'${f}', a table ${says}, has the key ${JSON.stringify(k)}`;
  }
  const of = new Map<object, string>();
  const walk = (x: unknown, e: string, at: string): string | null => {
    if (typeof x !== "object" || x === null || Object.isFrozen(x)) return null;
    const had = of.get(x);
    if (had !== undefined) return had.split("\n")[0] === e ? null : `'${e}' and '${had.split("\n")[0]}' hold one object: ${at}, and ${had.split("\n")[1]}`;
    of.set(x, `${e}\n${at}`);
    const parts: [string, unknown][] = x instanceof Map ? [...x].flatMap(([k, v], i) => [[`key ${i}`, k], [`entry ${i}`, v]] as [string, unknown][]) : x instanceof Set ? [...x].map((v, i) => [`member ${i}`, v]) : Object.entries(x);
    for (const [k, v] of parts) { if (at === "instance" && k === "rules") continue; const got = walk(v, e, `${at}.${k}`); if (got) return got; }
    return null;
  };
  for (const [e, inst] of its.instances as Map<string, object>) { const got = walk(inst, e, "instance"); if (got) return got; }
  return null;
}

/** How the last entry on an entity ended (`cutByClock`, `takenDespite`, `halfMade`, `untold`) is asked after the entry: what an entry on another entity
 *  wrote in between is no part of the answer. Each row ends an entry on `a` in another way, by a function of the host that throws (`host`) or by an error
 *  of the engine in one of the runtime's own (`own`); then it is asked at once, and again once `b` had an entry that returned, and one that threw */
async function ends(R: Runtimes): Promise<string[]> {
  const svc = `type K = opaque
type H = timeline back 1 max 1
contract C { key k: K  message Req  message Ok  protocol { initial I  I ? Req -> W  W ! Ok -> I } }
service S { provides cli: C  external ok(): bool  time { timer lag 1ms } }`;
  const comp = "component X for S per id: K { var h: H  timer tm  on cli?Req { h = now(H)  if ok() { start tm after 5ms }  send cli!Ok }  on tm { } }";
  const g = await loadGenerated(load(svc, comp), tmp, "ends"), no: string[] = [], seen = new Set<string>();
  const ROWS: [name: string, back: boolean, host: string[], own: string[], is: string][] = [
    ["a step", false, [], [], "-"], ["a step with a breach", true, [], [], "-"],
    ["a step that an external ends", false, ["ok"], [], "-"], ["the same, with a breach", true, ["ok"], [], "-"],
    ["a step that the clock ends", false, ["clock"], [], "cut"],
    ["a step whose output throws", false, ["output"], [], "taken, half"], ["a step whose schedule throws", false, ["schedule"], [], "taken, half"],
    ["a step whose timer an error of the engine keeps from the host", false, [], ["hand"], "taken, half"],
    ["a step whose breach an error of the engine keeps from the host", true, [], ["identify"], "taken, half, untold"],
    ["a step that an external ends, with a breach that an error of the engine keeps from the host", true, ["ok"], ["identify"], "untold"],
  ];
  for (const [name, back, host, own, is] of ROWS) for (const between of ["b returns", "b throws"]) for (const cut of [false, true]) {
    let on = false, at = 10, now = 1_000;
    const may = (what: string) => { if (on && host.includes(what)) throw new Error(`${what} is down`); };
    const rt = new R.Runtime(g, {
      clock: () => { may("clock"); return now++; }, counters: { H: () => at }, externals: { ok: () => { may("ok"); return true; } },
      output: () => { may("output"); }, schedule: () => { may("schedule"); }, unschedule: () => {}, onBreach: () => {},
    } as source.RuntimeOptions) as source.Runtime & Record<string, unknown>;
    const req = (e: string) => { for (const o of rt.receive(e, "cli", "Req", []).sent) rt.settle(e, "cli", o.id); };
    req("a"); req("b");
    on = true; at = back ? 1 : 10;
    const were = own.map((k) => [k, rt[k]] as const);
    for (const k of own) (rt as Record<string, unknown>)[k] = () => { throw new RangeError("Maximum call stack size exceeded"); };
    let e: unknown;
    try { rt.receive("a", "cli", "Req", []); } catch (x) { e = x; }
    on = false;
    for (const [k, f] of were) (rt as Record<string, unknown>)[k] = f;
    const says = () => [rt.cutByClock("a", e) && "cut", rt.takenDespite("a", e) && "taken", rt.halfMade("a") && "half", rt.untold("a") && "untold"].filter(Boolean).join(", ") || "-";
    const first = says();
    if (between === "b throws") { on = true; host.push("output"); }
    try { rt.receive("b", "cli", "Req", []); } catch { /* as the row wants it */ }
    if (between === "b throws") { on = false; host.pop(); }
    const then = says();
    for (const x of first.split(", ")) seen.add(x);
    // the next entry on `a`, which returns, or which an error of the engine cuts at its start: what the one before it left is no more
    const was = rt.waiting;
    if (cut) (rt as Record<string, unknown>).waiting = () => { throw new RangeError("Maximum call stack size exceeded"); };
    let e2: unknown;
    try { rt.settle("a", "cli", "none"); } catch (x) { e2 = x; }
    (rt as Record<string, unknown>).waiting = was;
    try { rt.settle("b", "cli", "none"); } catch { /* as it likes */ }
    const next = [rt.cutByClock("a", e2) && "cut", rt.halfMade("a") && "half", rt.untold("a") && "untold"].filter(Boolean).join(", ") || "-";
    if (next !== (cut ? "cut" : "-")) no.push(`${name}, and then an entry that ${cut ? "an error of the engine cuts at its start" : "returns"}: its end is '${next}'`);
    if (first !== is) no.push(`${name}: its end is '${first}', and not '${is}'`);
    if (then !== first) no.push(`${name}: its end is '${first}', and '${then}' once ${between}`);
  }
  for (const x of ["-", "cut", "taken", "half", "untold"]) if (!seen.has(x)) no.push(`no entry ends as '${x}'`);
  return no;
}

let failed = 0;
try {
  if (argv.includes("--mutations")) {
    // (the runtime as it is passes on all that the mutants are held to)
    const sound = fresh();
    for (const [name, svc, comp] of DIRECTED) await program(source, name, svc, comp, tmp, 40, 1, sound);
    for (const f of [...sound.failures, ...(sound.cut ? [`${sound.cut} traces end early`] : [])]) { failed++; console.log(`  FAIL without a mutation: ${f}`); }
    for (const f of [...await ends(source), ...listed(SRC, proofText)]) { failed++; console.log(`  FAIL without a mutation: ${f}`); }
    await eachMutant(MUTATIONS, async (m, _check, load_, dir) => {
      const { on, by } = m as typeof MUTATIONS[number], R = (await load_("runtime/index.ts")) as Runtimes, t = fresh(), its = [...pool()].filter(([n]) => on.includes(n));
      for (const [name, svc, comp] of its) await program(R, name, svc, comp, tmp, 40, 1, t);
      if (by) t.failures.push(...by === "ends" ? await ends(R) : listed(dir, proofText));
      const ok = its.length + (by ? 1 : 0) > 0 && t.failures.length > 0;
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
  t.failures.push(...await shown(), ...await ends(source), ...listed(SRC, proofText));
  for (const f of t.failures) console.log(`  FAIL ${f}`);
  failed += t.failures.length;
  console.log(`two or three instances of one runtime: ${t.programs} programs, ${t.rounds} runs, ${t.calls} calls, ${t.nested} of them inside a call of another instance; ${t.cut} traces end early`);
  for (const x of t.none) console.log(`  no trace of ${x}`);
  if (t.none.length > t.programs / 50) { failed++; console.log("  FAIL too many programs have no trace"); }
  for (const [f] of FORMS) console.log(`  with ${f}: ${t.forms.get(f) ?? 0}`);
  for (const [f] of FORMS) if (!t.forms.get(f)) { failed++; console.log(`  FAIL no program has ${f}`); }
  if (t.cut > t.rounds / 10) { failed++; console.log("  FAIL too many traces end early"); }
  if (t.nested < t.calls / 20) { failed++; console.log("  FAIL too few calls inside another"); }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`${failed ? `instances-apart FAILED: ${failed}` : argv.includes("--mutations") ? `instances-apart PASSED: each of the ${MUTATIONS.length} mutations is found` : "instances-apart PASSED: each instance does what it does alone"} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
if (failed) process.exit(1);
