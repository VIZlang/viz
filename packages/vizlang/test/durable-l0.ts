// G7 of docs/design/durable-proof.md, the bounded check of lemma L0 (docs/design/durable-l0.md): the thin runtime
// refines the model. For each example, each conformance case and the pairs written for it (`INLINE`), the reference explorer's runs (the shortest run to
// each coverage target, test/conformance/harness.ts `traces`, over the step function with the checker's options) are
// played on the model and on the runtime with the module `viz gen` writes, side by side. The runtime sees only what
// it sees in production: a delivery when the model delivers (the late send of durable-l0.md, section 3), the
// settlement of a message when the peer takes it or the network loses it, the clock and the counters, and the firing
// of its timers and timeouts with the generations it scheduled. After every step the runtime's instance, through the
// abstraction alpha of durable-l0.md (section 4), must equal the component part of the model's state, strictly
// (-0 is not 0): the variables, the protocol states, the conversations, the messages from the component, the `dedup`
// records the model keeps, the monitors and goals, and the parts of time. A step the model refuses must be refused by
// the runtime with the same violation, message and events, its instance unchanged; the outcome and events of every
// delivery must agree. Deliveries that follow one another on a queue are played as one unit (L0-F16), as the durable
// runtime takes them: message by message, the model's steps. Some configuration the runtime keeps of a port's peer must reach the model's peer state (I6),
// one it follows where the runtime has seen the port whole.
//
// The renamings of durable-l0.md (lemma R) are fixed to the identity here: the runtime's `new` gives the values the
// model's gives, the instance key is the model's, the instants and counters start where the model's do, and the
// `dedup` ids are matched by the delivery that numbered them; the runtime holds each counter and timeline value less
// its first reading (η, the fix of L0-F7), which the comparison adds back. An external predicate answers both sides from one
// script: each call of the runtime must be the model's call of the same step, in order, with the same external and
// arguments; a pure one is answered alike for alike arguments (the condition C2 of durable-l0.md).
//
// With `--late-settle`, the transport settles each message the peer takes only after the runtime's next step: the
// peer's answer arrives before the acknowledgement of what it took, and the runtime must infer the receipts the answer
// implies (L0-F1, the lazy receipt made operational) to agree with the model all the same. Alpha is compared also
// while settlements are held back, up to the messages the model's peer took that the runtime still holds (G, lemma F
// of durable-l0.md); a delivery the runtime defers for a receipt (C4r), or a step it refuses as `queue_full` while
// the model takes it, must change nothing, and is made again once the settlements come. With `--strict-g` as well,
// the run the proof built before lemma F (every receipt where the runtime takes the message off) is played beside
// the trace and compared with G empty: it fails on `inline/cx2` (CX2).
//
// With `--findings`, it runs instead the reproductions of the findings of durable-l0.md (section 7) and of CX1 and CX2
// (section 5.2), the divergences
// of the runtime from the model that the runs above cannot show (they come from an environment that only the runtime
// sees), each now a check that the runtime does what the model does there; it fails if a finding is present again.
//
//   tsx test/durable-l0.ts [--max-states N] [--viz-run] [--late-settle [--strict-g]] [filter]
//   tsx test/durable-l0.ts --findings
//   tsx test/durable-l0.ts --mutations [text in a name]   (the rule of L0-F8, broken in each of its parts)
// (An unknown option, a wrong value, --strict-g without --late-settle, or a filter that matches nothing is an error.)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DslComponent } from "../src/check/impl.js";
import { datesOf, unitStart } from "../src/lang/dates.js";
import { Value, isFinal } from "../src/lang/typecheck.js";
import { Action, Conv, Ded, Msg, Semantics, State, StepResult } from "../src/run/step.js";
import { Delivery, Outbound, Runtime, type Scheduled } from "../src/runtime/index.js";
import { rng } from "./differential/generate-timed.js";
import { holds } from "./peer-worlds.js";
import { Pair, VirtualTime, dateBase, domains, eventName, inProcessOnly, load, loadGenerated, semantics, strictEqual, strictText, traces, type Trace } from "../../../test/conformance/harness.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const argv = process.argv.slice(2);
// a selection that plays nothing, and an option this script does not know, are errors, never an empty pass
const usage = (why: string): never => {
  console.error(`durable-l0: ${why}\nusage: tsx test/durable-l0.ts [--max-states N] [--viz-run] [--late-settle [--strict-g]] [filter]\n       tsx test/durable-l0.ts --findings\n       tsx test/durable-l0.ts --mutations [filter]`);
  process.exit(2);
};
const maxAt = argv.indexOf("--max-states");
if (maxAt >= 0 && !/^[1-9]\d*$/.test(argv[maxAt + 1] ?? "")) usage(`--max-states needs a positive integer, not ${argv[maxAt + 1] ?? "nothing"}`);
for (const a of argv) if (a.startsWith("--") && !["--max-states", "--viz-run", "--late-settle", "--strict-g", "--findings", "--mutations"].includes(a)) usage(`unknown option ${a}`);
if (argv.includes("--findings") && argv.length > 1) usage("--findings takes no other option and no filter");
if (argv.includes("--mutations") && (argv.length > 2 || argv.slice(1).some((a) => a.startsWith("--")))) usage("--mutations takes no other option, and one filter at most");
if (argv.includes("--strict-g") && !argv.includes("--late-settle")) usage("--strict-g needs --late-settle");
/** the generated contracts with messages that cross; those that a component cannot follow without a violation are left out */
const KEYED_CROSSINGS = 40;
const CROSSINGS = 100;
const MAX_STATES = maxAt >= 0 ? Number(argv[maxAt + 1]) : 20_000;
/** `--viz-run`: the model is `viz run`'s step function (it keeps every memo entry of the pure externals) instead of
 *  the checker's (which forgets an entry once its opaque arguments leave the state) */
const VIZ_RUN = argv.includes("--viz-run");
/** `--late-settle`: the transport settles each message the peer takes only after the runtime's next step (L0-F1:
 *  the peer's answer reaches the runtime before the acknowledgement of what it took); the runtime must infer the
 *  receipts the answer implies, and agree with the model all the same */
const LATE = argv.includes("--late-settle");
/** `--strict-g` (with `--late-settle`): besides the trace's run, the run the proof before the repair of L0-G built
 *  is played: the trace with each receipt whose settlement is held back moved to where the runtime takes the message
 *  off (as it settles it, or cuts it), so that the runtime never holds a message the model's peer took (G empty). It
 *  must be a run of the model with alpha the runtime's state at every step; CX2 (`inline/cx2`) shows it is not. It
 *  runs on the pairs without externals (it answers none); the network's copies of a message from the component are
 *  told apart from the runtime's by provenance (`Tagged`). Without it, alpha is compared, while settlements are held
 *  back, up to G (durable-l0.md, 4.1): the runtime's queues from the component may hold, besides the model's,
 *  messages the model's peer took whose settlement is held back */
const STRICT_G = argv.includes("--strict-g");
const filters = argv.filter((a, k) => !a.startsWith("--") && (maxAt < 0 || k !== maxAt + 1)), filter = filters[0];
if (filters.length > 1) usage(`one filter, not ${filters.length}: ${filters.join(", ")}`);

/** The runtime's instance, as `Runtime` keeps it (private there: read, never written, by this test). */
interface Inst { broker?: { kept: Map<string, { id?: string; d?: number }>; ans: Map<string, { id?: string; d: number }> }; state: State; inflight: Map<string, string[]>; seen: Map<string, number>[]; peer: Map<string, Side>; unit?: unknown }
/** What it knows of a peer (`PeerSide` and `PeerConf` of src/runtime/index.ts): the component's originals some
 *  configuration has not passed, and the configurations. */
interface Side { log: { n: number; m: string; id?: string; skip: boolean; a?: number; v?: boolean }[]; cfg: Conf[]; fol?: Conf[]; w?: number }
interface Conf { e: string; p: number[]; f: string[]; u: string[] }
/** The statistics of a pair: comparisons of alpha, of them those with G not empty, comparisons of a peer's side, external calls, deferrals. */
/** the runtime under test bounds each side at once (`peerBound`): the peer's run is then followed only as its own mirror */
let narrow = false;
interface Stats { units: number; mixed: number; rejected: number; compared: number; withG: number; peers: number; calls: number; deferred: number; waits: number; ignored: number; /** late `Ack`s whose time ended, and those that came after it */ ended: number; came: number }
const instOf = (rt: Runtime, entity: string): Inst | undefined => (rt as unknown as { instances: Map<string, Inst> }).instances.get(entity);

/** A message on the network the test plays: its id, values, and whether it is a copy; from the component, `env` marks
 *  a copy the network made (rule 7), which the runtime never holds. */
/** a message of the strict run (--strict-g) with its provenance */
type Tagged = Msg & { tid?: string; net?: true };
interface Flying { m: string; a: Value[]; id: string; d?: 1; key?: Value; env?: true; after?: number; moves?: boolean; /** F9': the broker's count of its sends of it */ nth?: number }

/** One message of a queue as alpha compares it: its name and values (a copy flag and a model id are the network's). */
const plainOf = (m: Msg) => ({ m: m.m, a: m.a }), msgOf = plainOf;
/** and one from the component to a broker, with its stale mark (F9') */
const toBroker = (m: Msg) => ({ ...plainOf(m), g: m.g ?? 0 });

/** Plays one trace; returns the first difference, or null; counts the comparisons made. */
async function play(pair: Pair, sem: Semantics, made: Value[], tr: Trace,
  mk: (o: ConstructorParameters<typeof Runtime>[1]) => Runtime, entity: string, stats: Stats): Promise<string | null> {
  const ports = sem.ports;
  const vt = new VirtualTime();
  const base = dateBase(pair.component.clocks);
  vt.now = base;
  const pure = new Set(pair.service.pure ?? []);
  // one script of external results for both sides: the model's calls take them in order; the runtime's impure calls
  // must be the model's same calls, in the same order, with the same external and arguments, and get the model's
  // results; a pure one gets the result first given for its arguments
  const known = new Map<string, boolean>();
  let script: boolean[] = [], given: { name: string; args: string; result: boolean }[] = [];
  // the first call of the runtime that is not the model's, in the step being played
  let callDiff: string | null = null;
  const modelAnswer = (name: string, args: Value[]): boolean => {
    const k = JSON.stringify([name, args]);
    if (pure.has(name) && known.has(k)) return known.get(k)!;
    if (!script.length) throw new Error(`the model called '${name}' beyond the trace's results`);
    const v = script.shift()!;
    if (pure.has(name)) known.set(k, v); else given.push({ name, args: strictText(args), result: v });
    return v;
  };
  const externals: Record<string, (...a: Value[]) => boolean> = {};
  for (const name of pair.service.externals.keys()) {
    externals[name] = (...a: Value[]) => {
      const k = JSON.stringify([name, a]);
      if (pure.has(name)) {
        if (!known.has(k)) { callDiff ??= `the runtime called the pure '${name}' with ${strictText(a)}, which the model never answered`; return false; }
        stats.calls++;
        return known.get(k)!;
      }
      const c = given.shift();
      stats.calls++;
      if (!c) { callDiff ??= `the runtime called '${name}' with ${strictText(a)}, more often than the model`; return false; }
      if (c.name !== name || c.args !== strictText(a)) callDiff ??= `the runtime called '${name}' with ${strictText(a)} where the model called '${c.name}' with ${c.args}`;
      return c.result;
    };
  }
  // the runtime's `new`: the values the model's `new` gave in the same step, in order (lemma R)
  let fresh: Value[] = [];
  const sent: Outbound[] = [];
  const breaches: string[] = [];
  const options: ConstructorParameters<typeof Runtime>[1] = { externals, output: (o) => { sent.push(o); }, onBreach: (_e, b) => { breaches.push(...b); }, ...vt.options, counters: Object.fromEntries(sem.lines.map((l) => [l.name, () => vt.line.get(l.name) ?? 0])),
    instanceKey: () => "#1", fresh: () => { if (!fresh.length) throw new Error("the runtime made a value with `new` that the model did not"); return fresh.shift() as string; } };
  const rt = mk(options);

  const slot = (i: number, key: Value | undefined) => (sem.kind[i] === "keyed" ? `${i}|${JSON.stringify(key)}` : `${i}|`);
  const toComp = new Map<string, Flying[]>(), fromComp = new Map<string, Flying[]>();
  const last = new Map<string, Flying>();
  // F9': the message that the broker holds for each queue, with the count of its sends; and the count of the last one that arrived
  const atBroker = new Map<string, Flying>(), arrived = new Map<string, number>(), isBroker = ports.map((p) => !!pair.service.broker?.[p.name]?.redeliver);
  // the queues to a `provides` port on which a message with a value of an opaque or ordered type was rejected: the
  // model keeps it as the client's last message, and the runtime follows no run that sends it (lemma F, L0-F8)
  const unfollowed = new Set<string>();
  // the queues whose conversation opened while the model's peer was elsewhere than at the start: it had sent the message
  // before its last conversation ended, or its opening was turned away. The runtime follows no run of that peer (5.2)
  const behind = new Set<string>();
  /** the queues whose peer sent early what lemma F's runs do not send early: its run is another than the followed ones, also
   *  once the message it sent early past has left the log, until one of them is where it is */
  const crossed = new Set<string>();
  /** the messages the component sent on each queue; a broker's redelivery that left before the last of them crosses it: the
   *  run that sends it so early is not followed either */
  const answers = new Map<string, number>();
  // the messages rejected on a queue that may be reordered: each is a send the component has not taken (I6's `u`)
  const untaken = new Map<string, string[]>();
  const q = (m: Map<string, Flying[]>, k: string) => { if (!m.has(k)) m.set(k, []); return m.get(k)!; };
  const exch = ports.map((): Value | undefined => undefined);
  // the `dedup` ids: the runtime's number of a message, by port, to the model's id of the same message
  const ids = ports.map(() => new Map<number, number>());
  let peer = 0;
  // whether a step of the instance has read the counters yet, and the moves back the model made before that
  let read = false;
  // whether the runtime has read the counters since the model last moved one (it reads them at its next step)
  let linesRead = true;
  const preBack = new Map<string, number>();
  const counter = new Map<string, number>();
  // lemma R's η: the runtime holds each counter and timeline value less its first reading (its origin, L0-F7); the
  // model's run here starts its counters at 0 and may move them before the instance's first step, so the model's
  // values are the runtime's plus the counters' values at that step
  let origin: number[] = sem.lines.map(() => 0);
  const take = () => {
    for (const o of sent.splice(0)) {
      const i = ports.findIndex((p) => p.name === o.port);
      if (sem.kind[i] === "exchange" && !ports[i].provided) exch[i] = o.key;
      const on = slot(i, sem.kind[i] === "keyed" ? o.key : undefined);
      answers.set(on, (answers.get(on) ?? 0) + 1);
      q(fromComp, on).push({ m: o.msg, a: datesOf(ports[i].contract.messages.get(o.msg)!.fields, o.values, "in") as Value[], id: o.id });
    }
  };

  /** the values the model's state holds without what a rejected message with a value left there (`unfollowed`) */
  const keptTexts = (s: State, r: State): Set<string> => {
    const out = new Set<string>(), own = JSON.parse(JSON.stringify({ ...s, px: null, uk: null, fg: null })) as State;
    for (const sl of unfollowed) {
      const i = Number(sl.slice(0, sl.indexOf("|")));
      if (sem.kind[i] === "plain") { own.ci[i] = []; own.last[i] = r.last[i]; continue; }
      const c = own.cv![i].find((x) => slot(i, x.k) === sl);
      if (c) { c.ci = []; c.last = r.cv![i].find((x) => slot(i, x.k) === sl)?.last ?? null; }
    }
    const walk = (x: unknown) => { if (typeof x === "string") out.add(x); else if (x && typeof x === "object") Object.values(x).forEach(walk); };
    walk(own);
    return out;
  };

  /** F9' (f9-redelivery-proof.md, 9.4, relation (b)): on the port of a broker the states are compared once the settlements held back
   *  (`g`) have come, on a copy of the runtime's instance */
  const onceSettled = (g: Set<string>): Inst | undefined => {
    const inst = instOf(rt, entity), back = owed.filter((o) => g.has(o.id) && isBroker[ports.findIndex((p) => p.name === o.port)]);
    const off = [...ended].flatMap(([sl, fs]) => fs.filter((f) => g.has(f.id)).map((f) => ({ port: ports[Number(sl.slice(0, sl.indexOf("|")))].name, id: f.id })));
    if (!inst || !(back.length + off.length)) return inst;
    const copy = mk({ ...options, output: () => {}, schedule: () => {}, onBreach: () => {} });
    copy.importInstance(entity, rt.exportInstance(entity));
    for (const o of off) copy.settle(entity, o.port, o.id, "lost"); // (as in the model: it is off its queue, and the broker has the message)
    for (const o of back) copy.settle(entity, o.port, o.id);
    return instOf(copy, entity);
  };
  /** alpha: the component part of the model state that the runtime's instance stands for (durable-l0.md, 4.1). `g`:
   *  the ids of the messages the model's peer took whose settlement is held back (--late-settle): those the runtime
   *  still holds are the set G, which alpha leaves out of the queues from the component (L0-G) */
  const alphaDiff = (s: State, g: Set<string> = new Set(), shadow = false): string | null => {
    stats.compared++;
    const inst = onceSettled(g);
    const held = (sl: string) => (inst?.inflight.get(sl) ?? []).map((id) => g.has(id));
    if (inst && [...inst.inflight.values()].some((ids) => ids.some((id) => g.has(id)))) stats.withG++;
    const r: State = inst ? (rt as unknown as { whole(i: Inst): State }).whole(inst) : (sem.initial(sem.opts.per ? { key: "#1" } : {}) as { state: State }).state;
    const shift = (t: number | null | undefined) => (t === null || t === undefined ? t : t - base);
    const diff = (what: string, a: unknown, b: unknown) => (strictEqual(a, b) ? null : `${what}: runtime ${strictText(a)}, model ${strictText(b)}`);
    // the variables (an instant held in one, or in a map entry, is the runtime's clock: from the trace's start)
    const timeVars = new Set(pair.component.vars.filter((v) => v.type.k === "time").map((v) => v.name));
    const lineVars = new Map(pair.component.vars.flatMap((v) => (v.type.k === "timeline" ? [[v.name, sem.lines.findIndex((l) => l.name === (v.type as { name: string }).name)] as const] : [])));
    const entryTimes = new Map(pair.component.vars.flatMap((v) => (v.type.k === "map" ? [[v.name, [...v.type.fields.filter((f) => f.type.k === "time").map((f) => f.name), ...(v.type.timers ?? [])]] as const] : [])));
    const vars = Object.fromEntries(Object.entries(r.v).map(([n, x]) => [n, timeVars.has(n) && typeof x === "number" ? shift(x)
      : lineVars.has(n) && typeof x === "number" ? x + origin[lineVars.get(n)!]
      : entryTimes.has(n) ? (x as unknown as [Value, Record<string, Value>][]).map(([k, rec]) => [k, Object.fromEntries(Object.entries(rec).map(([f, y]) => [f, entryTimes.get(n)!.includes(f) && typeof y === "number" ? shift(y) : y]))])
      : x]));
    let d = diff("variables", vars, s.v) ?? diff("monitors", r.mon, s.mon) ?? diff("goals", r.goal, s.goal) ?? diff("instance key", r.ik, s.ik);
    if (d) return d;
    // the messages from the component, the network's copies left out
    const coOf = (rq0: Msg[], mq: Msg[], sl: string): string | null => {
      const msgOf = isBroker[Number(sl.slice(0, sl.indexOf("|")))] ? toBroker : plainOf;
      const inG = held(sl), rq = rq0.filter((_m, k) => !inG[k]);
      const own = (m: Msg) => !(m as Tagged).net;
      if (shadow) return diff(`messages from the component on ${sl}`, rq.map(msgOf), mq.filter(own).map(msgOf));
      const fl = fromComp.get(sl) ?? [];
      if (fl.length !== mq.length) return `the test's network holds ${fl.length} message(s) from the component on ${sl}, the model ${mq.length}`;
      return diff(`messages from the component on ${sl}`, rq.map(msgOf), mq.filter((_m, k) => !fl[k].env).map(msgOf));
    };
    for (let i = 0; i < ports.length; i++) {
      if (sem.kind[i] === "plain") {
        d = diff(`protocol state of ${ports[i].name}`, r.mv[i], s.mv[i]) ?? coOf(r.co[i], s.co[i], slot(i, undefined));
        if (d) return d;
        continue;
      }
      // the conversations: the model's entries that hold something of the component (alpha drops the others), by key
      const fl = (c: Conv) => fromComp.get(slot(i, c.k)) ?? [];
      // F9', relation (a): the model has the broker's message from its send, and the runtime from its first arrival
      const cameTo = (c: Conv) => (c.rd && atBroker.has(slot(i, c.k)) ? arrived.get(atBroker.get(slot(i, c.k))!.id) : undefined);
      const mine = (c: Conv) => c.o === 1 || cameTo(c) !== undefined
        || (shadow ? c.co.some((m) => !(m as Tagged).net) : c.co.some((_m, k) => !fl(c)[k]?.env));
      // a conversation the runtime keeps only for messages of G (closed, all of its queue taken in the model's run) is
      // one the model forgot (L0-G: its peer starts again)
      const onlyG = (c: Conv) => c.o === 0 && c.co.length > 0 && held(slot(i, c.k)).every((x) => x);
      const want = s.cv![i].filter(mine), got = r.cv![i].filter((c) => !onlyG(c));
      const keyOf = (c: Conv) => JSON.stringify(c.k);
      if (diff(`conversations of ${ports[i].name}`, got.map(keyOf).sort(), want.map(keyOf).sort())) return `conversations of ${ports[i].name}: runtime ${got.map(keyOf).join(",")}, model ${want.map(keyOf).join(",")}`;
      for (const c of want) {
        const g = got.find((x) => keyOf(x) === keyOf(c))!;
        const part = (x: Conv) => ({ o: x.o, mv: x.mv, te: shift(x.te), rd: x.rd ? msgOf(x.rd) : undefined, nk: x.nk, gu: x.gu ?? 0 });
        const N = pair.service.broker?.[ports[i].name]?.deadLetter, n = cameTo(c);
        const kept = (x: Conv) => ({ ...part(x), ...(n === undefined ? { rd: undefined, nk: undefined } : N !== undefined && x.nk! <= N ? { nk: Math.min(n, N) } : {}) });
        d = diff(`conversation ${ports[i].name}[${keyOf(c)}]`, part(g), { ...kept(c), te: c.te }) ?? coOf(g.co, c.co, slot(i, c.k));
        if (d) return d;
      }
    }
    // the `dedup` records the model keeps: each one the runtime's, by port, key, id (renamed) and replies
    for (const m of s.dd ?? []) {
      const ok = (r.dd ?? []).some((x: Ded) => x.p === m.p && strictEqual(x.k, m.k) && ids[x.p].get(x.id) === m.id && strictEqual(x.r.map(msgOf), m.r.map(msgOf)));
      if (!ok) return `the model's dedup record ${strictText(m)} has no runtime record (runtime: ${strictText(r.dd)})`;
    }
    // the memo of the pure externals: every entry the checker's model keeps, with the same result (condition C2)
    for (const m of s.px ?? []) {
      const x = (r.px ?? []).find((y) => y.n === m.n && strictEqual(y.a, m.a));
      // (one the model keeps only for a rejected message, `unfollowed`, is not in the run the runtime follows: a value of it
      // is nowhere in the model's state less that queue's messages of the peer, with the runtime's own last one)
      if (!x && !VIZ_RUN && (!unfollowed.size || sem.pure.get(m.n)!.every((k) => m.a[k] === null || keptTexts(s, r).has(m.a[k] as string)))) return `the model's memo of ${m.n}${strictText(m.a)} has no entry in the runtime`;
      if (x && x.r !== m.r) return `memo ${m.n}${strictText(m.a)}: runtime ${x.r}, model ${m.r}`;
    }
    if (sem.timed) {
      // a timer at a date (F5b): the runtime arms it at the first instant of its unit (`epoch`), the model waits for
      // the unit's boundary (`ta`)
      const tm = s.tm!.map((h, k) => {
        const w = s.dk?.ta[k];
        return w ? unitStart(w.d, sem.dclocks[w.c]) - base : h;
      });
      // an instance whose first step was refused has not kept a reading of its date clocks: alpha gives the units at its
      // `now`, which its next step reads as well
      const dk = r.dk && { ...r.dk };
      if (dk && dk.t[0] < 0 && !rt.sem.syncDates({ ...r, dk })) return "the instance begins outside the ranges";
      d = diff("now", shift(r.now), s.now) ?? diff("timers", r.tm!.map(shift), tm) ?? diff("timed monitors", r.tc!.map((x) => x.map(shift)), s.tc)
        ?? (s.dk ? diff("date clocks", { t: dk!.t, h: dk!.h.map(shift) }, { t: s.dk.t, h: s.dk.h }) : null);
      if (d) return d;
    }
    if (s.tl && linesRead) { d = diff("timelines", { h: r.tl!.h.map((h, k) => h + origin[k]), r: r.tl!.r }, { h: s.tl.h, r: s.tl.r.map((x, k) => x + (preBack.get(sem.lines[k].name) ?? 0)) }); if (d) return d; }
    return null;
  };
  /** I6 (durable-l0.md): the run the model makes is one explanation of what the runtime saw, so on every queue some
   *  configuration of the peer's side reaches the model's peer state, by the takes of the messages the model's peer
   *  took and the configuration has not passed, and the sends the component has not taken yet (and, with a fault
   *  budget, the moves the runtime cannot see). Where the network is seen whole and nothing is held back, a followed
   *  configuration does too, unless the trace's peer sent early what lemma F's runs do not send early (then the run
   *  the runtime follows is another one) */
  const peerDiff = (s: State): string | null => {
    const inst = onceSettled(new Set(owed.map((o) => o.id)));
    if (!inst) return null;
    const move = (rt as unknown as { peerMove(i: number, e: string, dir: string, m: string): string | undefined }).peerMove.bind(rt);
    for (let i = 0; i < ports.length; i++) {
      const p = ports[i], sends = Semantics.peerSendDir(p), takes = Semantics.peerRecvDir(p);
      const fault = (k: string) => sem.faults.some((x) => x.kind === k && x.ports.includes(i) && x.n !== 0);
      const loss = fault("loss"), dup = fault("dup"), ordered = !fault("reorder") && !p.contract.orderNone;
      // (a peer's final state on a conversation counts as its initial one: the runtime starts it again there)
      const queues: [string, string][] = sem.kind[i] === "plain" ? [[slot(i, undefined), s.ev[i]]] : s.cv![i].filter((c) => c.o === 1).map((c) => [slot(i, c.k), isFinal(p.contract, c.ev) ? p.contract.initial : c.ev]);
      for (const [sl, ev] of queues) {
        // a side the runtime does not keep is the start: the peer at its initial state, with nothing sent to it
        const start = (): Conf[] => [{ e: p.contract.initial, p: [], f: [], u: [] }];
        const side: Side = inst.peer.get(sl) ?? { log: [], cfg: start(), fol: start() };
        stats.peers++;
        const there = new Set((fromComp.get(sl) ?? []).filter((x) => !x.env).map((x) => x.id));
        // (the late `Ack`s whose time ended: the model's peer did not take them, and need not)
        const never = new Set((ended.get(sl) ?? []).map((x) => x.id));
        const coming = (toComp.get(sl) ?? []).filter((x) => !x.d || x.moves).map((x) => x.m);
        const reaches = (c: Conf): boolean => {
          if (side.log.some((x) => c.p.includes(x.n) && x.id !== undefined && (there.has(x.id) || never.has(x.id)))) return false; // it passed a message the model's peer has not taken
          // (a side past its bound: a configuration with every kind in `f` stands for its state at every place in the log)
          const left = side.log.filter((x) => x.n > (side.w ?? 0) && !c.p.includes(x.n) && !(x.id !== undefined && there.has(x.id)));
          const seen = new Set<string>(), todo = [{ e: c.e, left, coming, gone: ordered ? [] : untaken.get(sl) ?? [] }];
          while (todo.length) {
            const y = todo.pop()!, k = JSON.stringify([y.e, y.left.map((x) => x.n), y.coming, y.gone]);
            if (seen.has(k)) continue;
            seen.add(k);
            if (y.e === ev && !y.left.length && !y.coming.length) return true;
            for (const x of ordered ? y.left.slice(0, 1) : y.left) {
              const rest = y.left.filter((z) => z !== x), not = x.id !== undefined && never.has(x.id);
              if (!not) todo.push({ ...y, e: move(i, y.e, takes, x.m) ?? y.e, left: rest });
              if (x.skip || not) todo.push({ ...y, left: rest });
            }
            for (const [j, m] of (ordered ? y.coming.slice(0, 1) : y.coming).entries()) {
              const rest = y.coming.filter((_z, q) => q !== j), to = move(i, y.e, sends, m);
              if (to !== undefined) todo.push({ ...y, e: to, coming: rest });
              if (holds(c.u, [m])) todo.push({ ...y, coming: rest });
            }
            for (const [j, m] of y.gone.entries()) {
              const to = move(i, y.e, sends, m);
              if (to !== undefined) todo.push({ ...y, e: to, gone: y.gone.filter((_z, q) => q !== j) });
            }
            for (const dm of p.contract.trans.get(y.e)?.keys() ?? [])
              if (dm[0] === sends ? loss : dup || holds(c.f, [dm.slice(1)])) todo.push({ ...y, e: move(i, y.e, dm[0], dm.slice(1))! });
          }
          return false;
        };
        const whole = !dup && ordered, followed = !!side.fol?.some(reaches);
        if (followed) crossed.delete(sl); else if (side.log.some((x) => x.v || (x.a ?? 0) > p.contract.queue)) crossed.add(sl);
        const early = unfollowed.has(sl) || behind.has(sl) || crossed.has(sl);
        if (!side.cfg.some(reaches)) return `the peer's side of ${sl}: the model's peer is in ${ev}, which no configuration reaches (${JSON.stringify(side)}; coming ${coming})`;
        if (whole && !side.fol) return `the peer's side of ${sl}: no followed configurations are kept, on a queue whose network is seen whole (${JSON.stringify(side)})`;
        if (whole) {
          // lemma F (3), whatever run the trace's peer makes: the mirror of the component is followed (it passed every
          // message and is in the component's state)
          const c = sem.kind[i] === "plain" ? undefined : inst.state.cv![i].find((x) => slot(i, x.k) === sl), mv = sem.kind[i] === "plain" ? inst.state.mv[i] : c?.mv ?? p.contract.initial;
          const mirror = side.fol!.some((x) => side.log.filter((y) => !x.p.includes(y.n)).reduce((e, y) => move(i, e, takes, y.m) ?? e, x.e) === mv);
          if (!mirror) return `the peer's side of ${sl}: no followed configuration is the mirror of the component, in ${mv} (${JSON.stringify(side)})`;
        }
        if (whole && !loss && !LATE && !early && !narrow && !followed) return `the peer's side of ${sl}: the model's peer is in ${ev}, which no followed configuration reaches (${JSON.stringify(side)}; coming ${coming})`;
      }
    }
    return null;
  };
  const show = (a: Action) => JSON.stringify(a);
  // with --late-settle: the messages the peer took that the transport has not settled yet
  const owed: { port: string; id: string }[] = [];
  /** F9', rules 9 to 11: by queue, the late `Ack`s whose delivery's time ended before the broker took them. The runtime is told nothing then, and
   *  holds them: one settles when the broker takes it after all (`late_ack`), and the others never do here */
  const ended = new Map<string, Flying[]>();
  /** what the runtime may hold and the model does not: the settlements held back, and those `Ack`s */
  const unsaid = () => new Set([...owed.map((o) => o.id), ...[...ended.values()].flat().map((f) => f.id)]);
  // with --strict-g: the run with receipts placed where the runtime takes the messages off, and the receipts held
  // (on pairs without externals: the strict run answers none)
  const strict = STRICT_G && LATE && !pair.service.externals.size;
  let sh = strict ? (sem.initial(sem.opts.per ? { key: "#1" } : {}) as { state: State }).state : undefined;
  const shHeld: { act: Action; id: string }[] = [];
  // the strict run's messages from the component carry their provenance: `tid`, the id of the test's message they
  // are (an original, or a copy the runtime sent itself), and `net` on a copy the network made (`dup`), which the
  // runtime never holds; an action on such a queue is made on the message of that id, as its queue differs from the
  // trace's (it still holds the messages whose receipts wait)
  const tagged = new Set<string>();
  const shQueue = (a: Action): Msg[] | undefined => {
    const j = ports.findIndex((p) => p.name === a.port);
    if (j < 0) return undefined;
    if (sem.kind[j] === "plain") return sh!.co[j];
    return sh!.cv![j][sem.convIndex(sh!, j, sem.kind[j] === "inst" ? sh!.ik : a.key)]?.co;
  };
  const shStep = (a0: Action, where: string, target?: { id: string; net: boolean }): string | null => {
    const not = (why: string) => `${where}: the run with each receipt where the runtime takes the message off `
      + `(G empty) is not a run of the model here (${show(a0)}: ${why})`;
    let a = a0;
    if (target) {
      const index = ((shQueue(a) ?? []) as Tagged[]).findIndex((m) => m.tid === target.id && !!m.net === target.net);
      if (index < 0) return not(`it holds no message ${target.id}${target.net ? " (the network's copy)" : ""}`);
      a = { ...a, index } as Action;
    }
    let x: StepResult;
    try { x = sem.step(sh!, a, () => false); } catch (e) { return not((e as Error).message); }
    if (x.k !== "ok") return not(`${x.k}${x.k === "violation" ? " " + x.kind : ""}`);
    sh = x.state;
    if (a.type === "dup" && a.queue === "from_component" && target) {
      const qu = shQueue(a)!;
      Object.assign(qu[qu.length - 1], { tid: target.id, net: true });
    }
    // the messages the step sent: in order, the test's messages of their slot not yet given to the strict run
    const tag = (j: number, key: Value | undefined, qu: Msg[]) => {
      for (const m of qu as Tagged[]) {
        if (m.tid !== undefined) continue;
        const f = (fromComp.get(slot(j, key)) ?? []).find((y) => !y.env && !tagged.has(y.id));
        if (f) { m.tid = f.id; tagged.add(f.id); }
      }
    };
    for (let j = 0; j < ports.length; j++) {
      if (sem.kind[j] === "plain") tag(j, undefined, sh!.co[j]);
      else for (const c of sh!.cv![j]) tag(j, c.k, c.co);
    }
    return null;
  };
  /** the receipts held in the strict run whose messages the runtime no longer holds, made now */
  const shCatchUp = (where: string): string | null => {
    const inst = instOf(rt, entity);
    const holds = new Set([...(inst?.inflight.values() ?? [])].flat());
    for (const h of [...shHeld]) {
      if (atBroker.has(h.id)) continue;
      shHeld.splice(shHeld.indexOf(h), 1);
      const d = shStep(h.act, where, { id: h.id, net: false });
      if (d) return d;
    }
    return null;
  };

  let s = (sem.initial(sem.opts.per ? { key: "#1" } : {}) as { state: State }).state;
  // the unit being played: its queue, and its messages so far, those rejected apart
  let unit: { on: string; n: number; no: number } | undefined;
  for (let k = 0; k < tr.steps.length; k++) {
    const { act, externals: ext } = tr.steps[k];
    const i = act.port !== undefined ? ports.findIndex((p) => p.name === act.port) : -1;
    const sl = slot(i, act.key);
    // the model's step, with the script of results and its `new` values recorded
    script = [...ext]; given = []; callDiff = null; made.length = 0;
    const before = s;
    const head = act.type === "deliver" ? (sem.kind[i] === "plain" ? s.ci[i] : s.cv![i][sem.convIndex(s, i, sem.kind[i] === "inst" ? s.ik : act.key)]?.ci ?? [])[act.index ?? 0] : undefined;
    // (a conversation may open in this step: each that has no side yet, with a peer that is not at the start plus its sends
    // on the way)
    const move = (rt as unknown as { peerMove(i: number, e: string, dir: string, m: string): string | undefined }).peerMove.bind(rt);
    s.cv?.forEach((cs, j) => cs.forEach((c) => {
      const at = slot(j, c.k), ct = ports[j].contract;
      if (instOf(rt, entity)?.peer.has(at)) return;
      const e = c.ci.reduce<string | undefined>((x, m) => (x === undefined ? x : move(j, x, Semantics.peerSendDir(ports[j]), m.m)), ct.initial);
      if (e !== (isFinal(ct, c.ev) ? ct.initial : c.ev)) behind.add(at); else behind.delete(at);
    }));
    // (a redelivery that the broker's own state allows is a send of its, and moves it)
    const brokerMoves = act.type === "redeliver" && move(i, s.cv![i][sem.convIndex(s, i, sem.kind[i] === "inst" ? s.ik : act.key)].ev, Semantics.peerSendDir(ports[i]), atBroker.get(sl)!.m) !== undefined;
    // (rule 9: the message from the component whose time ends)
    const modelled = act.type === "lose" && act.queue === "from_component" ? (sem.kind[i] === "plain" ? s.co[i] : s.cv![i][sem.convIndex(s, i, sem.kind[i] === "inst" ? s.ik : act.key)]?.co ?? [])[act.index] : undefined;
    const r: StepResult = sem.step(s, act, modelAnswer);
    if (r.k !== "ok" && r.k !== "violation") return `step ${k + 1} (${show(act)}): the model gives ${r.k}`;
    fresh = [...made];
    // a step the runtime refuses or defers is made again below: each attempt gets the model's external results and
    // `new` values afresh, and its calls are checked against them as the first attempt's were
    const given0 = [...given], fresh0 = [...fresh];
    const replay = () => { given = [...given0]; fresh = [...fresh0]; };
    let got: Delivery | { late: string[] } | null = null;
    let shTarget: { id: string; net: boolean } | undefined;
    const where = `step ${k + 1} (${show(act)})`;
    try {
      switch (act.type) {
        case "env_send": {
          const f: Flying = { m: act.msg, a: act.values, id: `peer:${++peer}`, ...(sem.kind[i] === "exchange" && !ports[i].provided && exch[i] !== undefined ? { key: exch[i] } : {}) };
          if (isBroker[i]) atBroker.set(sl, Object.assign(f, { nth: 1 }));
          q(toComp, sl).push(f);
          if (ports[i].provided) last.set(sl, f);
          break;
        }
        case "dup":
          if (act.queue === "to_component") q(toComp, sl).push({ ...q(toComp, sl)[act.index], d: 1 });
          else {
            shTarget = { id: q(fromComp, sl)[act.index].id, net: false };
            q(fromComp, sl).push({ ...q(fromComp, sl)[act.index], d: 1, env: true });
          }
          break;
        case "resend": q(toComp, sl).push({ ...last.get(sl)!, d: 1 }); break;
        case "redeliver": {
          const f = atBroker.get(sl)!;
          if (r.events.some((e) => e.msg === "DeadLetter")) {
            got = rt.deadLetter(entity, act.port, f.m, datesOf(ports[i].contract.messages.get(f.m)!.fields, f.a, "out") as Value[], { id: f.id, delivery: f.nth!, ...(typeof act.key === "string" ? { key: act.key } : {}) });
            break;
          }
          atBroker.set(sl, { ...f, nth: f.nth! + 1 });
          q(toComp, sl).push({ ...f, d: 1, nth: f.nth! + 1, after: answers.get(sl) ?? 0, moves: brokerMoves });
          break;
        }
        case "lose": {
          const [f] = (act.queue === "to_component" ? q(toComp, sl) : q(fromComp, sl)).splice(act.index, 1);
          if (act.queue === "from_component") shTarget = { id: f.id, net: !!f.env };
          if (act.queue === "from_component" && isBroker[i] && modelled?.l) { q(ended, sl).push(f); behind.add(sl); stats.ended++; break; } // (the redelivery to come crosses it, for the runtime)
          if (act.queue === "from_component" && !f.env) rt.settle(entity, act.port, f.id, "lost");
          break;
        }
        case "env_receive": {
          // (rule 10: the first of them or the last, in turn)
          const [f] = act.late_ack === "taken" ? q(ended, sl).splice(k % 2 ? 0 : -1, 1) : q(fromComp, sl).splice(act.index ?? 0, 1);
          if (act.late_ack === "taken") stats.came++;
          if (!f.env) { if (LATE) owed.push({ port: act.port, id: f.id }); else rt.settle(entity, act.port, f.id); }
          if (strict && !f.env) shHeld.push({ act: { ...act, index: 0 }, id: f.id });
          break;
        }
        case "deliver": {
          const f = q(toComp, sl).splice(act.index ?? 0, 1)[0];
          if (f.after !== undefined && f.after !== answers.get(sl)) behind.add(sl);
          const fields = ports[i].contract.messages.get(f.m)!.fields;
          let t = 0, l = 0;
          const values = fields.map((x, j) => {
            if (x.type.k === "timeline") return (counter.get(x.type.name) ?? 0) + (act.late ? x.type.win!.lo - 1 : act.lines?.[l++] ?? x.type.win!.lo);
            if (x.type.k !== "time") return f.a[j];
            const off = act.late ? x.type.hi! + 1 : act.times?.[t] ?? x.type.lo!;
            t++;
            return vt.now + off;
          });
          const key = sem.kind[i] === "keyed" ? act.key : f.key;
          const begins = () => { const at = instOf(rt, entity); if (at) delete at.unit; unit = { on: sl, n: 0, no: 0 }; };
          if (tr.steps[k - 1]?.act.type !== "deliver" || unit?.on !== sl) begins();
          const followed = JSON.stringify(instOf(rt, entity)?.peer.get(sl)?.fol);
          const deliver = () => rt.receive(entity, act.port, f.m, datesOf(fields, values, "out") as Value[],
            { id: f.id, ...(typeof key === "string" ? { key } : {}), ...(f.nth !== undefined ? { delivery: f.nth } : {}), unit: true });
          got = deliver();
          // C4r: the runtime defers a message that needs a receipt it cannot infer; the transport's settlements held
          // back come, and the sender delivers it again (durable-l0.md, lemma F's liveness). With none held back, the
          // runtime waits for a settlement this run does not make: the run ends, nothing changed (lemma F)
          if (got.outcome === "deferred" && (got.reason === "receipt" || got.reason === "acknowledgement")) {
            const dr = alphaDiff(before, unsaid());
            if (dr) return `${where}: after the deferral, ${dr}`;
            if (!owed.length) { stats.waits++; return null; }
            stats.deferred++;
            for (const o of owed.splice(0)) rt.settle(entity, o.port, o.id);
            replay();
            begins();
            got = deliver();
          }
          // with settlements held back, a send of the step may not fit the queue with a message the model's peer took
          // still in it: the runtime refuses the step, as the run of an explanation that did not take it does (lemma
          // F), and nothing changes; the settlements come, and the step is made again
          if (got.outcome === "violation" && got.violation?.kind === "queue_full" && r.k === "ok" && owed.length) {
            const dr = alphaDiff(before, unsaid());
            if (dr) return `${where}: after the refusal, ${dr}`;
            stats.deferred++;
            for (const o of owed.splice(0)) rt.settle(entity, o.port, o.id);
            replay();
            got = deliver();
          }
          // F9', L4: without `dup`, a send that the broker's Ack crossed makes no step: the run is the model's with the copy still on
          // its way, and it ends here
          if (got.outcome === "ignored" && f.nth !== undefined && !sem.faults.some((x) => x.kind === "dup" && x.ports.includes(i))) {
            stats.ignored++;
            return alphaDiff(before, unsaid());
          }
          // the runtime's number of this id, matched with the model's id of the message it took (lemma R)
          const inst = instOf(rt, entity);
          if (ports[i].dedup && head?.id !== undefined && inst?.seen[i].has(f.id)) ids[i].set(inst.seen[i].get(f.id)!, head.id);
          if (got.outcome === "rejected" && !f.d) untaken.set(sl, [...untaken.get(sl) ?? [], f.m]);
          if (got.outcome === "rejected") stats.rejected++;
          const was = unit!, not = got.outcome === "rejected" || got.outcome === "refused" ? 1 : 0;
          unit = { on: sl, n: was.n + 1, no: was.no + not };
          if (was.n === 1) stats.units++;
          if (unit.n > 1 && unit.no > 0 && unit.no < unit.n && !(was.n > 1 && was.no > 0 && was.no < was.n)) stats.mixed++;
          if (f.nth !== undefined && got.outcome !== "violation" && got.outcome !== "refused") arrived.set(f.id, Math.max(f.nth, arrived.get(f.id) ?? 0));
          if (got.outcome === "rejected" && ports[i].provided && fields.some((x) => x.type.k === "opaque" || x.type.k === "ordered")) {
            unfollowed.add(sl);
            const now = instOf(rt, entity)?.peer.get(sl)?.fol;
            if (now && followed ? JSON.stringify(now) !== followed : now && now.length !== 1) return `${where}: a followed configuration sends the rejected ${f.m}, whose value the model keeps (${JSON.stringify(now)})`;
          }
          break;
        }
        case "advance": vt.now += act.ms; got = { late: rt.tick(entity).late }; break;
        case "timer": {
          const fire = () => rt.fire(entity, act.timer, vt.timerGen(entity, act.timer, act.key), act.key);
          got = fire();
          // as for a delivery: a send that does not fit while settlements are held back
          if (got.outcome === "violation" && got.violation?.kind === "queue_full" && r.k === "ok" && owed.length) {
            const dr = alphaDiff(before, unsaid());
            if (dr) return `${where}: after the refusal, ${dr}`;
            stats.deferred++;
            for (const o of owed.splice(0)) rt.settle(entity, o.port, o.id);
            replay();
            got = fire();
          }
          break;
        }
        case "timeout": {
          // the conversation closes on the component's side, and what is in flight on it goes (not if it is refused)
          got = rt.timeout(entity, act.port, act.msg, vt.timeoutGen(entity, act.port, act.msg, act.key), sem.kind[i] === "keyed" ? act.key : undefined);
          if (r.k === "ok") { toComp.delete(sl); fromComp.delete(sl); }
          break;
        }
        case "move":
          counter.set(act.line, (counter.get(act.line) ?? 0) + act.delta); vt.line.set(act.line, counter.get(act.line)!);
          // before the instance's first step the runtime takes its first reading as its start, not as a move
          // (lemma R, the timeline's origin): a move back there spends the model's budget only
          linesRead = false;
          if (!read && act.delta < 0) preBack.set(act.line, (preBack.get(act.line) ?? 0) + 1);
          break;
        case "begin": case "tick": break;
      }
    } catch (e) { return `${where}: the runtime threw ${(e as Error).message}`; }
    if (act.type === "deliver" || act.type === "timer" || act.type === "timeout") {
      // the runtime's first reading, its origin: the counters as the model has them at this step
      if (!read) origin = sem.lines.map((l) => counter.get(l.name) ?? 0);
      read = linesRead = true;
    }
    if (callDiff) return `${where}: ${callDiff}`;
    // with --late-settle, the acknowledgements arrive after the runtime's step (one the runtime settled already, as a
    // lazy receipt, changes nothing)
    if (breaches.length) return `${where}: breaches of a broker that keeps its rules: ${breaches.join("; ")}`;
    const stepped = act.type === "deliver" || act.type === "timer" || act.type === "timeout";
    const settleNow = LATE && (stepped || act.type === "advance");
    if (given.length || fresh.length) return `${where}: the runtime took fewer external results or new values than the model`;
    if (got && "outcome" in got) {
      if (got.outcome === "violation" && sent.length) return `${where}: the runtime sent messages for a refused step`;
      take();
      if (got.outcome === "dead_letter") {
        const evs = (xs: { port: string; msg: string; key?: Value; values: Value[] }[]) => xs.map((e) => [e.port, e.msg, e.key ?? null, e.values]);
        if (!strictEqual(evs(got.events), evs(r.events))) return `${where}: the report makes ${strictText(evs(got.events))}, the model ${strictText(evs(r.events))}`;
        const w = r.k === "violation" ? r.property : undefined;
        if (got.violated?.[0] !== w) return `${where}: the dead letter breaks ${got.violated?.join() ?? "nothing"}, the model's ${w ?? "nothing"}`;
        if (w !== undefined) return null;
      } else if (r.k === "violation") {
        const w = `${r.kind}${r.property ? " " + r.property : ""}`;
        const g = got.violation ? `${got.violation.kind}${got.violation.property ? " " + got.violation.property : ""}` : `the outcome ${got.outcome}`;
        if (g !== w) return `${where}: the model refuses the step (${w}), the runtime gives ${g}`;
        // what the refusal reports: the events up to it, and the error's message and place
        const evs = (xs: { port: string; dir: string; msg: string; key?: Value; values: Value[] }[]) => xs.map((e) => `${eventName(e)}${strictText(e.values)}`);
        const gotEvs = evs(got.events.map((e) => ({ ...e, values: datesOf(sem.service.portByName.get(e.port)?.contract.messages.get(e.msg)?.fields ?? [], e.values, "in") as Value[] })));
        if (!strictEqual(gotEvs, evs(r.events))) return `${where}: the refused step's events are ${gotEvs.join(" ")}, the model's ${evs(r.events).join(" ")}`;
        if (r.message !== undefined && got.violation?.message !== r.message) return `${where}: the refusal says ${got.violation?.message}, the model's ${r.message}`;
        // a refused step changes nothing of the instance: alpha is the model's state before the step (up to the
        // messages held back that the model's peer took: G)
        const dr = alphaDiff(before, unsaid());
        return dr && `${where}: after the refusal, ${dr}`;
      }
      if (got.outcome === "violation") return `${where}: the runtime refuses the step (${got.violation?.kind}), the model takes it`;
      const outcome = (r.k === "ok" ? r.outcome : undefined) ?? "received";
      if (got.outcome !== "dead_letter" && got.outcome !== outcome) return `${where}: the runtime's outcome is ${got.outcome}, the model's ${outcome}`;
      const ev = (xs: { port: string; dir: string; msg: string; key?: Value; values: Value[] }[]) => xs.map((e) => `${eventName(e)}${strictText(e.values)}`);
      const gotEvents = got.events.map((e) => ({ ...e, values: datesOf(sem.service.portByName.get(e.port)?.contract.messages.get(e.msg)?.fields ?? [], e.values, "in") as Value[] }));
      if (!strictEqual(ev(gotEvents), ev(r.events))) return `${where}: events ${ev(gotEvents).join(" ")}, the model's ${ev(r.events).join(" ")}`;
    } else if (got && "late" in got) {
      const w = r.k === "violation" ? `property ${r.property}` : null;
      const g = got.late.length ? `property ${got.late[0]}` : null;
      if (g !== w) return `${where}: time passes; the model ${w ?? "takes it"}, the runtime ${g ?? "reports nothing"}`;
      if (r.k === "violation") return null;
    }
    if (r.k === "violation") return null; // a refusal of an environment's action ends the run in the model as well
    s = r.state;
    // the strict run (--strict-g): the receipts of the messages the runtime took off, then the step; at a receipt,
    // nothing (it waits for the runtime)
    if (strict && act.type !== "env_receive") {
      const d = (stepped ? shCatchUp(where) : null) ?? shStep(act, where, shTarget);
      if (d) return d;
    }
    // alpha is compared after every action the runtime sees; a move of a timeline is read at the next step. With
    // --late-settle, settlements held back: up to G (L0-G), then again once they come
    const seen = !["move", "begin", "tick", "env_send", "dup", "resend"].includes(act.type) && (act.type !== "redeliver" || !!got)
      && !(act.type === "lose" && act.queue === "to_component");
    if (seen) {
      const d = (strict ? alphaDiff(sh!, new Set(), true) : alphaDiff(s, unsaid())) ?? peerDiff(s);
      if (d) return `${where}: ${d}${owed.length ? ` (settlements held back${strict ? ", the strict run" : ""})` : ""}`;
    }
    if (settleNow && owed.length) {
      try { for (const o of owed.splice(0)) rt.settle(entity, o.port, o.id); } catch (e) { return `${where}: the runtime threw ${(e as Error).message}`; }
      const d = (strict ? shCatchUp(where) : null) ?? (strict ? alphaDiff(sh!, new Set(), true) : alphaDiff(s, unsaid())) ?? peerDiff(s);
      if (d) return `${where}: once the settlements came, ${d}`;
    }
  }
  return null;
}

/** The contract of C4r's counterexample CX1 (durable-l0.md 5.2), with queue bound `n`. */
function cx1(n: number): string {
  return `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message B  message C  message M  message N  message P
  queue ${n}
  protocol {
    initial I
    I ! M -> J  J ! N -> K  K ? A -> L  L ! P -> Q
    I ? A -> IA  IA ! M -> JA  JA ! N -> L2  L2 ? B -> L2B  L2B ! P -> Q
    Q ? C -> Z
  }
}
service S { provides cli: Cli  requires be: Back }
`;
}
const CX1_COMP = "component C for S { on cli?Go { send be!A }  on be?M { }  on be?N { send be!B }"
  + "  on be?P { send be!C } }";
/** L0-G's counterexample CX2 (durable-l0.md 5.2). */
const CX2 = `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message M  message N
  queue 2
  protocol { initial I  I ! M -> J1  J1 ? A -> K1  I ? A -> I2  I2 ! M -> J2  J2 ! N -> Z }
}
service S { provides cli: Cli  requires be: Back }
`;
const CX2_COMP = "component C for S { on cli?Go { send be!A }  on be?M { }  on be?N { } }";
/** CX1's race with an opaque value in M (`queue 2`): the early send is not one lemma F's runs make. */
const CX1_VALUED = `
type V = opaque
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message B  message C  message M(v: V)  message N  message P
  queue 2
  protocol {
    initial I
    I ! M -> J  J ! N -> K  K ? A -> L  L ! P -> Q
    I ? A -> IA  IA ! M -> JA  JA ! N -> L2  L2 ? B -> L2B  L2B ! P -> Q
    Q ? C -> Z
  }
}
service S { provides cli: Cli  requires be: Back }
`;
const CX1_VALUED_COMP = "component C for S { on cli?Go { send be!A }  on be?M(v) { }  on be?N { send be!B }"
  + "  on be?P { send be!C } }";

/** A pair, as source texts. `every`: every run of the model of at most that many actions is played, not only the shortest
 *  one to each coverage target; `script`: these runs. No run may end on a deferral
 *  that waits for a settlement: rule 3 of durable-l0.md 6.7 holds a message back past its bound alone, which none reaches. */
interface Source { name: string; svc: string; comp: string; every?: number; script?: Action[][]; walks?: number }

/** L0-F8: a client whose message crosses the component's on the way is rejected, and goes on from the state it moved to:
 *  its Again is one the component takes after Expired, which the client has not taken. `ask`: the declaration of the
 *  message that is rejected; `port`: how the service provides the port; `rest`: the service's other clauses. */
const crossed = (o: { ask?: string; port?: string; rest?: string } = {}): string => `
contract Admin { message Stop  protocol { initial I  I ? Stop -> D } }
contract Session {
  message Open
  ${o.ask ?? "message Ask"}
  message Again
  message Expired
  queue 2
  protocol {
    initial Idle
    Idle ? Open -> Live  Live ? Ask -> Asked  Live ! Expired -> Closed  Asked ! Expired -> Closed
    Asked ? Again -> Wait  Wait ! Expired -> End  Closed ? Again -> Done
  }
}
service S { provides cli: Session${o.port ?? ""}  provides adm: Admin${o.rest ?? ""} }
`;
const CROSSED_COMP = `component C for S {
  var live: bool = false
  on cli?Open { live = true }
  on adm?Stop { if live { live = false  send cli!Expired } }
  on cli?Ask { }
  on cli?Again { if live { live = false  send cli!Expired } }
}`;
/** The same on a required port: Back sends Ask while Cancel is on its way to it, and goes on with Again. */
const backed = (o: { type?: string; key?: string; ask?: string; arg?: string }) => ({
  svc: `${o.type ?? ""}
contract Cli { message Go  message Stop  protocol { initial I  I ? Go -> J  J ? Stop -> K } }
contract Back {
${o.key ?? ""}  message Req  ${o.ask ?? "message Ask"}  message Again  message Cancel
  queue 2
  protocol {
    initial I
    I ? Req -> L  L ! Ask -> M  L ? Cancel -> C  M ? Cancel -> C  M ! Again -> W  W ? Cancel -> E  C ! Again -> D  D ? Req -> E
  }
}
service S { provides cli: Cli  requires be: Back }
`,
  comp: `component C for S {
  var up: bool = false
  on cli?Go { up = true  send be!Req }
  on cli?Stop { if up { up = false  send be!Cancel } }
  on be?Ask${o.arg ?? ""} { }
  on be?Again { if up { up = false  send be!Cancel } }
}`,
});
/** The same with an instance per key, whose port has one conversation. */
const PER_KEY = {
  svc: crossed().replace("contract Admin {", "type K = opaque\ncontract Admin { key k: K ").replace("message Open\n", "key k: K\n  message Open\n"),
  comp: CROSSED_COMP.replace("component C for S", "component C for S per one: K"),
};
const EARLY_DEDUP = {
  svc: `
contract Admin { message T  protocol { initial I  I ? T -> I } }
contract Cli {
  message Open  message Ask  message Again  message E  message X
  queue 2
  protocol {
    initial I
    I ? Open -> L  L ? Ask -> A  L ! E -> C  C ! X -> CX  A ! E -> A1  A1 ! X -> A2
    A1 ? Again -> W  A2 ? Again -> W  CX ? Again -> D  W ! X -> D
  }
}
service S { provides cli: Cli dedup  provides adm: Admin }
`,
  comp: `component C for S {
  var n: int[0..3] = 0
  on cli?Open { n = 1 }
  on cli?Ask { }
  on cli?Again { }
  on adm?T { if n == 1 { n = 2  send cli!E } else { if n == 2 { n = 3  send cli!X } } }
}`,
  script: [((): Action[] => {
    const send = (port: string, msg: string): Action => ({ type: "env_send", port, msg, values: [] }), take = (port: string): Action => ({ type: "deliver", port });
    return [send("cli", "Open"), take("cli"), send("adm", "T"), take("adm"), send("cli", "Ask"), { type: "env_receive", port: "cli", index: 0 }, take("cli"),
      send("adm", "T"), take("adm"), send("cli", "Again"), take("cli")];
  })()],
};
const LATE_OPENING = {
  svc: `
type K = opaque
contract Session {
  key k: K
  message Ask(at: time[0ms..1ms])  message Again  message Foo  message X
  queue 3
  protocol {
    initial Idle
    Idle ? Ask -> A  A ? Again -> B  B ? Foo -> E  B ! X -> G
    Idle ? Again -> C  C ! X -> D  D ? Foo -> F
    G ? Foo -> F
  }
}
service S { provides cli: Session max 2  time { timer lag 1ms } }
`,
  comp: "component C for S { on cli[k]?Ask(at) { }  on cli[k]?Again { send cli[k]!X }  on cli[k]?Foo { } }",
  script: [((): Action[] => {
    const send = (msg: string): Action => ({ type: "env_send", port: "cli", key: "#a", msg, values: msg === "Ask" ? [null] : [] }), take: Action = { type: "deliver", port: "cli", key: "#a" };
    return [send("Ask"), send("Again"), { ...take, late: true }, take, send("Foo"), take];
  })()],
};
/** L0-F8: a component that answers a broker's Job later, by itself: a redelivery may be on its way then. */
const BROKER_CROSSING = (ack: string, more = "", on = "", dup = "") => ({
  svc: `
type K = opaque
contract Admin { message Nack(k: K)  message Ack(k: K)  queue 1  protocol { initial I  I ? Nack -> I  I ? Ack -> I } }
contract Deliver {
  key m: K
  message Job  message Ack  message Nack${more}
  queue 2
  protocol { initial Ready  Ready ? Job -> Working  ${ack}  Working ! Nack -> Ready }
}
service S { provides cli: Deliver max 1  provides adm: Admin  faults { redeliver on cli${dup} } }
`,
  comp: `component C for S {
  var busy: map K -> { s: int[0..1] } max 2
  on cli[k]?Job { busy[k] = { s: 1 } }${on}
  on adm?Nack(k) { if k in busy { if busy[k].s == 1 { busy[k] = { s: 0 }  send cli[k]!Nack } } }
  on adm?Ack(k) { if k in busy { if busy[k].s == 1 { ${more ? "busy[k] = { s: 0 }" : "remove busy[k]"}  send cli[k]!Ack } } }
}`,
});
/** L0-F8: the dead letter ends the conversation, though Nack leads to R; the broker's next Job opens another one from I. (The client
 *  has sent nothing past the Job when the Nack goes, since a broker's contract takes no message before the answer to the last one.) */
const DEAD_LETTER = {
  svc: `
type K = opaque
contract Admin { message Step(k: K)  message Nack(k: K)  message Ack(k: K)  queue 1  protocol { initial I  I ? Step -> I  I ? Nack -> I  I ? Ack -> I } }
contract Jobs {
  key k: K
  message Job  message Fin  message Zed  message Step  message Ack  message Nack
  queue 3
  protocol {
    initial I
    I ? Job -> B  B ! Nack -> R  R ? Zed -> D  B ! Ack -> A  A ! Step -> A2  A ? Fin -> D  A2 ? Fin -> D
  }
}
service S { provides cli: Jobs max 2  provides adm: Admin  faults { redeliver on cli, dead_letter 1 on cli } }
`,
  comp: `component C for S {
  var st: map K -> { s: int[0..3] } max 3
  on cli[k]?Job { st[k] = { s: 1 } }
  on cli[k]?Fin { if k in st { remove st[k] } }
  on cli[k]?Zed { }
  on adm?Step(k) { if k in st { if st[k].s == 2 { st[k] = { s: 3 }  send cli[k]!Step } } }
  on adm?Ack(k) { if k in st { if st[k].s == 1 { st[k] = { s: 2 }  send cli[k]!Ack } } }
  on adm?Nack(k) { if k in st { if st[k].s == 1 { remove st[k]  send cli[k]!Nack } } }
}`,
  script: [((): Action[] => {
    const send = (msg: string): Action => ({ type: "env_send", port: "cli", key: "#a", msg, values: [] }), take: Action = { type: "deliver", port: "cli", key: "#a" };
    const adm = (msg: string): Action[] => [{ type: "env_send", port: "adm", msg, values: ["#a"] }, { type: "deliver", port: "adm" }], got: Action = { type: "env_receive", port: "cli", key: "#a", index: 0 };
    return [send("Job"), take, ...adm("Nack"), got, { type: "redeliver", port: "cli", key: "#a" }, send("Job"), take];
  })()],
};
/** A client that may send Ask twice, and a network that may copy it: Ask is rejected, and then its copy is, which the
 *  client did not send. */
const COPIED = [`
contract Admin { message Stop  protocol { initial I  I ? Stop -> D } }
contract Session {
  message Open  message Ask  message Again  message Expired
  queue 2
  protocol {
    initial Idle
    Idle ? Open -> Live  Live ? Ask -> One  One ? Ask -> Two
    Live ! Expired -> Closed  One ! Expired -> Closed  Two ! Expired -> End  Closed ? Again -> Done
  }
}
service S { provides cli: Session  provides adm: Admin  faults { dup 1 on cli } }
`, `component C for S {
  var live: bool = false
  on cli?Open { live = true }
  on adm?Stop { if live { live = false  send cli!Expired } }
  on cli?Ask { }
  on cli?Again { }
}`] as const;
/** The same on a port with conversations: `max 2`, each its own side. */
const CROSSED_KEYED = [`
type K = opaque
contract Admin { message Stop(k: K)  queue 1  protocol { initial I  I ? Stop -> I } }
contract Session {
  key k: K
  message Open
  message Ask
  message Again
  message Expired
  queue 2
  protocol {
    initial Idle
    Idle ? Open -> Live  Live ? Ask -> Asked  Live ! Expired -> Closed  Asked ! Expired -> Closed
    Asked ? Again -> Wait  Wait ! Expired -> End  Closed ? Again -> Done
  }
}
service S { provides cli: Session max 2  provides adm: Admin }
`, `component C for S {
  var live: map K -> { up: bool } max 3
  on cli[k]?Open { live[k] = { up: true } }
  on adm?Stop(k) { if k in live { remove live[k]  send cli[k]!Expired } }
  on cli[k]?Ask { }
  on cli[k]?Again { if k in live { remove live[k]  send cli[k]!Expired } }
}`] as const;
/** #a's Ask is rejected and #b's client follows the component: each Again is judged by its own conversation's side. #b's
 *  Again comes before the settlement of its Expired, which it implies; #a's implies none, whichever comes first. */
const KEYED_RUNS: Action[][] = (() => {
  const send = (key: string, msg: string): Action => ({ type: "env_send", port: "cli", key, msg, values: [] });
  const take = (key: string): Action => ({ type: "deliver", port: "cli", key }), got = (key: string): Action => ({ type: "env_receive", port: "cli", key, index: 0 } as Action);
  const stop = (key: string): Action[] => [{ type: "env_send", port: "adm", msg: "Stop", values: [key] }, { type: "deliver", port: "adm" }];
  const open = ["#a", "#b"].flatMap((k) => [send(k, "Open"), take(k)]);
  const a = [send("#a", "Ask"), send("#a", "Again"), ...stop("#a"), take("#a")], b = [...stop("#b"), got("#b"), send("#b", "Again")];
  return [[...open, ...a, ...b, take("#a"), take("#b"), got("#a")], [...open, ...a, ...b, take("#b"), take("#a"), got("#a")]];
})();
/** A race as CX1's, and a peer that sends R before it takes A: R is rejected, and the peer sends the rest without taking
 *  A or B. The runtime settled A, which the peer had not taken, or deferred P, which the model takes. */
const CROSSED_RACE = [`
contract Cli { message Go  protocol { initial I  I ? Go -> D } }
contract Back {
  message A  message B  message M  message N  message O  message P  message R
  queue 2
  protocol {
    initial I
    I ! M -> J  J ! N -> K  K ! O -> K2  K2 ? A -> L  L ! P -> Q
    I ? A -> IA  IA ! M -> JA  JA ! N -> JB  JB ! O -> L2  L2 ? B -> L2B  L2B ! P -> Q
    I ! R -> R0  R0 ! M -> R1  R1 ! N -> R2  R2 ! O -> R3  R3 ! P -> Q
  }
}
service S { provides cli: Cli  requires be: Back }
`, `component C for S {
  var other: bool = false
  var a: bool = false
  on cli?Go { if not other { a = true  send be!A } }
  on be?R { other = true }
  on be?M { other = true }
  on be?N { }
  on be?O { if a { send be!B } }
  on be?P { }
}`] as const;

/** Generated contracts between a client and a component that follows them from its own side, `T` making it send: their
 *  messages cross, and some are rejected. A few of the client's messages carry an opaque value. */
function crossings(n: number): Source[] {
  const out: Source[] = [];
  for (let seed = 1; seed <= n; seed++) {
    const rnd = rng(seed), int = (k: number) => Math.floor(rnd() * k);
    const states = 4 + int(3), queue = 1 + int(2), opaque = rnd() < 0.3 ? "C" : "";
    const moves = [...Array(states).keys()].flatMap((from) => ["A", "B", "C", "X", "Y"].flatMap((m) =>
      (rnd() < (m < "X" ? 0.45 : 0.3) ? [{ from, m, to: int(states) }] : [])));
    const chain = (xs: { from: number; to: number }[], more: (k: number) => string) =>
      xs.reduceRight((rest, x, k) => `if st == ${x.from} { st = ${x.to}${more(k)} }${rest && ` else { ${rest} }`}`, "");
    const sends = moves.filter((x) => x.m >= "X").filter((x, k, all) => all.findIndex((y) => y.from === x.from) === k);
    const used = ["A", "B", "C", "X", "Y"].filter((m) => moves.some((x) => x.m === m));
    out.push({
      name: `generated/crossing-${seed}`, every: 6,
      svc: `type V = opaque
contract Admin { message T  protocol { initial I  I ? T -> J  J ? T -> K } }
contract Cli {
${used.map((m) => `  message ${m}${m === opaque ? "(v: V)" : ""}`).join("\n")}
  queue ${queue}
  protocol {
    initial S0
${moves.map((x) => `    S${x.from} ${x.m < "X" ? "?" : "!"} ${x.m} -> S${x.to}`).join("\n")}
  }
}
service S { provides cli: Cli  provides adm: Admin }
`,
      comp: `component C for S {
  var st: int[0..${states - 1}] = 0
${used.filter((m) => m < "X").map((m) => `  on cli?${m}${m === opaque ? "(v)" : ""} { ${chain(moves.filter((x) => x.m === m), () => "")} }`).join("\n")}
  on adm?T { ${chain(sends, (k) => `  send cli!${sends[k].m}`)} }
}
`,
    });
  }
  return out;
}

/** L0-F8, a client whose message is on its way while its conversation ends, or behind an opening that is turned away: it
 *  opens the next conversation, and the client is elsewhere than the component takes it to be. */
const closedSvc = (o: { time?: boolean; max?: number } = {}) => `
type K = opaque
contract Admin { message Close(k: K)  message Tell(k: K)  queue 1  protocol { initial I  I ? Close -> I  I ? Tell -> I } }
contract Cli {
  key k: K
  message A${o.time ? "(t: time[0ms..10ms])" : ""}
  message B
  message Bye
  message More
  queue 2
  protocol {
    initial S0
    S0 ? A -> L  S0 ? B -> W  W ? A -> E
    L ? A -> E  L ! Bye -> E  L ! More -> M  M ? B -> E
  }
}
service S { provides cli: Cli max ${o.max ?? 2}  provides adm: Admin${o.time ? "  time { timer lag 50ms }" : ""} }
`;
const closedComp = (o: { time?: boolean } = {}) => `component C for S {
  var up: map K -> { s: int[1..3] } max 3
  on cli[k]?A${o.time ? "(t)" : ""} { if k in up { remove up[k] } else { up[k] = { s: 1 } } }
  on cli[k]?B { if k in up { remove up[k] } else { up[k] = { s: 3 } } }
  on adm?Close(k) { if k in up { if up[k].s == 1 { remove up[k]  send cli[k]!Bye } } }
  on adm?Tell(k) { if k in up { if up[k].s == 1 { up[k] = { s: 2 }  send cli[k]!More } } }
}`;
/** The same where the component opens: the peer's Rep to the first Req is on its way when Cancel ends the conversation. */
const CLOSED_BACK = [`
type K = opaque
contract Admin { message Go(k: K)  message Stop(k: K)  queue 1  protocol { initial I  I ? Go -> I  I ? Stop -> I } }
contract Back { key k: K  message Req  message Cancel  message Rep  queue 2  protocol { initial S0  S0 ? Req -> B  B ? Cancel -> E  B ! Rep -> E } }
service S { provides adm: Admin  requires be: Back max 2 }
`, `component C for S {
  var up: map K -> { busy: bool } max 3
  on adm?Go(k) { if not (k in up) { up[k] = { busy: true }  send be[k]!Req } }
  on adm?Stop(k) { if k in up { remove up[k]  send be[k]!Cancel } }
  on be[k]?Rep { if k in up { remove up[k] } }
}`] as const;
const CLOSED_RUNS = (() => {
  const act = (a: object) => a as Action;
  const send = (msg: string, key = "#a", port = "cli", values: Value[] = []) => act({ type: "env_send", port, key, msg, values });
  const take = (key = "#a", more = {}, port = "cli") => act({ type: "deliver", port, key, ...more });
  const got = (key = "#a", port = "cli") => act({ type: "env_receive", port, key, index: 0 });
  const adm = (msg: string, key = "#a") => [act({ type: "env_send", port: "adm", msg, values: [key] }), act({ type: "deliver", port: "adm" })];
  const rest = [...adm("Tell"), send("B"), take()], A = send("A", "#a", "cli", [null]);
  return {
    crossing: [send("A"), take(), ...adm("Close"), send("A"), got(), take(), ...rest],
    late: [A, A, take("#a", { late: true }), take("#a", { times: [5] }), ...rest],
    refused: [send("A", "#b"), take("#b"), send("A"), send("A"), take(), ...adm("Close", "#b"), got("#b"), take(), ...rest],
    back: [...adm("Go"), got("#a", "be"), send("Rep", "#a", "be"), ...adm("Stop"), got("#a", "be"), ...adm("Go"), take("#a", {}, "be")],
  };
})();

/** Generated contracts with conversations that close, whose messages cross: a client's message is on its way when its
 *  conversation ends, or when its opening is rejected (some openings carry an instant) or refused (`max 1`). */
function keyedCrossings(n: number): Source[] {
  const out: Source[] = [];
  for (let seed = 1; seed <= n; seed++) {
    const rnd = rng(1000 + seed), int = (k: number) => Math.floor(rnd() * k);
    const states = 4 + int(2), end = states - 1, timed = rnd() < 0.3, two = rnd() < 0.3;
    // (S0 sends nothing of the component's: the client opens; the last state is the end)
    const moves = [...Array(end).keys()].flatMap((from) => ["A", "B", "X", "Y"].flatMap((m) =>
      (rnd() < (m < "X" ? 0.7 : 0.45) && !(from === 0 && m >= "X") ? [{ from, m, to: rnd() < 0.35 ? end : 1 + int(end - 1) }] : [])));
    if (!moves.some((x) => x.from === 0 && x.m === "A")) moves.unshift({ from: 0, m: "A", to: 1 });
    const used = ["A", "B", "X", "Y"].filter((m) => moves.some((x) => x.m === m));
    const field = (m: string) => (timed && m === "A" ? "(t: time[0ms..1ms])" : ""), arg = (m: string) => (timed && m === "A" ? "(t)" : "");
    const go = (to: number) => (to === end ? "remove up[k]" : `up[k] = { s: ${to} }`);
    const chain = (xs: { from: number; to: number; m: string }[], send: boolean) =>
      xs.reduceRight((rest, x) => `if up[k].s == ${x.from} { ${go(x.to)}${send ? `  send cli[k]!${x.m}` : ""} }${rest && ` else { ${rest} }`}`, "");
    const open = (m: string) => { const x = moves.find((y) => y.from === 0 && y.m === m); return x && x.to !== end ? ` else { ${go(x.to)} }` : ""; };
    const sends = moves.filter((x) => x.m >= "X").filter((x, k, all) => all.findIndex((y) => y.from === x.from) === k);
    out.push({
      name: `generated/keyed-${seed}`, walks: 80,
      svc: `type K = opaque
contract Admin { message T(k: K)  queue 1  protocol { initial I  I ? T -> I } }
contract Cli {
  key k: K
${used.map((m) => `  message ${m}${field(m)}`).join("\n")}
  queue 2
  protocol {
    initial S0
${moves.map((x) => `    S${x.from} ${x.m < "X" ? "?" : "!"} ${x.m} -> S${x.to}`).join("\n")}
  }
}
service S { provides cli: Cli max ${two ? 2 : 1}  provides adm: Admin${timed ? "  time { timer lag 1ms }" : ""} }
`,
      comp: `component C for S {
  var up: map K -> { s: int[0..${end}] } max 3
${used.filter((m) => m < "X").map((m) => `  on cli[k]?${m}${arg(m)} { if k in up { ${chain(moves.filter((x) => x.m === m && x.from > 0), false)} }${open(m)} }`).join("\n")}
  on adm?T(k) { ${sends.length ? `if k in up { ${chain(sends, true)} }` : ""} }
}
`,
    });
  }
  return out;
}

/** L0-F17 (durable-l0.md, 6.7, rule 6): a contract timeout whose handler opens the conversation again, on a port of each
 *  kind that has conversations, a keyed one at both ends (`provided`), and with a `fault` of its budget. `retry`: the same
 *  message again, for ever. `room`: another opening, after which two messages fill the queue that its peer emptied; what the first conversation left would take their room (a false
 *  `queue_full`). `missed`: five messages on a queue of 4, which the model refuses; the four of the first conversation
 *  would give them room. */
const REOPENED = {
  retry: { contract: "message Open  message Rep  message Late  queue 1  protocol { initial I  I ? Open -> W  W ! Rep -> E  W after 5ms ! Late -> E }",
    go: ["Open"], late: ["Open"], rep: [] },
  room: { contract: `message Open  message Alt  message Data  message Rep  message D  message Late  queue 2
  protocol { initial I  I ? Open -> W  W ! Rep -> L  L ? D -> L1  L1 ? D -> E  W after 5ms ! Late -> E  I ? Alt -> X1  X1 ? Data -> X2  X2 ! Rep -> L }`,
    go: ["Open"], late: ["Alt", "Data"], rep: ["D", "D"] },
  missed: { contract: `message Open  message Data  message Commit  message Rep  message D  message Late  queue 4
  protocol { initial I  I ? Open -> W  W ? Data -> W  W ? Commit -> C  C ! Rep -> L  L ? D -> L  L ! Rep -> E  C after 5ms ! Late -> E }`,
    go: ["Open", "Data", "Data", "Commit"], late: ["Open", "Commit"], rep: ["D", "D", "D", "D", "D"] },
  // the peer sends Rep and Fin, which come as one unit (L0-F16): they cross what the timeout's handler sends, and Rep is not taken
  crossed: { contract: `message Open  message Alt  message Rep  message Fin  message Late  queue 2
  protocol { initial I  I ? Open -> W  W ! Rep -> E  W after 5ms ! Late -> E  I ? Alt -> A  A ! Fin -> E  I ! Rep -> N  N ! Fin -> E }`,
    go: ["Open"], late: ["Alt"], rep: [], also: "Fin" },
  // the same after a timeout whose handler sends nothing: the unit opens the conversation
  opens: { contract: `message Open  message Rep  message Fin  message Late  queue 2
  protocol { initial I  I ? Open -> W  W ! Rep -> E  W after 5ms ! Late -> E  I ! Rep -> N  N ! Fin -> E }`,
    go: ["Open"], late: [], rep: [], also: "Fin" },
};
type Reopened = "keyed" | "provided" | "instance" | "exchange";
const reopened = (what: keyof typeof REOPENED, kind: Reopened, fault = "") => {
  const { go, late, rep, also } = REOPENED[what] as { go: string[]; late: string[]; rep: string[]; also?: string }, inst = kind === "instance", keyed = kind === "keyed" || kind === "provided", turned = inst || kind === "provided", K = keyed ? "[k]" : "", all = (ms: string[]) => ms.map((m) => `  send cli${K}!${m}`).join("");
  // (an instance per key has its one conversation on a port it provides, as `provided` has: the contract from the other end)
  const contract = turned ? REOPENED[what].contract.replace(/[!?]/g, (x) => (x === "!" ? "?" : "!")) : REOPENED[what].contract;
  return {
    svc: `
type K = opaque
contract Cli { ${kind === "exchange" ? "key exchange" : "key k: K"}  ${contract} }
contract Adm { ${inst ? "key k: K  message Go" : keyed ? "message Go(k: K)" : "message Go"}  queue 1  protocol { initial A  A ? Go -> A } }
service S { ${turned ? "provides" : "requires"} cli: Cli${keyed ? " max 1" : ""}  provides adm: Adm${fault && `  faults { ${fault} 1 on cli }`}  time { timer lag 1ms } }
`,
    // (n: 0 before Go, 1 with the first conversation, 2 once it was opened again)
    comp: `component C for S${inst ? " per k: K" : ""} {
  var n: int[0..3] = 0
  on adm?Go${keyed ? "(k)" : ""} { if n == 0 { n = 1${all(go)} } }
  on cli${K}?Late { ${what === "retry" ? all(late) : `if n == 1 { n = 2${all(late)} }`} }
  on cli${K}?Rep { ${rep.length ? `if n == 2 { n = 3${all(rep)} }` : ""} }${also ? `\n  on cli${K}?${also} { }` : ""}
}`,
  };
};

/** Its run: the peer takes nothing until `timeouts` of them fired, and then all that the last one's handler sent. It sends
 *  `sends`, which come one after the other. */
const reopenedRun = (kind: Reopened, timeouts: number, takes: number, sends = ["Rep"]): Action[] => {
  const keyed = kind === "keyed" || kind === "provided", cli = { port: "cli", ...(keyed ? { key: "#a" } : {}) }, repeat = (n: number, xs: Action[]) => Array.from({ length: n }, () => xs).flat();
  return [{ type: "env_send", port: "adm", msg: "Go", values: keyed ? ["#a"] : [] }, { type: "deliver", port: "adm" },
    ...repeat(timeouts, [{ type: "advance", ms: 5 }, { type: "timeout", ...cli, msg: "Late" }]), ...repeat(takes, [{ type: "env_receive", ...cli, index: 0 }]),
    ...sends.map((msg): Action => ({ type: "env_send", ...cli, msg, values: [] })), ...repeat(sends.length, [{ type: "deliver", ...cli }])];
};

/** Pairs written for this check, with shapes the examples and the cases do not have: a contract whose peer may send
 *  messages before it takes one the component sent, and the component's side and the peer's then part (L0-F1: the
 *  peer's side must keep the state of a peer that took A after it sent M and N, which A's settlement before M's
 *  arrival does not show). */
const INLINE: Source[] = [
  {
    name: "inline/peer-race",
    svc: `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message B  message M  message N  message P
  queue 2
  protocol {
    initial I
    I ! M -> J  J ! N -> K  K ? A -> L  L ! P -> Z
    I ? A -> IA  IA ! M -> JA  JA ! N -> L2  L2 ? B -> L2B  L2B ! P -> Z
  }
}
service S { provides cli: Cli  requires be: Back }
`,
    comp: "component C for S { on cli?Go { send be!A }  on be?M { }  on be?N { send be!B }  on be?P { } }",
  },
  // the peer's side (I6) under the network's faults: a message settled lost is one the peer never took (its state is
  // the one without it), and messages of the peer that overtake one another leave it where it sent them, in its order
  {
    name: "inline/peer-loss",
    svc: `
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back {
  message A  message B  message M
  queue 2
  protocol { initial I  I ? A -> J  J ? B -> K  J ! M -> L  I ? B -> K2  K ! M -> L  K2 ! M -> L }
}
service S { provides cli: Cli  requires be: Back  faults { loss 1 on be } }
`,
    comp: "component C for S { var n: int[0..2] = 0  on cli?Go { if n == 0 { n = 1  send be!A } else { if n == 1 { n = 2  send be!B } } }  on be?M { n = 2 } }",
  },
  {
    name: "inline/peer-reorder",
    svc: `
contract Cli {
  message M  message N  message Q  message Ok
  queue 2
  protocol { initial I  I ? M -> J  I ? N -> J2  J ? N -> K  J2 ? M -> K2  K ! Ok -> L  K2 ! Ok -> L  L ? Q -> E }
}
service S { provides cli: Cli  faults { reorder 1 on cli } }
`,
    comp: "component C for S { var n: int[0..1] = 0  on cli?M { if n == 1 { send cli!Ok } else { n = 1 } }  on cli?N { if n == 1 { send cli!Ok } else { n = 1 } }  on cli?Q { } }",
  },
  // the memo of a pure external on a keyed port without `dedup`: the client's last message keeps its value there too
  {
    name: "inline/keyed-memo",
    svc: `
type K = opaque
type V = opaque
contract C {
  key k: K
  message Req(v: V)
  message Yes
  message No
  queue 1
  protocol { initial I  I ? Req -> W  W ! Yes -> I  W ! No -> I }
}
service S { provides p: C max 2  external pure ok(v: V): bool }
`,
    comp: "component X for S { on p[k]?Req(v) { if ok(v) { send p[k]!Yes } else { send p[k]!No } } }",
  },
  // C4r's counterexample CX1 (durable-l0.md 5.2): the race with `queue 1`, where the peer's early sends do not fit,
  // and with `queue 2`, where they do; P's handler sends on the queue that may hold B
  ...[1, 2].map((n) => ({ name: `inline/cx1-queue${n}`, svc: cx1(n), comp: CX1_COMP })),
  // L0-G's counterexample CX2: the runtime takes A off only at N, after the explanation the model's run follows took it
  { name: "inline/cx2", svc: CX2, comp: CX2_COMP },
  // C4r: an early send of a message with an opaque value is not one the proof's run makes (lemma F)
  { name: "inline/cx1-valued", svc: CX1_VALUED, comp: CX1_VALUED_COMP },
  // L0-F8: a rejected message of an honest peer, which moved it: the message crossed the component's (on a queue seen
  // whole, with `dedup`, with a `dup` budget, in one of several conversations), its instant came too late, it carries an
  // opaque value that a pure external was asked about, or it is one of a race
  { name: "inline/rejected", svc: crossed(), comp: CROSSED_COMP, every: 10 },
  { name: "inline/rejected-dedup", svc: crossed({ port: " dedup" }), comp: CROSSED_COMP, every: 10 },
  { name: "inline/rejected-dup", svc: crossed({ rest: "  faults { dup 1 on cli }" }), comp: CROSSED_COMP, every: 8 },
  // (here a copy of a rejected Ask, which the runtime cannot tell, is rejected where the client could have sent another)
  { name: "inline/rejected-copy", svc: COPIED[0], comp: COPIED[1], every: 9 },
  { name: "inline/rejected-late", svc: crossed({ ask: "message Ask(at: time[0ms..1ms])", rest: "  time { timer lag 1ms }" }), comp: CROSSED_COMP.replace("cli?Ask", "cli?Ask(at)"), every: 10 },
  { name: "inline/rejected-max", svc: CROSSED_KEYED[0], comp: CROSSED_KEYED[1], script: KEYED_RUNS },
  { name: "inline/rejected-valued", svc: `type V = opaque\n${crossed({ ask: "message Ask(v: V)", rest: "  external pure ok(v: V): bool" }).replace("message Stop ", "message Stop(v: V) ")}`,
    comp: CROSSED_COMP.replace("cli?Ask", "cli?Ask(v)").replace("adm?Stop { if live", "adm?Stop(v) { if ok(v) and live"), every: 10 },
  { name: "inline/rejected-date", svc: `type Day = date 1d in @2027-01-01 .. @2027-01-10 zone +00:00\n${crossed({ ask: "message Ask(d: Day[0..1])" })}`, comp: CROSSED_COMP.replace("cli?Ask", "cli?Ask(d)"), every: 8 },
  // the peer of a required port, in an exchange, and with a value that no `last` keeps there; an instance per key
  { name: "inline/rejected-exchange", ...backed({ key: "  key exchange\n" }), every: 9 },
  { name: "inline/rejected-requires-valued", ...backed({ type: "type V = opaque\n", ask: "message Ask(v: V)", arg: "(v)" }), every: 9 },
  { name: "inline/rejected-instance", ...PER_KEY, every: 9 },
  // a followed run may not send Ask early on a `dedup` port, once E is settled: Again is taken all the same, with X in flight
  { name: "inline/rejected-early", ...EARLY_DEDUP },
  // an opening rejected for its instant, with the client's next two messages behind it
  { name: "inline/rejected-opening", ...LATE_OPENING },
  // a broker's redelivery on its way when the component answers it (Nack; Ack, which ends the conversation, or not), and
  // the dead letter, which ends it wherever its Nack leads
  { name: "inline/broker-crossing", ...BROKER_CROSSING("Working ! Ack -> Done"), walks: 60 },
  { name: "inline/broker-crossing-on", ...BROKER_CROSSING("Working ! Ack -> Idle  Idle ? Job -> Working  Idle ? Bye -> Done", "  message Bye", "  on cli[k]?Bye { if k in busy { remove busy[k] } }"), walks: 60 },
  { name: "inline/broker-crossing-dup", ...BROKER_CROSSING("Working ! Ack -> Done", "", "", ", dup 1 on cli"), walks: 60 },
  { name: "inline/broker-crossing-on-dup", ...BROKER_CROSSING("Working ! Ack -> Idle  Idle ? Job -> Working  Idle ? Bye -> Done", "  message Bye", "  on cli[k]?Bye { if k in busy { remove busy[k] } }", ", dup 1 on cli"), walks: 60 },
  { name: "inline/broker-dead-letter", ...DEAD_LETTER },
  { name: "inline/rejected-race", svc: CROSSED_RACE[0], comp: CROSSED_RACE[1], every: 13 },
  // L0-F8 where no side is kept: the last delivery comes while a message that the client has not taken is in flight
  { name: "inline/closed-crossing", svc: closedSvc(), comp: closedComp(), script: [CLOSED_RUNS.crossing] },
  { name: "inline/closed-late", svc: closedSvc({ time: true }), comp: closedComp({ time: true }), script: [CLOSED_RUNS.late] },
  { name: "inline/closed-refused", svc: closedSvc({ max: 1 }), comp: closedComp(), script: [CLOSED_RUNS.refused] },
  { name: "inline/closed-back", svc: CLOSED_BACK[0], comp: CLOSED_BACK[1], script: [CLOSED_RUNS.back] },
  // L0-F17: a contract timeout whose handler opens the conversation again (`missed` is a violation of the model too)
  ...(["keyed", "provided", "instance", "exchange"] as const).flatMap((kind) => [
    // (more timeouts in a row than the bound of rule 3 has messages)
    { name: `inline/reopened-retry-${kind}`, ...reopened("retry", kind), script: [reopenedRun(kind, 1, 1), reopenedRun(kind, 3, 1), reopenedRun(kind, 70, 1)] },
    { name: `inline/reopened-room-${kind}`, ...reopened("room", kind), script: [reopenedRun(kind, 1, 2)] },
    { name: `inline/reopened-missed-${kind}`, ...reopened("missed", kind), script: [reopenedRun(kind, 1, 2)] },
  ]),
  // … and a unit after it (L0-F16), taken in part, or whole as it opens the conversation (with `key exchange` the peer opens none)
  ...(["keyed", "instance"] as const).flatMap((kind) => [
    { name: `inline/reopened-crossed-${kind}`, ...reopened("crossed", kind), script: [reopenedRun(kind, 1, 0, ["Rep", "Fin"])] },
    { name: `inline/reopened-opens-${kind}`, ...reopened("opens", kind), script: [reopenedRun(kind, 1, 0, ["Rep", "Fin"])] },
  ]),
  // a step the runtime refuses while a settlement is held back (`queue_full`, A in flight on `queue 1`), after its
  // handler called an external and made a value with `new`: it is made again once the settlement comes, with the
  // model's results and values again (--late-settle)
  {
    name: "inline/refused-retry",
    svc: `
type T = opaque
contract Cli { message Go  message Next  protocol { initial I  I ? Go -> I  I ? Next -> I } }
contract Back { message A  message B(t: T)  queue 1  protocol { initial I  I ? A -> I  I ? B -> I } }
service S { provides cli: Cli  requires be: Back  external ok(): bool }
`,
    comp: "component C for S { var t: T  on cli?Go { send be!A }"
      + "  on cli?Next { if ok() { t = new  send be!B(t) } } }",
  },
];

/** The pairs, as source texts: each component of each example, each conformance case, and `INLINE`. */
function pairs(): Source[] {
  const out: Source[] = [];
  const read = (f: string) => fs.readFileSync(f, "utf8");
  const ex = path.join(ROOT, "examples");
  for (const d of fs.readdirSync(ex).sort()) {
    const dir = path.join(ex, d);
    if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
    for (const f of fs.readdirSync(dir).sort()) if (f.endsWith(".viz") && f !== "service.viz") out.push({ name: `examples/${d}/${f}`, svc: read(path.join(dir, "service.viz")), comp: read(path.join(dir, f)) });
  }
  const cases = path.join(ROOT, "test", "conformance", "cases");
  for (const d of fs.readdirSync(cases).sort()) out.push({ name: `test/conformance/cases/${d}`, svc: read(path.join(cases, d, "service.viz")), comp: read(path.join(cases, d, "component.viz")) });
  return [...out.filter((x) => !inProcessOnly(x.name, load(x.svc, x.comp).service)), ...INLINE, ...crossings(CROSSINGS), ...keyedCrossings(KEYED_CROSSINGS)];
}

/** Every run of the model of at most `depth` actions, each to its end, or null once an action is refused with a violation
 *  (a program the checker would not prove: a generated one is left out then). */
function everyRun(pair: Pair, depth: number): { traces: Trace[]; states: number; complete: boolean } | null {
  const sem = semantics(pair, undefined, true), values = domains(pair), out: Trace[] = [], seen = new Set<string>();
  let refused = false;
  const go = (s: State, steps: Trace["steps"]) => {
    seen.add(JSON.stringify(s));
    let last = true;
    if (steps.length < depth) for (const act of sem.enabled(s, values)) {
      for (const ext of [[], [true], [false]]) {
        const r = sem.step(s, act, ext);
        if (r.k === "need_external" && !ext.length) continue;
        if (r.k === "violation") refused = true;
        if (r.k !== "ok") { if (ext.length) continue; else break; }
        last = false;
        go(r.state, [...steps, { act, externals: ext }]);
        if (!ext.length) break;
      }
    }
    if (last) out.push({ target: `run ${out.length + 1}`, steps });
  };
  go((sem.initial() as { state: State }).state, []);
  return refused ? null : { traces: out, states: seen.size, complete: true };
}

/** `n` runs of the model of 24 actions, each action drawn from those enabled (seeded by the pair's name, most of them on
 *  one conversation), or null once an action is refused with a violation. */
function walks(e: Source, pair: Pair): { traces: Trace[]; states: number; complete: boolean } | null {
  const sem = semantics(pair, undefined, true), values = domains(pair), out: Trace[] = [], seen = new Set<string>();
  const rnd = rng([...e.name].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7));
  for (let k = 0; k < e.walks!; k++) {
    let s = (sem.initial() as { state: State }).state;
    const steps: Trace["steps"] = [];
    while (steps.length < 24) {
      const all = sem.enabled(s, values), first = all.filter((a) => JSON.stringify(a).includes("#1") || !JSON.stringify(a).includes("#"));
      const from = first.length && rnd() < 0.8 ? first : all;
      if (!from.length) break;
      const act = from[Math.floor(rnd() * from.length)], r = sem.step(s, act, []);
      if (r.k === "violation") return null;
      if (r.k !== "ok") continue;
      s = r.state;
      seen.add(JSON.stringify(s));
      steps.push({ act, externals: [] });
    }
    out.push({ target: `walk ${k + 1}`, steps });
  }
  return { traces: out, states: seen.size, complete: true };
}

/** The model of a pair, stepped by hand: the step function with the checker's options. */
function modelOf(pair: Pair, own: Value = "#1") {
  const sem = semantics(pair);
  let s = (sem.initial(sem.opts.per ? { key: own } : {}) as { state: State }).state;
  return {
    get s() { return s; },
    /** a step that must be enabled and not refused */
    st(a: Action, ext: boolean[] = []): Extract<StepResult, { k: "ok" }> { const r = sem.step(s, a, ext); if (r.k !== "ok") throw new Error(`the model: ${JSON.stringify(r)}`); s = r.state; return r; },
    /** whether `a` is enabled (the step function throws on one that is not) */
    enabled(a: Action): boolean { try { sem.step(s, a, []); return true; } catch { return false; } },
  };
}
const evText = (es: { dir: string; msg: string; key?: Value }[]) => es.map((e) => `${e.key ?? ""}${e.dir}${e.msg}`).join(" ");

/** The reproductions of durable-l0.md, section 7, each now a check of its fix: each returns what it saw and whether
 *  the runtime does what the model does (`fixed`); a fix that regresses makes `--findings` fail. */
async function findings(tmp: string): Promise<{ id: string; fixed: boolean; saw: string }[]> {
  const out: { id: string; fixed: boolean; saw: string }[] = [];
  const { serveHttp } = await import("../src/runtime/http-store.js");
  const http = await import("node:http");
  const listen = async (srv: import("node:http").Server) => { await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok)); return `http://127.0.0.1:${(srv.address() as { port: number }).port}`; };
  const post = async (url: string, headers: Record<string, string>, body = "{}") => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
    return { status: res.status, retry: res.headers.get("retry-after"), body: await res.json() as { outcome?: string; reason?: string; violation?: { kind: string } } };
  };
  // L0-F1: settlement lag. The broker takes the worker's Nack and redelivers before the runtime settles the Nack: the
  // redelivery is taken with the room of the run in which the broker took the Nack first, as the model does. The Nack
  // stays in flight until it settles: a broker that delivers again after a time of its own may not have it (L0-F10).
  {
    const ex = path.join(ROOT, "examples", "queue-worker");
    const pair = load(fs.readFileSync(path.join(ex, "service.viz"), "utf8"), fs.readFileSync(path.join(ex, "component.viz"), "utf8"));
    const g = await loadGenerated(pair, tmp, "f1");
    const rt = new Runtime(g, { externals: { run: () => false }, output: () => {} });
    const d1 = rt.receive("e", "jobs", "Job", ["#b"], { key: "#k1", id: "j1", delivery: 1 });
    const d2 = rt.receive("e", "jobs", "Job", ["#b"], { key: "#k1", id: "j1", delivery: 2 });
    const m = modelOf(pair, "#k1");
    m.st({ type: "env_send", port: "jobs", key: "#k1", msg: "Job", values: ["#b"] });
    m.st({ type: "deliver", port: "jobs", key: "#k1" }, [false]);
    const early = m.enabled({ type: "redeliver", port: "jobs", key: "#k1" });
    m.st({ type: "env_receive", port: "jobs", key: "#k1" });
    m.st({ type: "redeliver", port: "jobs", key: "#k1" });
    const r = m.st({ type: "deliver", port: "jobs", key: "#k1" }, [false]);
    const inFlight = rt.snapshot("e").in_flight.jobs?.length;
    out.push({ id: "L0-F1", fixed: !early && d2.outcome === r.outcome && evText(d2.events) === evText(r.events) && inFlight === 2,
      saw: `runtime: ${d1.outcome} [${evText(d1.events)}], then the redelivery before the Nack settles: ${d2.outcome} [${evText(d2.events)}] ${d2.violation?.kind ?? ""}, ${inFlight} in flight; model: redeliver with the Nack in flight ${early ? "enabled" : "not enabled"}, after env_receive ${r.outcome} [${evText(r.events)}]` });
    // the same over HTTP: a broker that, on the POST of the Nack, first POSTs the redelivery, then answers the Nack
    let url = "";
    const redelivery: { status: number; outcome?: string }[] = [];
    let first = true;
    const broker = http.createServer((req, res) => {
      req.resume();
      req.on("end", async () => {
        if (first && req.url!.endsWith("/Nack")) {
          first = false;
          const r2 = await post(`${url}/v0/e/jobs/Job`, { "message-id": "j1", "conversation-key": "#k1", "delivery-count": "2" }, JSON.stringify({ b: "#b" }));
          redelivery.push({ status: r2.status, outcome: r2.body.outcome });
        }
        res.writeHead(200).end("{}");
      });
    });
    const h = await serveHttp(g, { externals: { run: () => false } }, { peers: { jobs: await listen(broker) } });
    url = h.url;
    let r1;
    try {
      r1 = await post(`${h.url}/v0/e/jobs/Job`, { "message-id": "j1", "conversation-key": "#k1", "delivery-count": "1" }, JSON.stringify({ b: "#b" }));
      for (let k = 0; k < 100 && !redelivery.length; k++) await new Promise((ok) => setTimeout(ok, 20));
      await h.idle();
    } finally { await h.close(); broker.close(); }
    out.push({ id: "L0-F1 (HTTP)", fixed: r1.status === 200 && redelivery.length === 1 && redelivery[0].status === 200 && redelivery[0].outcome === "received",
      saw: `the Job: ${r1.status} ${r1.body.outcome}; the broker's redelivery, POSTed before it answers the Nack: ${redelivery.map((x) => `${x.status} ${x.outcome}`).join(", ") || "none"}` });
  }
  // L0-F1, out of order: the peer takes A then B, in order, but B's settlement is processed before A's. On a queue
  // the network keeps in order, B taken settles A first, as the model's env_receive takes the head: the next Go is the
  // model's step.
  {
    const pair = load(`
contract Api {
  message Go
  message A
  message B
  queue 2
  protocol { initial I  I ? Go -> W1  W1 ! A -> W2  W2 ! B -> I }
}
service S { provides api: Api }
`, "component X for S { on api?Go { send api!A  send api!B } }");
    const g = await loadGenerated(pair, tmp, "f1b");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    rt.receive("e", "api", "Go", [], { id: "g1" });
    const [a, b] = sent.splice(0);
    rt.settle("e", "api", b.id);
    const held = instOf(rt, "e")!.inflight.get("0|")?.length ?? 0;
    rt.settle("e", "api", a.id);
    const d = rt.receive("e", "api", "Go", [], { id: "g2" });
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "api", msg: "Go", values: [] });
    m.st({ type: "deliver", port: "api" });
    const bFirst = m.enabled({ type: "env_receive", port: "api", index: 1 });
    m.st({ type: "env_receive", port: "api" });
    m.st({ type: "env_receive", port: "api" });
    m.st({ type: "env_send", port: "api", msg: "Go", values: [] });
    const r = m.st({ type: "deliver", port: "api" });
    out.push({ id: "L0-F1 (out of order)", fixed: held === 0 && !bFirst && d.outcome === r.outcome && evText(d.events) === evText(r.events),
      saw: `B settled before A: the runtime holds ${held} message(s), A's late settlement changes nothing, then Go: ${d.outcome} [${evText(d.events)}] ${d.violation?.kind ?? ""}; model: B taken before A ${bFirst ? "enabled" : "not enabled"}, A then B taken, then Go: ${r.outcome} [${evText(r.events)}]` });
  }
  // L0-F2: the HTTP adapter sends the messages of one queue one at a time: a retry of A does not let B overtake it.
  {
    const pair = load(`
contract Api {
  message Go
  message A
  message B
  queue 2
  protocol { initial I  I ? Go -> W1  W1 ! A -> W2  W2 ! B -> I }
}
service S { provides api: Api }
`, "component X for S { on api?Go { send api!A  send api!B } }");
    const g = await loadGenerated(pair, tmp, "f2");
    const took: string[] = [];
    let failedA = false;
    const client = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (req.url!.endsWith("/A") && !failedA) { failedA = true; res.writeHead(503).end("{}"); return; }
        took.push(req.url!.slice(req.url!.lastIndexOf("/") + 1));
        res.writeHead(200).end("{}");
      });
    });
    const h = await serveHttp(g, {}, { peers: { api: await listen(client) }, retryDelay: 50 });
    try {
      await post(`${h.url}/v0/e/api/Go`, { "message-id": "g1", "idempotency-key": "g1" });
      await h.idle();
    } finally { await h.close(); client.close(); }
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "api", msg: "Go", values: [] });
    m.st({ type: "deliver", port: "api" });
    const bFirst = m.enabled({ type: "env_receive", port: "api", index: 1 });
    out.push({ id: "L0-F2", fixed: took.join(",") === "A,B" && failedA && !bFirst, saw: `the client took ${took.join(", ")} (the first try of A answered 503); model: B before A ${bFirst ? "enabled" : "not enabled"}` });
  }
  // L0-F3: an opening while max + 1 conversation entries exist (one closed, its reply in flight) is not taken, and
  // nothing is recorded: once the reply settles, the same opening (same id) is what the model makes of it.
  {
    const svc = `
type K = opaque
contract C {
  key k: K
  message Req(now: bool)
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Resp -> D }
}
service S { provides p: C max 1 }
`;
    const pair = load(svc, "component X for S { on p[k]?Req(now) { if now { send p[k]!Resp } } }");
    const g = await loadGenerated(pair, tmp, "f3");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    const ds = [rt.receive("e", "p", "Req", [true], { key: "#k1", id: "a" }), rt.receive("e", "p", "Req", [false], { key: "#k2", id: "b" }), rt.receive("e", "p", "Req", [true], { key: "#k3", id: "c" })];
    for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
    const again = rt.receive("e", "p", "Req", [true], { key: "#k3", id: "c" });
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "p", key: "#k1", msg: "Req", values: [true] });
    m.st({ type: "deliver", port: "p", key: "#k1" });
    m.st({ type: "env_send", port: "p", key: "#k2", msg: "Req", values: [false] });
    m.st({ type: "deliver", port: "p", key: "#k2" });
    const open = m.enabled({ type: "env_send", port: "p", key: "#k3", msg: "Req", values: [true] });
    m.st({ type: "env_receive", port: "p", key: "#k1" });
    m.st({ type: "env_send", port: "p", key: "#k3", msg: "Req", values: [true] });
    const r = m.st({ type: "deliver", port: "p", key: "#k3" });
    out.push({ id: "L0-F3", fixed: ds[2].outcome === r.outcome && evText(ds[2].events) === evText(r.events) && !open && again.outcome === r.outcome && evText(again.events) === evText(r.events),
      saw: `runtime: ${ds.map((d) => `${d.outcome} [${evText(d.events)}]`).join(" | ")}, then after #k1's Resp settles, the same opening: ${again.outcome} [${evText(again.events)}]; model with #k1's Resp in flight: the opening of #k3 ${open ? "enabled" : "not enabled"}, after env_receive ${r.outcome} [${evText(r.events)}]` });
  }
  // L0-F4: more than 64 live dedup records on one port: a copy of a client's last message is still replayed.
  {
    const pair = load(`
type K = opaque
contract C {
  key k: K
  message Req
  message Ok
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I }
}
service S { provides p: C max 70 dedup  faults { dup 1 on p } }
`, "component X for S { var n: int[0..100] = 0  on p[k]?Req { if n < 100 { n = n + 1 }  send p[k]!Ok } }");
    const g = await loadGenerated(pair, tmp, "f4");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    const m = modelOf(pair);
    for (let k = 1; k <= 65; k++) {
      rt.receive("e", "p", "Req", [], { key: `#k${k}`, id: `r${k}` });
      for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
      m.st({ type: "env_send", port: "p", key: `#k${k}`, msg: "Req", values: [] });
      m.st({ type: "deliver", port: "p", key: `#k${k}` });
      m.st({ type: "env_receive", port: "p", key: `#k${k}` });
    }
    const d = rt.receive("e", "p", "Req", [], { key: "#k1", id: "r1" });
    m.st({ type: "resend", port: "p", key: "#k1" });
    const r = m.st({ type: "deliver", port: "p", key: "#k1" });
    const n = rt.snapshot("e").variables.n;
    out.push({ id: "L0-F4", fixed: d.outcome === "replayed" && r.outcome === "replayed" && n === m.s.v.n, saw: `65 conversations, then the client's copy on #k1: runtime ${d.outcome} [${evText(d.events)}] n = ${n}; model ${r.outcome} [${evText(r.events)}] n = ${m.s.v.n}` });
  }
  // L0-F4, two keys: one request on #a, then 70 on #b. The model keeps #a's record (its client's last message) and
  // #b's; the runtime keeps every record the model keeps, so #a's copy is replayed.
  {
    const pair = load(`
type K = opaque
contract C {
  key k: K
  message Req
  message Ok
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I }
}
service S { provides p: C max 2 dedup  faults { dup 1 on p } }
`, "component X for S { var n: int[0..100] = 0  on p[k]?Req { if n < 100 { n = n + 1 }  send p[k]!Ok } }");
    const g = await loadGenerated(pair, tmp, "f4b");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    const m = modelOf(pair);
    const one = (key: string, id: string) => {
      rt.receive("e", "p", "Req", [], { key, id });
      for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
      m.st({ type: "env_send", port: "p", key, msg: "Req", values: [] });
      m.st({ type: "deliver", port: "p", key });
      m.st({ type: "env_receive", port: "p", key });
    };
    one("#a", "a1");
    for (let k = 1; k <= 70; k++) one("#b", `b${k}`);
    // and no more: besides the records the model keeps, the last 64 of the port
    const all = instOf(rt, "e")!.state.dd!.length;
    const kept = m.s.dd?.length ?? 0;
    const d = rt.receive("e", "p", "Req", [], { key: "#a", id: "a1" });
    const n = rt.snapshot("e").variables.n;
    m.st({ type: "resend", port: "p", key: "#a" });
    const r = m.st({ type: "deliver", port: "p", key: "#a" });
    out.push({ id: "L0-F4 (two keys)", fixed: d.outcome === "replayed" && r.outcome === "replayed" && n === m.s.v.n && all >= kept && all <= kept + 64,
      saw: `the model keeps ${kept} record(s), the runtime ${all}; #a's copy: runtime ${d.outcome} [${evText(d.events)}] n = ${n}; model ${r.outcome} [${evText(r.events)}] n = ${m.s.v.n}` });
  }
  // L0-F5: the memo of a pure external is kept while the client's last message holds its value, as in the model.
  {
    const pair = load(`
type V = opaque
contract C {
  message Req(v: V)
  message Yes
  message No
  queue 1
  protocol { initial I  I ? Req -> W  W ! Yes -> I  W ! No -> I }
}
service S { provides p: C  external pure ok(v: V): bool }
`, "component X for S { on p?Req(v) { if ok(v) { send p!Yes } else { send p!No } } }");
    const g = await loadGenerated(pair, tmp, "f5");
    let calls = 0;
    const sent: Outbound[] = [];
    // an adapter that keeps its promise within a step (checkPure asks twice) and breaks it across steps
    const rt = new Runtime(g, { output: (o) => { sent.push(o); }, externals: { ok: () => ++calls <= 2 }, checkPure: true });
    const d1 = rt.receive("e", "p", "Req", ["#a"], { id: "x1" });
    for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
    const memo = JSON.stringify(instOf(rt, "e")!.state.px);
    const d2 = rt.receive("e", "p", "Req", ["#a"], { id: "x2" });
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "p", msg: "Req", values: ["#a"] });
    m.st({ type: "deliver", port: "p" }, [true]);
    m.st({ type: "env_receive", port: "p" });
    const kept = JSON.stringify(m.s.px);
    m.st({ type: "env_send", port: "p", msg: "Req", values: ["#a"] });
    const r = m.st({ type: "deliver", port: "p" }, [false]);
    out.push({ id: "L0-F5", fixed: memo === kept && evText(d2.events) === evText(r.events) && calls === 2,
      saw: `runtime: [${evText(d1.events)}] then [${evText(d2.events)}], its memo between the steps ${memo}, the adapter called ${calls} times; model: memo ${kept}, then [${evText(r.events)}]` });
  }
  // L0-F6: a timeline value outside its window is rejected with no event, as every rejection.
  {
    const dir = path.join(ROOT, "test", "conformance", "cases", "timeline");
    const pair = load(fs.readFileSync(path.join(dir, "service.viz"), "utf8"), fs.readFileSync(path.join(dir, "component.viz"), "utf8"));
    const g = await loadGenerated(pair, tmp, "f6");
    const rt = new Runtime(g, { output: () => {}, counters: { Height: () => 100 } });
    const w = rt.receive("e", "cli", "Offer", [200, 1], { id: "o1" });
    const p = rt.receive("e", "cli", "Beat", [], { id: "b1" });
    out.push({ id: "L0-F6", fixed: w.outcome === "rejected" && w.reason === "window" && w.events.length === 0 && p.events.length === 0,
      saw: `outside the window: ${w.outcome} (${w.reason}) events [${evText(w.events)}]; outside the protocol: ${p.outcome} (${p.reason}) events [${evText(p.events)}]` });
  }
  // L0-F7: the runtime holds the counter and each timeline value less the instance's first reading (its origin), as
  // the model starts each counter at 0 (eta), so the exactness checks are the model's: two exact readings whose
  // difference is beyond 2^53 are a step the runtime refuses (thrown, nothing changed), as the model cannot move its
  // counter that far; a later reading the model can reach is taken as the model takes it, and the values leave
  // absolute (events, snapshot).
  {
    const dir = path.join(ROOT, "test", "conformance", "cases", "timeline");
    const pair = load(fs.readFileSync(path.join(dir, "service.viz"), "utf8"), fs.readFileSync(path.join(dir, "component.viz"), "utf8"));
    const g = await loadGenerated(pair, tmp, "f7");
    const first = -Number.MAX_SAFE_INTEGER;
    let h = first;
    const breaches: string[] = [];
    const rt = new Runtime(g, { output: () => {}, counters: { Height: () => h }, onBreach: (_e, b) => { breaches.push(...b); } });
    const o = rt.receive("e", "cli", "Offer", [h + 3, 1], { id: "o1" });
    const before = JSON.stringify(instOf(rt, "e")!.state);
    h = Number.MAX_SAFE_INTEGER;
    let thrown = "";
    try { rt.receive("e", "cli", "Beat", [], { id: "b1" }); } catch (e) { thrown = (e as Error).message; }
    const unchanged = JSON.stringify(instOf(rt, "e")!.state) === before;
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "cli", msg: "Offer", values: [0, 1] });
    m.st({ type: "deliver", port: "cli", lines: [3] } as Action);
    const move = m.enabled({ type: "move", line: "Height", delta: 2 * Number.MAX_SAFE_INTEGER });
    // then a reading the model reaches: 2 above the first; the Beat closes (2 >= 3 - 1), in both
    h = first + 2;
    const b = rt.receive("e", "cli", "Beat", [], { id: "b2" });
    m.st({ type: "move", line: "Height", delta: 2 });
    m.st({ type: "env_send", port: "cli", msg: "Beat", values: [] });
    const r = m.st({ type: "deliver", port: "cli" });
    const snap = rt.snapshot("e").variables;
    const inner = instOf(rt, "e")!.state;
    out.push({ id: "L0-F7", fixed: o.outcome === "received" && o.events[0]?.values[0] === first + 3 && thrown !== "" && unchanged && !breaches.length && !move
      && b.outcome === r.outcome && evText(b.events) === evText(r.events) && inner.tl!.h[0] === m.s.tl!.h[0] && inner.v.expiry === m.s.v.expiry && snap.expiry === first + 3,
      saw: `readings -(2^53 - 1) then 2^53 - 1: Offer ${o.outcome} (expiry ${o.events[0]?.values[0]} on the wire, ${inner.v.expiry} in the state), Beat ${thrown ? `refused (thrown: ${thrown})` : "taken"}${unchanged ? ", state unchanged" : ", STATE CHANGED"}, breaches ${breaches.length}; model: a move of the counter by ${2 * Number.MAX_SAFE_INTEGER} ${move ? "enabled" : "not enabled"}; then the reading -(2^53 - 1) + 2: runtime ${b.outcome} [${evText(b.events)}] counter ${inner.tl!.h[0]}, model ${r.outcome} [${evText(r.events)}] counter ${m.s.tl!.h[0]}; snapshot expiry ${snap.expiry}` });
  }
  // C4r, CX1: a peer that took A only after sending M and N, with `queue 1` (more than `queue` messages in flight).
  // A settles before M arrives; at P the explanations disagree on B (one took it, one never will), and C does not fit
  // a queue that may hold B. The runtime refused P (queue_full), a step no run of the model makes; it takes P now, as the
  // run in which the peer took A first, then B, makes it, with the room that run has, and keeps B until it settles.
  {
    const pair = load(cx1(1), CX1_COMP);
    const g = await loadGenerated(pair, tmp, "c4r");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    rt.receive("e", "cli", "Go", [], { id: "g1" });
    rt.settle("e", "be", sent[0].id);
    const dm = rt.receive("e", "be", "M", [], { id: "m" }), dn = rt.receive("e", "be", "N", [], { id: "n" });
    const p1 = rt.receive("e", "be", "P", [], { id: "p" }), kept = rt.snapshot("e").in_flight.be?.includes(sent[1].id);
    rt.settle("e", "be", sent[1].id);
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "cli", msg: "Go", values: [] });
    m.st({ type: "deliver", port: "cli" });
    m.st({ type: "env_receive", port: "be" });
    for (const x of ["M", "N"]) {
      m.st({ type: "env_send", port: "be", msg: x, values: [] });
      m.st({ type: "deliver", port: "be" });
    }
    m.st({ type: "env_receive", port: "be" });
    m.st({ type: "env_send", port: "be", msg: "P", values: [] });
    const r = m.st({ type: "deliver", port: "be" });
    const inFlight = rt.snapshot("e").in_flight.be ?? [];
    const why = `${p1.reason ? ` (${p1.reason})` : ""}${p1.violation ? ` ${p1.violation.kind}` : ""}`;
    out.push({ id: "C4r (CX1)",
      fixed: dm.outcome === "received" && dn.outcome === "received" && p1.outcome === r.outcome && evText(p1.events) === evText(r.events)
        && !!kept && inFlight.length === 1 && sent[2]?.msg === "C",
      saw: `M ${dm.outcome}, N ${dn.outcome}, P before B's settlement: ${p1.outcome}${why} [${evText(p1.events)}], B ${kept ? "still" : "NOT"} in flight; `
        + `after it ${inFlight.length} in flight; model (A, then B taken): ${r.outcome} [${evText(r.events)}]` });
    // the same over HTTP: the peer answers A at once and holds its answer to B; P gets 200 all the same
    let release = () => {};
    const heldB = new Promise<void>((ok) => { release = ok; });
    let gotB = () => {};
    const sawB = new Promise<void>((ok) => { gotB = ok; });
    const peer = http.createServer((req, res) => {
      req.resume();
      req.on("end", async () => {
        if (req.url!.endsWith("/B")) { gotB(); await heldB; }
        res.writeHead(200).end("{}");
      });
    });
    const h = await serveHttp(g, {}, { peers: { be: await listen(peer) } });
    let saw = "", ok = false;
    try {
      const say = (x: { status: number; retry: string | null; body: { outcome?: string } }) =>
        `${x.status} ${x.body.outcome}${x.retry ? ` (Retry-After ${x.retry})` : ""}`;
      await post(`${h.url}/v0/e/cli/Go`, { "idempotency-key": "g1" });
      await h.idle();
      const hm = await post(`${h.url}/v0/e/be/M`, { "message-id": "m" });
      const hn = await post(`${h.url}/v0/e/be/N`, { "message-id": "n" });
      await Promise.race([sawB, new Promise((_r, no) => setTimeout(() => no(new Error("B did not reach the peer within 10 s")), 10_000).unref())]);
      const hp1 = await post(`${h.url}/v0/e/be/P`, { "message-id": "p" });
      const flight = h.runtime.snapshot("e").in_flight.be?.length;
      release();
      await h.idle();
      ok = hm.status === 200 && hn.status === 200 && hp1.status === 200 && hp1.body.outcome === "received" && flight === 2;
      saw = `M ${say(hm)}, N ${say(hn)}, P while B is held: ${say(hp1)}, ${flight} in flight`;
    } catch (e) { saw = `threw ${(e as Error).message}`; } finally { release(); await h.close(); peer.close(); }
    out.push({ id: "C4r (CX1, HTTP)", fixed: ok, saw });
  }
  // L0-G, CX2: the runtime keeps A in flight at M (an explanation sent M before taking A) and takes it off at N (only
  // the other explains N). The run chosen with hindsight follows the explanation that took A first, with G = {A}
  // between M and N: alpha is the model's state up to G, and the model's after N.
  {
    const pair = load(CX2, CX2_COMP);
    const g = await loadGenerated(pair, tmp, "l0g");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    rt.receive("e", "cli", "Go", [], { id: "g1" });
    const dm = rt.receive("e", "be", "M", [], { id: "m" });
    const heldM = rt.snapshot("e").in_flight.be?.length ?? 0;
    const protoM = rt.snapshot("e").protocol.be;
    const dn = rt.receive("e", "be", "N", [], { id: "n" });
    const heldN = rt.snapshot("e").in_flight.be?.length ?? 0;
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "cli", msg: "Go", values: [] });
    m.st({ type: "deliver", port: "cli" });
    m.st({ type: "env_receive", port: "be" });
    m.st({ type: "env_send", port: "be", msg: "M", values: [] });
    const rm = m.st({ type: "deliver", port: "be" });
    const modelM = { co: m.s.co[1].length, mv: m.s.mv[1] };
    m.st({ type: "env_send", port: "be", msg: "N", values: [] });
    const rn = m.st({ type: "deliver", port: "be" });
    const protoN = rt.snapshot("e").protocol.be;
    out.push({ id: "L0-G (CX2)",
      fixed: dm.outcome === rm.outcome && dn.outcome === rn.outcome && heldM === 1 && modelM.co === 0
        && protoM === modelM.mv && heldN === 0 && protoN === m.s.mv[1],
      saw: `M ${dm.outcome} (runtime: ${heldM} in flight, protocol ${protoM}; model: ${modelM.co} in its queue, `
        + `protocol ${modelM.mv}: G = {A}), N ${dn.outcome} (runtime: ${heldN} in flight, protocol ${protoN}; `
        + `model ${rn.outcome}, protocol ${m.s.mv[1]})` });
  }
  // L0-F8: a rejected message of an honest peer, of which the runtime follows no run, and the bound of the peer's side
  const line = await rejectedLine(tmp, Runtime), flood = await rejectedEarly(tmp, Runtime) ?? await redelivery(tmp, Runtime) ?? await rejectedFlood(tmp, Runtime, 64) ?? await rejectedFlood(tmp, Runtime, 24);
  const retry = await rejectedRetry(tmp, Runtime), large = await rejectedLarge(tmp, Runtime);
  out.push({ id: "L0-F8 (a retry of a message on record)", fixed: !retry, saw: retry ?? "T again, outside its window, is a copy and no send: N is taken at once" });
  out.push({ id: "L0-F8 (the size of a side)", fixed: !large, saw: large ?? "with 40 states and 256 messages in flight, at most 8,192 places and 40,000 characters more, whatever is rejected" });
  const heals = await largeHeals(tmp, Runtime), refused = await refusedOpening(tmp, Runtime), firsts = await firstConversation(tmp, Runtime) ?? await startWork(tmp, Runtime);
  out.push({ id: "L0-F8 (a large side heals)", fixed: !heals, saw: heals ?? "with 91 messages in flight, and after them, a request sent on the last answer does not wait for its settlement" });
  out.push({ id: "L0-F8 (an opening refused past max)", fixed: !refused, saw: refused ?? "the opening again, or another one, and a later message settles nothing that the client did not take" });
  out.push({ id: "L0-F8 (a start no wider than it must be)", fixed: !firsts, saw: firsts ?? "the first conversation of a key waits for no settlement, and a start past its work is the widest" });
  const starts = await startWalks(tmp, Runtime), many = await subsets(tmp, Runtime), end = await closedToTheEnd(tmp, Runtime);
  out.push({ id: "L0-F8 (the points a conversation starts from)", fixed: !starts, saw: starts ?? "each point of the walks is in the set computed from the contract" });
  out.push({ id: "L0-F8 (the bound of a side)", fixed: !many, saw: many ?? "with 8 kinds of message, at most a configuration per state and place in the log, taken or rejected" });
  out.push({ id: "L0-F8 (a conversation opened by a message that crossed the last one's end)", fixed: !end, saw: end ?? "B is taken while More is in flight, and does not settle it" });
  const wire = await closedOverHttp(tmp);
  out.push({ id: "L0-F8 (the same over HTTP)", fixed: !wire, saw: wire ?? "B gets 200 while the client holds its answer to More, which stays in flight" });
  const behind = await deferredBehind(tmp);
  out.push({ id: "L0-F8 (a deferred message over HTTP, and one behind it)", fixed: !behind, saw: behind ?? "B, deferred more often than the client's tries, is sent until it is taken, C after it, and More reaches the client" });
  const turned = await turnedByPeer(tmp, Runtime), ahead = await farAhead(tmp, Runtime) ?? await farAhead(tmp, Runtime, 100) ?? await pastBound(tmp, Runtime);
  out.push({ id: "L0-F14 (a peer that passes a message without its move)", fixed: !turned, saw: turned ?? "past its max, for a date and after its own timeout: what it has not taken stays in flight" });
  const units = await unitsOwn(tmp, Runtime);
  out.push({ id: "L0-F16 (what a unit's own messages leave does not defer it)", fixed: !units, saw: units ?? "a unit is taken whatever its own messages send, and the next message waits past the bound" });
  out.push({ id: "L0-F9, L0-F12 (past the bound of the messages in flight)", fixed: !ahead, saw: ahead ?? "the peer's message waits with a notice, nothing is changed, and it is taken once some settled; one that settles them is taken" });
  const timed = await timedOut(tmp, Runtime);
  out.push({ id: "L0-F17 (after a contract timeout of the component)", fixed: !timed, saw: timed ?? "a late reply is stale in the exchange that the handler opens, and a side stored before goes on as a new one" });
  const kept = await storedSides(tmp, Runtime) ?? await storedWidest(tmp, Runtime) ?? await storedPoints(tmp, Runtime);
  out.push({ id: "L0-F14, L0-F17 (a side that an older version stored)", fixed: !kept, saw: kept ?? "it is widened once, however it is read, and marked, and exact again where no messages cross; one of these rules is read as it is" });
  const fresh = await newJob(tmp, Runtime);
  out.push({ id: "L0-F20 (a new message of a broker)", fixed: !fresh, saw: fresh ?? "it settles the first answer to the one before, and a redelivery settles none" });
  const late = await comesLate(tmp, Runtime);
  out.push({ id: "L0-F19 (a message given up within a `loss` budget comes later)", fixed: !late, saw: late ?? "it settles nothing that the peer may not have, a side stored before too; where nothing is given up, 16 rounds with a late transport have their room" });
  const given = await givenUp(tmp, Runtime);
  const room = await roomLeft(tmp, Runtime) ?? await roomLater(tmp, Runtime) ?? await nestedRoom(tmp, Runtime), entries = await entriesHeld(tmp, Runtime);
  out.push({ id: "L0-F9 (the room of the queue)", fixed: !room, saw: room ?? "past what the followed run that passed the fewest has taken, a send is queue_full, by a timer too; a timeout's own queue starts empty" });
  const shown = await roomShown(tmp, Runtime) ?? await roomStarts(tmp, Runtime) ?? await roomWork(tmp, Runtime) ?? await roomOfTwo(tmp, Runtime) ?? await sentAgain(tmp) ?? await sentEarly(tmp) ?? await sameRequest(tmp);
  out.push({ id: "L0-F23 (the room of a queue out of order)", fixed: !shown, saw: shown ?? "a message that the peer sends only after it took what was sent shows its room, with no settlement; one that may have crossed it shows none, and the send is queue_full" });
  out.push({ id: "L0-F13 (the bound of the conversations held)", fixed: !entries, saw: entries ?? "at the provides end alone, for an opening alone: 200 are taken at the requires end, and a message that opens nothing is rejected; the host is told of those the component opens too" });
  out.push({ id: "L0-F11 (a client that gives a deferred message up)", fixed: !given, saw: given ?? "its next message implies no receipt that it does not owe, and the retries write once" });
  out.push({ id: "L0-F8 (a timeline value outside its window)", fixed: !line, saw: line ?? "Again is taken with Expired in flight, and does not settle it" });
  out.push({ id: "L0-F8 (rejected messages for ever)", fixed: !flood, saw: flood ?? "the client's side is as large after 200 as after 6, a configuration per state" });
  return out;
}

if (argv.includes("--findings")) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-l0-"));
  let bad = 0;
  try {
    for (const f of await findings(tmp)) { if (!f.fixed) bad++; console.log(`  ${f.fixed ? "fixed  " : "PRESENT"} ${f.id}: ${f.saw}`); }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(bad ? `\n${bad} finding(s) present again` : "\nevery finding is fixed: the runtime does what the model does");
  process.exit(bad ? 1 : 0);
}

/** Plays the runs of a pair on the model and on the runtime `R`; null for a generated program that the checker would refuse. */
/** the runs of a pair, which are the model's: the same for every mutation of the runtime */
const played = new Map<string, ReturnType<typeof everyRun>>();
async function playPair(e: Source, pair: Pair, tmp: string, R: typeof Runtime) {
  const generated = await loadGenerated(pair, tmp, e.name);
  // the model: the step function with the checker's options; its `new` values recorded for the runtime
  const impl = new DslComponent(pair.component, pair.service);
  const made: Value[] = [];
  const watched = Object.create(impl) as DslComponent;
  watched.run = (vars, port, msg, args, choose, ctx) => impl.run(vars, port, msg, args, choose, ctx?.fresh ? { ...ctx, fresh: (t: string) => { const v = ctx.fresh!(t); made.push(v); return v; } } : ctx);
  const sem = VIZ_RUN ? new Semantics(pair.service, watched, { ...semantics(pair, watched).opts, keepMemo: true }) : semantics(pair, watched);
  const t = played.get(e.name) ?? (e.script ? { traces: e.script.map((acts, k) => ({ target: `run ${k + 1}`, steps: acts.map((act) => ({ act, externals: [] })) })), states: 0, complete: true }
    : e.walks ? walks(e, pair) : e.every ? everyRun(pair, e.every) : traces(pair, MAX_STATES));
  if (argv.includes("--mutations")) played.set(e.name, t);
  if (!t) { if (!e.name.startsWith("generated/")) throw new Error(`${e.name}: a step is refused with a violation`); return null; }
  const stats: Stats = { units: 0, mixed: 0, rejected: 0, compared: 0, withG: 0, peers: 0, calls: 0, deferred: 0, waits: 0, ignored: 0, ended: 0, came: 0 };
  let bad = 0, first = "";
  let n = 0;
  for (const tr of t.traces) {
    const d = await play(pair, sem, made, tr, (o) => new R(generated, o), `l0-${++n}`, stats);
    if (d) { bad++; first ||= `"${tr.target}": ${d}`; if (process.env.L0_DEBUG) console.log(d, JSON.stringify(tr.steps.map((x) => x.act))); }
  }
  if (stats.waits && !narrow) { bad++; first ||= `${stats.waits} run(s) end on a deferral that waits for a settlement, and none should`; }
  return { t, stats, bad, first };
}

/** L0-F8 for a timeline value outside its window when it arrives. Its peer may have sent it before
 *  the counter moved on, and goes on from there: Again implies no receipt of Expired. */
async function rejectedLine(tmp: string, R: typeof Runtime): Promise<string | null> {
  const pair = load(`type H = timeline\n${crossed({ ask: "message Ask(h: H[0..1])" })}`, CROSSED_COMP.replace("cli?Ask", "cli?Ask(h)"));
  let h = 5;
  const rt = new R(await loadGenerated(pair, tmp, "line"), { output: () => {}, counters: { H: () => h } });
  const say = (port: string, msg: string, id: string, values: Value[] = []) => rt.receive("e", port, msg, values, { id }).outcome;
  const got = [say("cli", "Open", "o"), say("adm", "Stop", "s")];
  h = 9;
  got.push(say("cli", "Ask", "k", [5]), say("cli", "Again", "g"));
  const held = rt.snapshot("e").in_flight.cli ?? [];
  // (the runtime follows no run that sends Ask, though the model has one, where Ask arrives late: Again is taken as the run that took Expired
  // sends it, and Expired is not settled, since the client may have sent it after Ask)
  return got.join() === "received,received,rejected,received" && held.length === 1 ? null : `${got.join()}, ${held.length} in flight`;
}

/** L0-F14: the peer settles a message of the component that it did not take, and goes on from where it was, or it ended the
 *  conversation by a timeout of its own. The runtime then settles nothing that the peer has not taken. Each case: the
 *  contract; the messages the component sends, one step each; what its peer settled of them; what the peer sends then; the
 *  message that must stay in flight (none: all is settled, which a side at its `bound` need not tell). */
async function turnedByPeer(tmp: string, R: typeof Runtime, bound = false): Promise<string | null> {
  const day = "type Day = date 1d in @2027-01-01 .. @2028-01-01 zone +00:00", drops = "I ! X -> S1  S1 ? M -> S2  S2 ? V -> S3  S3 ? Z -> U  U ? K -> U2  U2 ! N -> E  S1 ? Z -> T  T ! N -> E  S1 after 5ms ? Late -> E";
  const opening = "I ? Op -> S1  S1 ? W -> R  R ? V -> R2  R2 ! N -> E  I ? W -> Q  Q ! N -> E";
  // (`per`: an instance per key, whose port is the one it provides: the contract from the other end)
  const cases: { name: string; from: string; sends: string[]; protocol: string; steps: string; stays?: string; per?: true }[] = [
    // the peer, at its own max, refuses Op, and takes W, which opens for it
    { name: "an opening refused past the peer's max", from: "", sends: ["Op", "W", "V"], steps: "Op W V settle:Op settle:W ?N", stays: "V", protocol: opening },
    { name: "the same, an instance per key", from: "", sends: ["Op", "W", "V"], steps: "Op W V settle:Op settle:W ?N", stays: "V", protocol: opening, per: true },
    // Op's date is outside the window of the peer's contract
    { name: "a message outside the window of its date", from: day, sends: ["Op(d: Day)", "W", "V"], steps: "?Go Op W V settle:Op settle:W ?N", stays: "V",
      protocol: "I0 ! Go -> I  I ? Op -> S1  S1 ? W -> R  R ? V -> R2  R2 ! N -> E  I ? W -> Q  Q ! N -> E" },
    // L0-F16: a peer turns no message away for another one of its unit: it took X, so it has taken V too
    { name: "messages that the peer has no reason to turn away", from: "", sends: ["X", "W", "V"], steps: "?Go X W V settle:X settle:W ?N",
      protocol: "I0 ! Go -> I  I ? X -> S1  S1 ? W -> R  R ? V -> R2  R2 ! N -> E  I ? W -> Q  Q ! N -> E" },
    // the peer's timeout ended the conversation while M was on its way, and it opened the key again
    { name: "a conversation that the peer's timeout ended", from: "", sends: ["M"], steps: "?X M ?X", stays: "M", protocol: "I ! X -> S1  S1 ? M -> E  S1 after 5ms ? Late -> E" },
    // the same, and the peer drops what was still on its way in the conversation that ended
    { name: "what a peer drops after its timeout", from: "", sends: ["M", "V", "Z", "K"], steps: "?X !X M V settle:M settle:V Z K settle:Z ?N", stays: "K", protocol: drops },
  ];
  for (const [n, c] of cases.entries()) {
    const names = c.sends.map((x) => x.split("(")[0]), field = (x: string) => (x.includes("(") ? `(${x.split("(")[1]}` : ""), its = ["Go", "X", "N"].filter((m) => c.protocol.includes(`! ${m} `)), first = c.protocol.split(" ")[0], timed = c.protocol.includes("after");
    const pair = load(`type K = opaque\n${c.from}
contract Adm { ${c.per ? "key k: K  " : ""}${c.sends.map((x, j) => (c.per ? `message T${names[j]}` : `message T${names[j]}(k: K${field(x) ? ", d: Day" : ""})`)).join("  ")}  queue 1  protocol { initial J ${names.map((m) => ` J ? T${m} -> J`).join("")} } }
contract Cli { key k: K  ${[...its, ...c.sends].map((m) => `message ${m}`).join("  ")}${timed ? "  message Late" : ""}  queue 4  protocol { initial ${first}  ${c.per ? c.protocol.replace(/[!?]/g, (x) => (x === "!" ? "?" : "!")) : c.protocol} } }
service S { ${c.per ? "provides cli: Cli" : "requires cli: Cli max 1"}  provides adm: Adm${timed ? "  time { timer lag 1ms }" : ""} }`, `component C for S${c.per ? " per k: K" : ""} {
${c.sends.map((x, j) => (c.per ? `  on adm?T${names[j]} { send cli!${names[j]} }` : `  on adm?T${names[j]}(k${field(x) ? ", d" : ""}) { send cli[k]!${names[j]}${field(x) ? "(d)" : ""} }`)).join("\n")}
${its.map((m) => `  on cli${c.per ? "" : "[k]"}?${m} { }`).join("\n")} }`);
    const sent: Outbound[] = [], rt = new R(await loadGenerated(pair, tmp, `turned-${n}`), { output: (o) => { sent.push(o); }, clock: () => Date.UTC(2027, 1, 1), ...(c.per ? { instanceKey: () => "#a" } : {}) });
    let k = 0;
    for (const step of c.steps.split(" ")) {
      const m = step.replace(/^[?!]/, "");
      if (step.startsWith("settle:")) { rt.settle("e", "cli", sent.find((o) => o.msg === step.slice(7))!.id); continue; }
      const d = /^[?!]/.test(step) ? rt.receive("e", "cli", m, [], { ...(c.per ? {} : { key: "#a" }), id: `p${++k}` }) : rt.receive("e", "adm", `T${m}`, c.per ? [] : ["#a", ...(field(c.sends[names.indexOf(m)]) ? ["2027-02-01"] : [])], { id: `t${++k}` });
      if (d.outcome !== (step[0] === "!" ? "rejected" : "received")) return `${c.name}: ${step} is ${d.outcome}${d.violation ? ` (${d.violation.kind})` : ""}`;
    }
    const held = (rt.snapshot("e").in_flight[c.per ? "cli" : "cli[#a]"] ?? []).map((id) => sent.find((o) => o.id === id)!.msg);
    if (c.stays === undefined) { if (held.length && !bound) return `${c.name}: ${held.join()} is in flight, and the peer has taken it`; continue; }
    if (!held.includes(c.stays)) return `${c.name}: ${c.stays} is settled, and the peer has not taken it (in flight: ${held.join() || "nothing"})`;
  }
  return null;
}

/** the program of `farAhead`, with that `queue`: its service and its component */
function far(queue = 2): readonly [string, string] {
  return [`type K = opaque
contract Cli { key k: K  message H  message P  message R  message Late  queue ${queue}
  protocol { initial I  I ! H -> T  T after 5ms ? Late -> E
    I ! P -> U1  U1 ! P -> U2  U2 ? R -> U0  U0 ! P -> U1
    T ! P -> V0  V0 ? R -> V1  V1 ? R -> V2  V2 ! P -> V0 } }
service S { requires cli: Cli max 1  time { timer lag 1ms } }`, `component C for S {
  on cli[k]?H { }
  on cli[k]?P { send cli[k]!R  send cli[k]!R }
}`];
}
/** L0-F9, L0-F12, the bound of rule 3 (durable-l0.md 6.7): where the peer's timeout may have ended the conversation, two
 *  loops of the contract explain what it sends (L0-F15), and in one of them it has not taken what the component sent. The
 *  component goes on past `queue`, as the run that took its messages does. Past `queue` and 64 more in flight the peer's
 *  message waits: nothing is changed, the host has a notice that names no key, and the message is taken once some settled. */
async function farAhead(tmp: string, R: typeof Runtime, queue = 2): Promise<string | null> {
  const bound = queue + Math.max(queue, 64);
  const ids: string[] = [], told: string[] = [];
  const rt = new R(await loadGenerated(load(...far(queue)), tmp, `far-ahead-${queue}`), { output: (o) => { ids.push(o.id); }, onNotice: (x) => { told.push(x); } });
  const flight = () => rt.snapshot("e").in_flight["cli[#a]"] ?? [];
  const say = (m: string, id: string) => { const d = rt.receive("e", "cli", m, [], { key: "#a", id }); return `${d.outcome}${d.violation ? ` (${d.violation.kind})` : ""}`; };
  if (say("H", "h") !== "received") return "H is not received";
  let n = 0, got = "";
  while (n < 200 && (got = say("P", `p${n}`)) === "received") n++;
  if (got !== "deferred") return `after ${n} P, with ${flight().length} in flight, the next is ${got}, and not deferred`;
  const held = flight().length, before = JSON.stringify(rt.snapshot("e"));
  if (held <= bound || held > bound + 2) return `P waits with ${held} messages in flight, and the bound is ${bound}`;
  if (say("P", `p${n}`) !== "deferred" || say("P", `p${n}`) !== "deferred" || JSON.stringify(rt.snapshot("e")) !== before) return "a message that waits changes something";
  if (told.length !== 2 || told.some((x) => !x.includes("port 'cli'") || x.includes("#a"))) return `the notices of 3 messages held back: ${told.join(" | ") || "none"}`;
  for (const id of flight().slice(0, 4)) rt.settle("e", "cli", id);
  got = say("P", `p${n}`);
  return got === "received" ? null : `P is ${got} once 4 messages settled`;
}

/** L0-F16 (durable-l0.md 6.7, "A unit"): what the messages of a unit send, and the conversations they leave, are settled
 *  only once the unit is committed, so they never hold back a message of it: a unit that sends more than rule 3 allows in
 *  flight, or leaves more conversations than rule 4 allows, is taken. What comes after it waits. The host has the notice of
 *  the conversations all the same, as soon as the port holds that many, whatever left them. */
async function unitsOwn(tmp: string, R: typeof Runtime): Promise<string | null> {
  const told: string[] = [];
  const ahead = new R(await loadGenerated(load(...far()), tmp, "units-far"), { output: () => {} });
  const gone = new R(await loadGenerated(load(`type K = opaque
contract Cli { key k: K  message A  message X  queue 2  protocol { initial I  I ? A -> E  I ! X -> E } }
service S { provides cli: Cli max 2 }`, "component C for S { on cli[k]?A { send cli[new]!X } }"), tmp, "units-entries"), { output: () => {}, onNotice: (x) => { told.push(x); } });
  for (const [what, rt, m, first, count] of [["messages in flight", ahead, "P", "H", 60], ["conversations", gone, "A", "", 80]] as const) {
    const say = (msg: string, id: string, unit?: true) => rt.receive("e", "cli", msg, [], { key: "#a", id, ...(unit ? { unit } : {}) }).outcome;
    if (first && say(first, "h") !== "received") return `${what}: ${first} is not received`;
    for (let n = 0; n < count; n++) {
      const got = say(m, `u${n}`, true);
      if (got !== "received") return `${what}: message ${n + 1} of a unit is ${got}, for what the unit itself left`;
    }
    if (rt === gone && (!told[0]?.includes("port 'cli' has 68 conversations") || told[0].includes("#"))) return `after a unit that left ${count} conversations, the notices are ${told.join(" | ") || "none"}`;
    delete instOf(rt, "e")!.unit;
    const next = [say(m, "n", true), say(m, "n")];
    if (next.join() !== "deferred,deferred") return `${what}: after that unit, the next message is ${next.join()}, and not deferred`;
  }
  return null;
}

/** The same bound where the message settles what is in flight, which is set aside: Q, which only a peer that took every R
 *  sends, is taken with more in flight than the bound. Where the peer may come to its contract timeout after a Q, which the
 *  timeout then discards and which comes later (L0-F18), Q shows nothing: it waits, and is taken once they settle. And an opening refused at `max` on such a queue waits, as one that is
 *  taken does. */
async function pastBound(tmp: string, R: typeof Runtime): Promise<string | null> {
  const loops = (dir: "?" | "!", more: string) => { const its = dir, mine = dir === "!" ? "?" : "!"; return `protocol { initial I  I ${its} H -> T  T after 5ms ${mine} Late -> E
    I ${its} P -> U1  U1 ${its} P -> U2  U2 ${mine} R -> U0  U0 ${its} P -> U1
    T ${its} P -> V0  V0 ${mine} R -> V1  V1 ${mine} R -> V2  V2 ${its} P -> V0  ${more} }`; };
  const make = async (svc: string, on: string, name: string) => new R(await loadGenerated(load(`type K = opaque\n${svc}  time { timer lag 1ms } }`, `component C for S { on cli[k]?H { }  on cli[k]?P { send cli[k]!R  send cli[k]!R }  ${on} }`), tmp, name), { output: () => {} });
  const say = (rt: Runtime, m: string, key: string, id: string) => { const d = rt.receive("e", "cli", m, [], { key, id }); return `${d.outcome}${d.reason ? `/${d.reason}` : ""}${d.violation ? ` ${d.violation.kind}` : ""}`; };
  const flight = (rt: Runtime) => (rt.snapshot("e").in_flight["cli[#a]"] ?? []).length;
  for (const late of [false, true]) {
    const all = await make(`contract Cli { key k: K  message H  message P  message R  message Late  message Q  queue 2  ${loops("!", late ? "V2 ! Q -> E" : "V2 ! Q -> W  W ? R -> W")} }
service S { requires cli: Cli max 1`, "on cli[k]?Q { }", `past-taken-${late}`);
    say(all, "H", "#a", "h");
    let n = 0;
    while (n < 120 && say(all, "P", "#a", `p${n}`) === "received") n++;
    const held = flight(all), q = say(all, "Q", "#a", "q"), after = flight(all);
    if (held <= 66 || q !== (late ? "deferred/receipt" : "received") || after !== (late ? held : 0)) return `with ${held} in flight, Q, which ${late ? "may be an old one" : "settles them all"}, is ${q}, and ${after} are left`;
    if (!late) continue;
    for (const id of all.snapshot("e").in_flight["cli[#a]"]!) all.settle("e", "cli", id);
    const again = say(all, "Q", "#a", "q");
    if (again !== "received") return `Q, once all are settled, is ${again}`;
  }
  const full = await make(`contract Cli { key k: K  message H  message P  message R  message Late  message Z  queue 2  ${loops("?", "V2 ? Z -> X  X ! R -> E  U0 ? Z -> X  U1 ? Z -> X  U2 ? Z -> X")} }
service S { provides cli: Cli max 1`, "on cli[k]?Z { send cli[k]!R }", "past-refused");
  say(full, "H", "#a", "h");
  for (let k = 0; k < 33; k++) say(full, "P", "#a", `p${k}`);
  const z = say(full, "Z", "#a", "z"), b = say(full, "H", "#b", "hb"), again = say(full, "H", "#a", "h2");
  return z === "received" && b === "received" && flight(full) === 67 && again === "deferred/receipt" ? null : `Z is ${z} (${flight(full)} in flight), the opening on #b ${b}, and the next one on #a, past max and past the bound, ${again}, and not deferred/receipt`;
}

/** Rule 2 is the step's own: an external that delivers to another entity runs a step within this one, whose room is its own,
 *  and P's handler has the room of rule 2 after it (CX1 with `queue 1`). */
async function nestedRoom(tmp: string, R: typeof Runtime): Promise<string | null> {
  const pair = load(cx1(1).replace("requires be: Back", "requires be: Back  external ok(): bool"), CX1_COMP.replace("on be?P { send be!C }", "on be?P { if ok() { send be!C } }")), out: Outbound[] = [];
  const rt: Runtime = new R(await loadGenerated(pair, tmp, "nested"), { output: (o) => { out.push(o); }, externals: { ok: () => { rt.receive("other", "cli", "Go", [], { id: "x" }); return true; } } });
  const say = (port: string, m: string) => { const d = rt.receive("e", port, m, [], { id: m }); return `${d.outcome}${d.violation ? ` ${d.violation.kind}` : ""}`; };
  const got = [say("cli", "Go")];
  rt.settle("e", "be", out[0].id);
  got.push(say("be", "M"), say("be", "N"), say("be", "P"));
  return got.join() === "received,received,received,received" ? null : `Go, M, N and P, whose external delivers to another entity: ${got.join()}`;
}

type Stored = NonNullable<ReturnType<Runtime["exportInstance"]>>;
/** The instance `d` as a version without the mark of the sides stores it, with the sides `peer` that it made: it makes the
 *  instance anew from the fields that it knows, and a side from all the fields of the one before (durable-l0.md 6.7). */
function olderWriter(d: Stored, peer: Stored["peer"]): Stored { const { sides: _mark, ...known } = d; return { ...known, peer }; }

/** 6.7, "Stores and versions": the mark of the rules that made the sides. The peer refused Op past its own `max` and took W,
 *  which opened for it, and then sent M: a version before rule 5 kept its place after Op and W alone, and took what the peer
 *  sends next for a receipt of V. Such a side is widened as it is read, by each way that an instance is made from data, and
 *  marked from then on; one of these rules is never changed by being read; and an instance without a side has no mark
 *  (`bound`: sides bounded at once need not infer the receipt that shows a side read as it is). */
async function storedSides(tmp: string, R: typeof Runtime, bound = false): Promise<string | null> {
  const g = await loadGenerated(load(`type K = opaque
contract Adm { message Go(k: K)  queue 1  protocol { initial I  I ? Go -> I } }
contract Cli { key k: K  message Op  message W  message V  message M  message N  queue 3
  protocol { initial I  I ? Op -> S  S ? W -> R  R ! M -> RM  RM ? V -> R2  R2 ! N -> E  I ? W -> Q  Q ! M -> QM  QM ! N -> E } }
service S { requires cli: Cli max 1  provides adm: Adm }`, `component C for S { var n: int[0..1] = 0
  on adm?Go(k) { if n == 0 { n = 1  send cli[k]!Op  send cli[k]!W } }  on cli[k]?M { send cli[k]!V }  on cli[k]?N { } }`), tmp, "stored-sides");
  const make = () => {
    const sent: Outbound[] = [], rt = new R(g, { output: (o) => { sent.push(o); } });
    const say = (port: string, m: string) => { const d = rt.receive("e", port, m, port === "adm" ? ["#a"] : [], { id: m, ...(port === "cli" ? { key: "#a" } : {}) }); return `${d.outcome}${d.violation ? ` ${d.violation.kind}` : ""}`; };
    return { rt, sent, say };
  };
  const h = make();
  if (h.rt.importInstance("e", null), h.say("adm", "Go") !== "received") return "Go is not taken";
  for (const o of [...h.sent]) h.rt.settle("e", "cli", o.id);
  if (h.say("cli", "M") !== "received") return "M is not taken";
  const now = h.rt.exportInstance("e")!, its = (d: Stored) => d.peer.find(([, x]) => x.log.length)!, [qk, side] = its(now), V = h.sent.at(-1)!.id;
  if (typeof now.sides !== "number") return "an instance with a side has no mark";
  const cfg = side.cfg.filter((c) => c.e === "RM");
  if (!cfg.length || cfg.length === side.cfg.length) return `the peer is at ${side.cfg.map((c) => c.e).join()}, which a version before rule 5 has too`;
  const old = olderWriter(now, now.peer.map(([k, x]) => [k, k === qk ? { ...x, cfg } : x]));
  /** whether V is in flight after N, from the instance `d` */
  const after = (d: Stored) => { const x = make(); x.rt.importInstance("e", d); const got = x.say("cli", "N"); return got !== "received" ? `N is ${got}` : Object.values(x.rt.snapshot("e").in_flight).flat().includes(V) ? "in flight" : "settled"; };
  // (settled: it is read as it is, which shows also what the widening is for)
  const cases: [string, Stored, string][] = [["these rules", now, "in flight"], ["these rules, whose peer is after Op and W alone", { ...old, sides: now.sides }, "settled"],
    ["an older version", old, "in flight"], ["other rules, with a higher number", { ...old, sides: now.sides + 1 }, "in flight"], ["other rules, with a lower number", { ...old, sides: now.sides - 2 }, "in flight"],
    ["the number before, whose rules are these where no port has a broker", { ...old, sides: now.sides - 1 }, "settled"]];
  for (const [what, d, want] of cases) { if (bound && want === "settled") continue; const is = after(d); if (is !== want) return `a side of ${what}: after N the message V is ${is}, and not ${want}`; }
  // by each way: read and exported, a unit turned away (N, and its own port then has the peer at both places), and retention by age
  const by: [string, (d: Stored) => Stored][] = [["read and stored", (d) => { h.rt.importInstance("e", d); return h.rt.exportInstance("e")!; }],
    ["with a unit turned away", (d) => { h.rt.importInstance("e", d); return h.rt.turnedAway("e", d, "cli", "#a", [{ msg: "N", id: "n" }])!; }], ["with records dropped by age", (d) => h.rt.ageOut(d, 0, [])]];
  for (const [what, f] of by) {
    const d = f(old), at = its(d)[1].cfg;
    if (d.sides !== now.sides || !at.some((c) => c.e === "QM" || c.e === "E" && !c.p.length)) return `an older side ${what} has the mark ${d.sides}, and the peer at ${at.map((c) => `${c.e} after ${c.p.length}`).join()}`;
  }
  if (JSON.stringify(by[0][1](now)) !== JSON.stringify(now) || JSON.stringify(by[2][1](now)) !== JSON.stringify(now)) return "an instance of these rules is changed by being read";
  // no side, no mark: what is stored of a program without conversations and queues is as it was
  h.rt.importInstance("e", { ...now, peer: [], sides: undefined });
  if ("sides" in h.rt.exportInstance("e")!) return "an instance with no side has a mark";
  return await storedCounts(tmp, R) ?? await storedPlain(tmp, R) ?? await storedBroker(tmp, R) ?? await storedCrossed(tmp, R) ?? (bound ? null : await storedRounds(tmp, R));
}
/** The number before the last, on a program with a broker's port: its rules lack places of the broker (f9-redelivery-proof.md, 9.4), so its sides are widened. Here the side has
 *  only the place of a broker that passed the first Nack before it sent the job again */
async function storedBroker(tmp: string, R: typeof Runtime): Promise<string | null> {
  const rt = new R(await loadGenerated(load(`type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 3  protocol { initial J  J ? Job -> W  W ! Ack -> D  W ! Nack -> J } }
service S { provides jobs: Deliver max 1  faults { redeliver on jobs } }`, "component C for S { on jobs[m]?Job { send jobs[m]!Nack } }"), tmp, "stored-broker"), { output: () => {} });
  const say = (n: number) => rt.receive("e", "jobs", "Job", [], { id: "j", key: "#a", delivery: n }).outcome;
  if (say(1) !== "received" || say(2) !== "received") return "the job is not taken twice";
  const now = rt.exportInstance("e")!, first = now.peer[0][1].log[0]?.n, peer = now.peer.map(([k, x]) => [k, { ...x, cfg: x.cfg.filter((c) => c.p.includes(first)) }] as Stored["peer"][number]);
  const { broker: _ledger, ...before } = now;
  // (with every side bounded at once the two places are one that has both answers still to come, so no side has only the later place: the side as it is keeps them all)
  if (narrow ? now.peer[0][1].cfg.length !== 1 || now.peer[0][1].w === undefined : !peer[0][1].cfg.length || peer[0][1].cfg.length === now.peer[0][1].cfg.length) return `the broker is not at ${narrow ? "one place for all" : "two places"}`;
  for (const [what, d, want] of narrow ? [["these rules, bounded", now, 3], ["the rules before, bounded", { ...now, sides: now.sides! - 1 }, 3], ["the rules before, bounded, with no ledger", { ...before, sides: now.sides! - 1 }, 3]] as [string, Stored, number][] : [["these rules", now, 3], ["these rules, whose broker passed the first Nack", { ...now, peer }, 2], ["the rules before", { ...now, peer, sides: now.sides! - 1 }, 3],
    ["the rules before, with no ledger", { ...before, peer, sides: now.sides! - 1 }, 3], ["the first ones that had a ledger", { ...now, peer, sides: now.sides! - 2 }, 3]] as [string, Stored, number][]) {
    rt.importInstance("e", d);
    const got = say(3), left = rt.snapshot("e").in_flight["jobs[#a]"]?.length;
    if (got !== "received" || left !== want) return `a broker's side of ${what}: the job is ${got}, and ${left} answers are in flight, not ${want}`;
  }
  return null;
}
/** The rules number 2 wrote n messages of a kind as n entries, which these would read as one: the peer, which can send N after the first of
 *  two A, would have taken both. */
async function storedCounts(tmp: string, R: typeof Runtime): Promise<string | null> {
  const rt = new R(await loadGenerated(load(`contract Cli { message M  message N  message A  order none  queue 2  protocol { initial I  I ? M -> P  P ! A -> Q  Q ! A -> S  Q ? N -> T  S ? N -> T  T ? N -> T } }
service S { provides cli: Cli }`, "component C for S { on cli?M { send cli!A  send cli!A }  on cli?N { } }"), tmp, "stored-counts"), { output: () => {} });
  if (rt.receive("e", "cli", "M", [], { id: "m" }).outcome !== "received") return "M is not taken";
  const now = rt.exportInstance("e")!, two = "\u00052\u0005A", apart = (l: string[]) => l.flatMap((x) => (x === two ? ["\u0005A", "\u0005A"] : [x]));
  if (!now.peer.some(([, x]) => x.cfg.some((c) => c.f.includes(two)))) return "no configuration has two A to take";
  const before = now.peer.map(([k, x]) => [k, { ...x, cfg: x.cfg.map((c) => ({ ...c, f: apart(c.f), u: apart(c.u) })) }] as (typeof now.peer)[number]);
  for (const [what, d, want] of [["these rules", now, 2], ["the rules number 2", { ...now, peer: before, sides: now.sides! - 2 }, 2], ["the rules number 2, read as these", { ...now, peer: before }, 0]] as [string, Stored, number][]) {
    rt.importInstance("e", d);
    const got = rt.receive("e", "cli", "N", [], { id: "n" }).outcome, left = rt.snapshot("e").in_flight.cli?.length ?? 0;
    if (got !== "received" || left !== want) return `two A in flight, and a side of ${what}: N is ${got}, and ${left} stay in flight, not ${want}`;
  }
  return null;
}
/** The same out of order, with nothing in flight as the side is read: the peer sent A and then B, and B came first. The component's
 *  state does not say that A is still on its way, so A, once it comes, is no word that the peer took the X sent meanwhile. */
async function storedCrossed(tmp: string, R: typeof Runtime): Promise<string | null> {
  for (const [k, [none, fault]] of [["order none", ""], ["", "faults { reorder 1 on cli }"]].entries()) {
    const rt = new R(await loadGenerated(load(`contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }
contract Cli { message A  message B  message X  ${none}  queue 2  protocol { initial I  I ? A -> S  I ? B -> T  S ? B -> T  T ! X -> I } }
service S { provides cli: Cli  provides adm: Adm  ${fault} }`, "component C for S { on cli?A { }  on cli?B { }  on adm?Go { send cli!X } }"), tmp, `stored-crossed-${k}`), { output: () => {} });
    const say = (port: string, m: string) => rt.receive("e", port, m, [], { id: m }).outcome, b = say("cli", "B"), d = rt.exportInstance("e")!;
    rt.importInstance("e", olderWriter(d, d.peer));
    const got = [b, say("adm", "Go"), say("cli", "A")].join(), left = rt.snapshot("e").in_flight.cli?.length ?? 0;
    if (got !== "received,received,received" || left !== 1) return `an older side out of order (${none || fault}): B, Go and the A sent before B are ${got}, with ${left} messages in flight, and the X of Go is not taken`;
  }
  return null;
}
/** The same on a port without conversations: the followed run of a widened side is where the component is, so an answer of the
 *  peer that comes before the settlement of what it took leaves room for the component's own. */
async function storedPlain(tmp: string, R: typeof Runtime): Promise<string | null> {
  // (with a message that may cross the answer the side is a widened one, and exact without)
  for (const cross of [false, true]) {
    const g = await loadGenerated(load(`contract Cli { message Go  queue 1  protocol { initial I  I ? Go -> I } }
contract Back { message A  message P  message B  message Q  ${cross ? "message X  " : ""}queue 1  protocol { initial I  I ? A -> S  S ! P -> T  T ? B -> U  U ! Q -> I${cross ? "  S ? X -> I" : ""} } }
service S { provides cli: Cli  requires be: Back }`, "component C for S { var n: int[0..1] = 0  on cli?Go { if n == 0 { n = 1  send be!A } }  on be?P { send be!B }  on be?Q { } }"), tmp, `stored-plain${cross ? "-cross" : ""}`);
    const rt = new R(g, { output: () => {} }), say = (port: string, m: string) => { const d = rt.receive("e", port, m, [], { id: m }); return `${d.outcome}${d.violation ? ` ${d.violation.kind}` : ""}`; };
    const go = say("cli", "Go"), d = rt.exportInstance("e")!;
    rt.importInstance("e", olderWriter(d, d.peer));
    const got = [go, say("be", "P"), say("be", "Q")].join();
    if (got !== "received,received,received") return `an older side of a port without conversations: Go, P and Q are ${got}`;
  }
  return null;
}

/** 6.7, "Where the peer is known again": on a store that a version before wrote, with nothing in flight, the peer's answers
 *  settle what they answer as on one of these rules, 200 rounds long, and the side is as small. Nothing does so where the
 *  two sides' messages may cross (`cancel`): there the side is as large as the text says, and no larger. */
async function storedRounds(tmp: string, R: typeof Runtime): Promise<string | null> {
  const play = async (cancel: boolean, older: boolean) => {
    const rt = new R(await loadGenerated(load(`contract Cli { message Go  queue 1  protocol { initial I  I ? Go -> I } }
contract Back { message A  message P  ${cancel ? "message X  " : ""}queue 1  protocol { initial I  I ? A -> S  S ! P -> I${cancel ? "  S ? X -> I" : ""} } }
service S { provides cli: Cli  requires be: Back }`, "component C for S { var busy: bool = false  on cli?Go { if not busy { busy = true  send be!A } }  on be?P { busy = false } }"), tmp, `stored-rounds${cancel ? "-cancel" : ""}`), { output: () => {} });
    const flight = () => rt.snapshot("e").in_flight.be ?? [];
    let held = 0;
    for (let n = 0; n <= 200; n++) {
      rt.receive("e", "cli", "Go", [], { id: `g${n}` });
      if (flight().length !== 1) return `A is not sent in round ${n}`;
      if (!n) rt.settle("e", "be", flight()[0]);
      const got = rt.receive("e", "be", "P", [], { id: `p${n}` }).outcome;
      if (got !== "received") return `P is ${got} in round ${n}`;
      if (!n && older) { const d = rt.exportInstance("e")!; rt.importInstance("e", olderWriter(d, d.peer)); }
      held += flight().length;
      for (const id of flight()) rt.settle("e", "be", id);
    }
    const side = rt.exportInstance("e")!.peer.find(([qk]) => qk.startsWith("1|"))![1];
    return `A waits for its settlement in ${held} rounds of 200, with ${side.log.length} messages in the log and ${side.cfg.length} configurations`;
  };
  const now = await play(false, false), old = await play(false, true), crossed = await play(true, true);
  if (now !== "A waits for its settlement in 0 rounds of 200, with 0 messages in the log and 1 configurations" || old !== now) return `a store of an older version, drained: ${old}; one of these rules: ${now}`;
  return crossed.startsWith("A waits for its settlement in 200 rounds of 200, with 64 messages in the log") ? null : `where a cancellation may cross the answer: ${crossed}`;
}

/** Where the pairs of the two sides' states do not say where the peer is, a side that an older version wrote is the widest one:
 *  a message may come twice, out of order or after its sender gave it up, or one that is on its way be counted nowhere. The same contract without that is
 *  exact again, and so it is not once the side does not hold just the messages in flight. */
async function storedWidest(tmp: string, R: typeof Runtime): Promise<string | null> {
  const loop = "I ? A -> S  S ! P -> I";
  const cases: [string, string, string, string, string][] = [["nothing", "key k: K", loop, "requires", ""], ["nothing, provided", "key k: K", loop, "provides", ""], ["a queue out of order", "key k: K  order none", loop, "requires", ""],
    ["a dup budget", "key k: K", loop, "requires", "faults { dup 1 on cli }"], ["a reorder budget", "key k: K", loop, "requires", "faults { reorder 1 on cli }"], ["a loss budget", "key k: K", loop, "requires", "faults { loss 1 on cli }"], ["a loss budget, provided", "key k: K", loop, "provides", "faults { loss 1 on cli }"], ["a broker", "key k: K", loop, "provides", "faults { redeliver on cli }"], ["dedup", "key k: K", loop, "provides", "dedup"],
    ["a contract timeout", "key k: K  message Late", `${loop}  S after 5ms ! Late -> E`, "requires", "time { timer lag 1ms }"], ["a contract timeout of the peer", "key k: K  message Late", `${loop}  S after 5ms ? Late -> E`, "requires", "time { timer lag 1ms }"], ["an exchange", "key exchange", "I ? A -> S  S ! P -> T  T ? A -> U  U ! P -> E", "requires", ""]];
  for (const [what, head, protocol, side, more] of cases) {
    const mine = side === "requires" ? ["A", "P"] : ["P", "A"], names = what === "a broker" ? { A: "Job", P: "Ack" } : { A: "A", P: "P" }, named = (x: string) => x.replace(/\bA\b/g, names.A).replace(/\bP\b/g, names.P);
    const keyed = !head.includes("exchange"), svc = `type K = opaque
contract Adm { message Go${keyed ? "(k: K)" : ""}  queue 1  protocol { initial I  I ? Go -> I } }
contract Cli { ${head}  message ${names.A}  message ${names.P}  queue 2  protocol { initial I  ${named(protocol)} } }
service S { ${side} cli: Cli${keyed ? " max 1" : ""}${more === "dedup" ? " dedup" : ""}  provides adm: Adm${more === "dedup" ? "" : `  ${more}`} }`;
    const at = keyed ? "[k]" : "", rt = new R(await loadGenerated(load(svc, `component C for S { on adm?Go${keyed ? "(k)" : ""} { ${side === "requires" ? `send cli${at}!${named(mine[0])}` : ""} }  on cli${at}?${named(mine[1])} { ${side === "provides" ? `send cli${at}!${named(mine[0])}` : ""} }${what === "a contract timeout" ? "  on cli[k]?Late { }" : ""} }`), tmp, `stored-widest-${what}`), { output: () => {} });
    const first = side === "requires" ? rt.receive("e", "adm", "Go", keyed ? ["#a"] : [], { id: "g" }) : rt.receive("e", "cli", named("A"), [], { id: "a", key: "#a" });
    const wide = (f: (d: Stored) => Stored) => { rt.importInstance("e", f(olderWriter(d, d.peer))); return rt.exportInstance("e")!.peer.find(([qk]) => qk.startsWith("0|"))![1].cfg.some((c) => c.f.length > 0); };
    const d = rt.exportInstance("e")!;
    if (first.outcome !== "received" || !d.peer.length) return `${what}: the first message is ${first.outcome}, and the instance has ${d.peer.length} sides`;
    if (wide((x) => x) === what.startsWith("nothing")) return `with ${what}, a side of an older version is ${what.startsWith("nothing") ? "the widest one" : "exact again"}`;
    if (what === "nothing" && !wide((x) => ({ ...x, peer: x.peer.map(([qk, y]) => [qk, { ...y, log: [] }] as [string, typeof y]) }))) return "a side that does not hold a message in flight is exact again";
  }
  return null;
}

/** The same set, over every small contract: three states and one message each way, and two states and two each way, on a port
 *  without conversations and on a keyed one, where a final state begins again. The two sides are written here apart from the
 *  runtime, each with what is on its way (two messages at most), and any message may be turned away or lost, which the
 *  component is told or not. At every point that they reach, a side is widened as an instance that an older version wrote
 *  is: its configurations hold the peer where it was after the last message that the component took. And it is the widest
 *  one just where the walk has messages of the two sides on their way at once. Then the runtime itself is played on some of
 *  them, with an older version writing the store in turn, and every message that leaves those in flight was taken or lost. */
async function storedPoints(tmp: string, R: typeof Runtime): Promise<string | null> {
  type Moves = (number | undefined)[][];
  interface World { m: number; e: number; held: number[]; y: number[]; x: [k: number, from: number][] }
  const its = ["P", "Q"], mine = ["A", "B"];
  const load2 = async (keyed: boolean) => await loadGenerated(load(`${keyed ? "type K = opaque\n" : ""}contract Ctl { ${mine.map((m) => `message Go${m}${keyed ? "(k: K)" : ""}`).join("  ")}  protocol { initial I  ${mine.map((m) => `I ? Go${m} -> I`).join("  ")} } }
contract Back { ${keyed ? "key k: K  " : ""}message A  message B  message P  message Q  queue 3  protocol { initial S0  S0 ? A -> S1  S0 ? B -> S2  S1 ! P -> S0  S2 ! Q -> S0 } }
service S { provides ctl: Ctl  requires be: Back${keyed ? " max 1" : ""} }`, `component C for S { ${mine.map((m) => `on ctl?Go${m}${keyed ? "(k)" : ""} { send be${keyed ? "[k]" : ""}!${m} }`).join("  ")}  ${its.map((m) => `on be${keyed ? "[k]" : ""}?${m} { }`).join("  ")} }`), tmp, `stored-points${keyed ? "-keyed" : ""}`);
  let narrow = 0, wide = 0, points = 0, walks = 0, receipts = 0;
  for (const keyed of [false, true]) {
    const g = await load2(keyed), qk = keyed ? '1|"#a"' : "1|", service = g.service as { ports: { contract: object }[] };
    // (`turns`: three states and two messages each way, where a state has the messages of one side only)
    for (const [states, kinds, turns] of [[3, 1, false], [2, 2, false], [3, 2, true]] as const) for (let code = 0, all = (turns ? 2 * (states + 1) ** kinds : (states + 1) ** (kinds * 2)) ** states; code < all; code++) {
      // moves[s][k]: where the state s goes by the message k, those of the component first
      const moves: Moves = [];
      let rest = code;
      const digit = (of: number) => { const d = rest % of; rest = Math.floor(rest / of); return d; };
      for (let s = 0; s < states; s++) {
        const side = turns ? digit(2) : -1;
        moves.push([...Array(kinds * 2).keys()].map((k) => { const t = side >= 0 && (k < kinds ? 0 : 1) !== side ? 0 : digit(states + 1); return t ? t - 1 : undefined; }));
      }
      // (one of each up to the names: the states are found in their order, all of them, and each message is sent somewhere)
      const found = [0];
      for (const s of found) for (const t of moves[s]) if (t !== undefined && !found.includes(t)) found.push(t);
      if (found.length !== states || found.some((s, k) => s !== k) || [...Array(kinds * 2).keys()].some((k) => moves.every((r) => r[k] === undefined))) continue;
      const ends = (s: number) => (keyed && s && moves[s].every((t) => t === undefined) ? 0 : s);
      const to = (s: number, k: number) => { const t = moves[s][k]; return t === undefined ? undefined : ends(t); };
      const names = [...mine.slice(0, kinds), ...its.slice(0, kinds)], port = service.ports[1];
      const trans = { $map: moves.map((r, s) => [`S${s}`, { $map: r.flatMap((t, k) => (t === undefined ? [] : [[`${k < kinds ? "?" : "!"}${names[k]}`, `S${t}`]])) }]) };
      const of = { ...g, service: { ...service, ports: [service.ports[0], { ...port, contract: { ...port.contract, trans } }] } }, sent: Outbound[] = [];
      const rt = new R(of, { output: (o) => { sent.push(o); } }), its_ = rt as unknown as { peerWiden(i: unknown): void; peerClosure(i: number, log: unknown, cfg: Conf[]): Conf[] };
      const text = () => moves.flatMap((r, s) => r.flatMap((t, k) => (t === undefined ? [] : [`S${s} ${k < kinds ? "?" : "!"} ${names[k]} -> S${t}`]))).join("  ");
      const holds = (side: { log: { n: number }[]; cfg: Conf[] }, e: number, passed: number[]) => its_.peerClosure(1, side.log, side.cfg).some((c) => c.e === `S${e}` && c.p.length === passed.length && passed.every((n) => c.p.includes(n)));
      const seen = new Set<string>(), todo: World[] = [{ m: 0, e: 0, held: [], y: [], x: [] }];
      let crossed = false, widest = 0, known = 0;
      // held: what the peer passed, and is not settled; y, x: on its way to the peer, and from it, there with the peer's state
      // before it sent it
      const add = (w: World) => { const k = JSON.stringify(w); if (!seen.has(k)) { seen.add(k); todo.push(w); } };
      add(todo.pop()!);
      for (const w of todo) {
        const { m, e, held, y, x } = w;
        if (x.length && y.length) crossed = true; // (nothing more is to be seen)
        const all = [...held, ...y], co = all.map((k) => ({ m: names[k], a: [] })), log = all.map((k, n) => ({ n: n + 1, m: names[k], id: `i${n}`, skip: false }));
        const inst = { state: keyed ? { mv: ["I", "S0"], co: [[], []], cv: [[], [{ k: "#a", o: 1, mv: `S${m}`, co }]] } : { mv: ["I", `S${m}`], co: [[], co] },
          inflight: new Map([[qk, log.map((z) => z.id)]]), peer: new Map([[qk, { log, n: log.length, cfg: [] as Conf[] }]]) };
        its_.peerWiden(inst);
        const side = inst.peer.get(qk)!;
        if (side.cfg.some((c) => c.f.length)) widest++;
        else {
          known++;
          const from = x[0]?.[1] ?? e;
          if (!holds(side, from, log.slice(0, held.length).map((z) => z.n))) return `${keyed ? "keyed, " : ""}${text()}: the component is in S${m} with ${all.map((k) => names[k]).join() || "nothing"} in flight, and the peer in S${from} with ${y.length} of them to take${x.length ? `, before ${x.map(([k]) => names[k]).join()}, on its way` : ""}: ${side.cfg.map((c) => `${c.e} after ${c.p.length}`).join(", ")}`;
        }
        if (crossed) break;
        for (let k = 0; k < kinds * 2; k++) {
          const a = k < kinds ? to(m, k) : to(e, k);
          if (a === undefined) continue;
          if (k < kinds) { if (y.length < 2) add({ ...w, m: a, y: [...y, k] }); }
          else if (x.length < 2) add({ ...w, e: a, x: [...x, [k, e]] });
        }
        if (y.length) {
          const next = to(e, y[0]) ?? e, rest = y.slice(1);
          for (const [e2, on] of [[next, [...held, y[0]]], [e, [...held, y[0]]], [e, held]] as [number, number[]][]) if (on.length < 3) add({ ...w, e: e2, held: on, y: rest });
        }
        if (held.length) add({ ...w, held: held.slice(1) });
        if (x.length) for (const m2 of new Set([to(m, x[0][0]) ?? m, m])) add({ ...w, m: m2, x: x.slice(1) });
      }
      points += known;
      if (crossed ? !widest : widest) return `${keyed ? "keyed, " : ""}${text()}: messages of the two sides ${crossed ? "may" : "never"} cross, and ${widest} sides of ${widest + known} are the widest`;
      if (crossed) wide++; else narrow++;
      if (crossed ? wide % 40 : turns && narrow % 8) continue;
      // the runtime itself
      const rnd = rng(9000 + code), int = (n: number) => Math.floor(rnd() * n), key = keyed ? { key: "#a" } : {};
      for (let round = 0; round < (crossed ? 2 : 4); round++, walks++) {
        rt.importInstance("e", null);
        sent.length = 0;
        let e = 0, m = 0, n = 0;
        const y: Outbound[] = [], x: string[] = [], owed: string[] = [], done = new Set<string>(), trail: string[] = [], told = new Set<string>();
        let left = 0;
        for (let s = 0; s < 24; s++) {
          const acts: (() => void)[] = [];
          for (let k = 0; k < kinds; k++) if (to(m, k) !== undefined && y.length < 3) acts.push(() => {
            const had = sent.length, d = rt.receive("e", "ctl", `Go${names[k]}`, keyed ? ["#a"] : [], { id: `c${n++}` });
            trail.push(`${names[k]} ${d.outcome}`);
            if (d.outcome === "received") { m = to(m, k)!; y.push(...sent.slice(had)); }
          });
          for (let k = kinds; k < kinds * 2; k++) if (to(e, k) !== undefined && x.length < 3) acts.push(() => { trail.push(`peer sends ${names[k]}`); e = to(e, k)!; x.push(names[k]); });
          if (y.length) acts.push(() => { const o = y.shift()!; trail.push(`peer takes ${o.msg}`); e = to(e, names.indexOf(o.msg)) ?? e; done.add(o.id); owed.push(o.id); },
            ...(int(4) ? [] : [() => { const o = y.shift()!; trail.push(`${o.msg} is lost`); done.add(o.id); told.add(o.id); rt.settle("e", "be", o.id, "lost"); }]));
          if (owed.length) acts.push(() => { const id = owed.shift()!; trail.push("settled"); told.add(id); rt.settle("e", "be", id); });
          if (x.length) acts.push(() => { const msg = x.shift()!, d = rt.receive("e", "be", msg, [], { id: `p${n++}`, ...key }); trail.push(`${msg} ${d.outcome}`); if (d.outcome === "received") m = to(m, names.indexOf(msg))!; });
          acts.push(() => { const d = rt.exportInstance("e"); if (d) { trail.push("older"); rt.importInstance("e", olderWriter(d, d.peer)); } });
          acts[int(acts.length)]();
          const flight = new Set(Object.values(rt.snapshot("e")?.in_flight ?? {}).flat()), gone = sent.filter((o) => !flight.has(o.id));
          left = gone.filter((o) => !told.has(o.id)).length;
          const wrong = gone.find((o) => !done.has(o.id));
          if (wrong) return `${keyed ? "keyed, " : ""}${text()}: ${wrong.msg} is settled, and the peer has not taken it: ${trail.join(", ")}`;
        }
        receipts += left;
      }
    }
  }
  if (process.env.L0_DEBUG) console.log(`${narrow} contracts whose messages never cross, ${wide} whose may, ${points} points, ${walks} walks of the runtime, ${receipts} receipts`);
  return narrow > 100 && wide > 100 && receipts > 100 ? null : `only ${narrow} contracts whose messages never cross, ${wide} whose may, ${receipts} receipts`;
}

/** L0-F17: after a contract timeout of the component. A reply that names the exchange it closed is stale, also where the
 *  handler opens the next one at once. The side is the new conversation's alone, on a port of each kind and with each
 *  fault. And an instance that a version before wrote, whose side went on past the timeout, is as good as new, on a port of
 *  each kind: no `queue_full` that is none, no wait past the bound, and nothing settled that the peer may not have taken. */
async function timedOut(tmp: string, R: typeof Runtime): Promise<string | null> {
  const host = async (what: keyof typeof REOPENED, kind: Reopened, fault = "") => {
    const p = reopened(what, kind, fault), due: Scheduled[] = [], sent: Outbound[] = [], now = { t: 1000 };
    const g = await loadGenerated(load(p.svc, p.comp), tmp, `timed-out-${what}-${kind}-${fault}`);
    const rt = new R(g, { output: (o) => { sent.push(o); }, clock: () => now.t, schedule: (x) => { due.push(x); }, instanceKey: () => "#a" }), keyed = kind === "keyed" || kind === "provided";
    const show = (d: { outcome: string; violation?: { kind: string }; reason?: string } | undefined) => `${d?.outcome}${d?.violation ? ` ${d.violation.kind}` : ""}${d?.reason ? `/${d.reason}` : ""}`;
    const say = (port: string, m: string, id: string, k: string | undefined = keyed ? "#a" : kind === "exchange" ? String(sent.at(-1)?.key) : undefined) => show(rt.receive("e", port, m, port === "adm" && keyed ? ["#a"] : [], { id, ...(port === "cli" && k !== undefined ? { key: k } : {}) }));
    const time = () => { now.t += 5; const x = due.pop(); return x && "port" in x ? show(rt.timeout("e", x.port, x.msg, x.generation, x.key)) : "none due"; };
    const go = say("adm", "Go", "g");
    return { rt, sent, say, time, go, name: `${what} on a port ${kind}${fault && ` with ${fault}`}` };
  };
  const x = await host("retry", "exchange"), first = x.time();
  if (x.go !== "received" || first !== "received" || x.sent.length !== 2) return `${x.name}: Go is ${x.go}, the timeout ${first}, and ${x.sent.length} messages are sent, not 2`;
  const stale = x.say("cli", "Rep", "r1", String(x.sent[0].key)), own = x.say("cli", "Rep", "r2", String(x.sent[1].key));
  if (stale !== "discarded" || own !== "received") return `the reply of an exchange that a timeout closed is ${stale} in the next one, whose own is ${own}`;
  const sideOf = (h: Awaited<ReturnType<typeof host>>) => h.rt.exportInstance("e")!.peer.find(([qk]) => qk.startsWith("0|"))!;
  for (const [kind, fault] of [["keyed", ""], ["provided", ""], ["instance", ""], ["exchange", ""], ["keyed", "loss"], ["keyed", "dup"], ["keyed", "reorder"], ["provided", "loss"], ["provided", "dup"]] as const) {
    const h = await host("retry", kind, fault);
    for (let k = 0; k < 70; k++) { const d = h.time(); if (d !== "received") return `${h.name}: timeout ${k + 1} is ${d}`; }
    // (out of order the messages that the peer may not have are those of their kind that `f` counts, and the log is empty)
    const { log, cfg } = sideOf(h)[1], kind1 = h.sent.at(-1)!.msg, owed = fault === "reorder" ? log.length + Math.max(...cfg.map((c) => c.f.filter((m) => m.replace("\u0005", "") === kind1).length)) : log.length, got = h.say("cli", "Rep", "r");
    if (owed !== 1 || got !== "received") return `${h.name}: after 70 timeouts the side has ${owed} messages, and the answer is ${got}`;
  }
  // (`first`: the peer took the first Open and its settlement came, so the timeout discards nothing, and the side does not show it)
  for (const kind of ["keyed", "provided", "instance", "exchange"] as const) for (const [what, times, takes, first] of [["room", 1, 0, 0], ["retry", 70, 0, 0], ["retry", 1, 1, 0], ["room", 1, 0, 1]] as const) {
    const h = await host(what, kind);
    if (first) h.rt.settle("e", "cli", h.sent[0].id);
    // what the version before kept: the same side, with what the component sent after each timeout at its end
    let side = sideOf(h)[1];
    for (let k = 0; k < times; k++) {
      const d = h.time();
      if (d !== "received") return `${h.name}: timeout ${k + 1} is ${d}`;
      const { log } = sideOf(h)[1], n = side.n;
      side = { ...side, log: [...side.log, ...log.map((y, j) => ({ ...y, n: n + j + 1 }))], n: n + log.length };
    }
    h.rt.importInstance("e", olderWriter(h.rt.exportInstance("e")!, [[sideOf(h)[0], side]]));
    const last = h.sent.at(-1)!.id;
    if (takes) h.rt.settle("e", "cli", last);
    // (the peer may answer the first Open, which came late: the last one is still on its way then)
    const got = h.say("cli", "Rep", "r"), held = Object.values(h.rt.snapshot("e").in_flight).flat();
    if (got !== "received" || (what === "retry" && held.includes(last) === !!takes)) return `${h.name}, a stored side that went on past ${times} timeout${times > 1 ? "s" : ""}${first ? " that discarded nothing" : ""}: the answer is ${got}, and the last message ${held.includes(last) ? "is in flight" : "is settled"}`;
  }
  return null;
}

/** L0-F20: a Job with a new id is no redelivery of the last one, also once the instance was stored and read again: a broker
 *  sends it only once it took the first Ack, which it settles (not the second, the answer to the redelivery) */
async function newJob(tmp: string, R: typeof Runtime): Promise<string | null> {
  const rt = new R(await loadGenerated(load(`contract Deliver { key m: K  message Job  message Ack  queue 2  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Ready } }
type K = opaque
service S { provides cli: Deliver max 1  faults { redeliver on cli } }`, "component C for S { on cli[k]?Job { send cli[k]!Ack } }"), tmp, "new-job"), { output: () => {} });
  const job = (id: string) => rt.receive("e", "cli", "Job", [], { key: "#k", id }).outcome, flight = () => (rt.snapshot("e").in_flight["cli[#k]"] ?? []).length;
  const at = [job("j1"), flight(), job("j1"), flight()];
  rt.importInstance("e", structuredClone(rt.exportInstance("e")));
  at.push(job("j2"), flight());
  if (at.join() !== "received,1,received,2,received,2") return `a Job, the same again, and from the store a new one: ${at}`;
  // (j2 showed that the broker took an Ack of j1: this is a send that crossed it. It makes no step, and settles nothing)
  rt.importInstance("e", structuredClone(rt.exportInstance("e")));
  const then = [job("j1"), flight()].join();
  if (then !== "ignored,2") return `a Job, the same again, a new one, and from the store the first once more: ${then}`;
  // (the broker refused the Ack of j1, sent j2, and then j1 once more, as new work. It was over once, so only the message that was taken last, which the side
  // keeps, says that this is another one, which the broker sends once it took the Ack of j2)
  const sent: string[] = [], back = new R(await loadGenerated(load(`contract Deliver { key m: K  message Job  message Ack  queue 3  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Idle  Idle ? Job -> Working } }
type K = opaque
service S { provides cli: Deliver max 2  faults { redeliver on cli } }`, "component C for S { on cli[k]?Job { send cli[k]!Ack } }"), tmp, "job-again"), { output: (o) => { sent.push(o.id); }, onNotice: () => {} });
  const comes = (id: string) => { const { outcome } = back.receive("e", "cli", "Job", [], { key: "#k", id }); back.importInstance("e", structuredClone(back.exportInstance("e"))); return outcome; };
  const anew: string[] = [comes("j1")];
  back.settle("e", "cli", sent[0], "lost");
  anew.push(comes("j2"), comes("j1"), String((back.snapshot("e").in_flight["cli[#k]"] ?? []).length));
  return anew.join() === "received,received,received,1" ? null : `a Job whose Ack is refused, a new one, and the first again, each from the store: ${anew}`;
}

/** L0-F19: a message that its sender gave up within the `loss` budget comes later all the same. The server of the first part
 *  meets A of a client that went on: it says nothing of M, which the client may not have. In the second part the transport
 *  settles late and nothing is given up: the component has the room it has without the budget, and what the peer can only
 *  send once it took a message still settles it (`count`: not asked of a runtime whose bounds are at their smallest). In the third the side is one that a version before wrote */
async function comesLate(tmp: string, R: typeof Runtime, count = true): Promise<string | null> {
  const made = async (name: string, protocol: string, on: string, queue: number, budget: string) => {
    const ms = ["X", "A", "B", "Z", "Y", "M"].filter((m) => protocol.includes(` ${m} `)), sent: string[] = [];
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Cli { key k: K  ${ms.map((m) => `message ${m}`).join("  ")}  queue ${queue}  protocol { initial I  ${protocol} } }
service S { provides cli: Cli max 1  ${budget} }`, `component C for S { ${on} }`), tmp, `given-up-${name}`), { output: (o) => { sent.push(o.id); } });
    const say = (m: string, id: string) => { const d = rt.receive("e", "cli", m, [], { id, key: "#a" }); return `${d.outcome}${d.violation ? ` ${d.violation.kind}` : ""}`; };
    return { rt, sent, say, flight: () => rt.snapshot("e").in_flight["cli[#a]"] ?? [] };
  };
  const LOSS = "faults { loss 1 on cli }";
  for (const stored of [false, true]) {
    const h = await made(`late-${stored}`, "I ? X -> S  S ? A -> T  T ! Y -> P  S ! Y -> P  P ? A -> P  P ? B -> W  W ! M -> V  V ? A -> E", "on cli[k]?X { send cli[k]!Y }  on cli[k]?B { send cli[k]!M }  on cli[k]?A { }", 3, LOSS);
    const at = [h.say("X", "x")];
    h.rt.settle("e", "cli", h.sent[0]);
    at.push(h.say("B", "b"));
    if (stored) {
      const d = h.rt.exportInstance("e")!;
      h.rt.importInstance("e", olderWriter(d, d.peer.map(([q, { fol: _f, ...s }]) => [q, { ...s, cfg: s.cfg.filter((c) => !c.p.length).slice(0, 1).map((c) => ({ ...c, e: "W", f: [], u: [] })) }])));
    }
    at.push(h.say("A", "a"));
    if (at.join() !== "received,received,received" || !h.flight().includes(h.sent[1])) return `A comes after its client gave it up${stored ? ", to a side stored before" : ""}: ${at}, and M is ${h.flight().includes(h.sent[1]) ? "" : "not "}in flight`;
  }
  for (const [name, protocol, turns, most] of [
    ["one conversation", "I ? X -> S  S ! Y -> I", "X", 2], ["a conversation each", "I ? X -> S  S ! Y -> E", "X", 2],
    ["two messages in turn", "I ? X -> S  S ! Y -> P  P ? Z -> Q  Q ! Y -> I", "XZ", 2],
  ] as const) for (const budget of ["", LOSS]) {
    const h = await made(`rounds-${name.length}-${budget.length}`, protocol, ["X", "Z"].filter((m) => protocol.includes(` ${m} `)).map((m) => `on cli[k]?${m} { send cli[k]!Y }`).join("  "), 1, budget);
    let held = 0;
    for (let k = 0; k < 16; k++) {
      const got = h.say(turns[k % turns.length], `m${k}`);
      if (got !== "received") return `${name}, ${budget || "no budget"}: message ${k} is ${got}, and the client took what was sent before it`;
      held = Math.max(held, h.flight().length);
      if (k) h.rt.settle("e", "cli", h.sent[k - 1]);
    }
    if (count && held > (budget ? most : 1)) return `${name}, ${budget || "no budget"}: ${held} messages are in flight at once, where ${budget ? most : 1} can be unknown`;
  }
  // the transport gave Y up, which the client had: its next message comes with the room that it left
  const y = await made("settled-lost", "I ? X -> S  S ! Y -> I", "on cli[k]?X { send cli[k]!Y }", 1, LOSS), first = y.say("X", "x1");
  y.rt.settle("e", "cli", y.sent[0], "lost");
  const next = [y.say("X", "x2"), y.say("X", "x3")].join();
  return first === "received" && next === "received,received" ? null : `after Y settled as lost, which the client took: ${first}, then ${next}`;
}

/** Rule 2 of durable-l0.md 6.7: the component has the room of the followed run that passed the fewest messages in flight,
 *  no more: a run that has not taken A is one of the model, and there the queue is full. So the runtime goes on finding
 *  a component that sends past `queue`: where the peer sent a message with a value that was rejected, and where only the
 *  mirror and one more run are kept of a side past its bound (the narrow runtime asks it of the second case alone). */
async function roomLeft(tmp: string, R: typeof Runtime, narrow = false): Promise<string | null> {
  const cases = [
    ["a rejected message with a value", 2, "message V(v: K)", "I ? A -> L  I ! V -> W  W ! P -> Q  L ! P -> Q  W ? A -> X  Q ? A -> Q", "on be?V(v) { }  on be?P { send be!A  send be!A }", "Go V P", "received,rejected,violation queue_full"],
    ["a message that only two runs tell apart", 1, "", "I ? A -> L  I ! P -> J  J ? A -> K  L ! P -> M  M ? A -> M  K ? A -> K", "on be?P { }", "Go P Go", "received,received,violation queue_full"],
  ] as const;
  for (const [k, [name, queue, v, protocol, on, steps, want]] of cases.entries()) {
    if (narrow && !k) continue;
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Cli { message Go  protocol { initial I  I ? Go -> I } }
contract Back { message A  message P  ${v}  queue ${queue}  protocol { initial I  ${protocol} } }
service S { provides cli: Cli  requires be: Back }`, `component C for S { on cli?Go { send be!A }  ${on} }`), tmp, `room-${k}`), { output: () => {} });
    const got = steps.split(" ").map((m, j) => { const d = rt.receive("e", m === "Go" ? "cli" : "be", m, m === "V" ? ["#v"] : [], { id: `i${j}` }); return `${d.outcome}${d.violation ? ` ${d.violation.kind}` : ""}`; }).join();
    if (got !== want) return `${name}: ${steps} are ${got}, and not ${want}`;
  }
  return null;
}

/** Rule 2 where no message comes: a timer has the room that the followed runs left, as a delivery has, and the contract
 *  timeout that ends a conversation begins with an empty queue: what the peer passed of what it drops is no room. */
async function roomLater(tmp: string, R: typeof Runtime): Promise<string | null> {
  const cases = [
    ["timer", "requires", "message P  message Q  message Late  queue 3", "I ! M -> S  S ? P -> J  J ! M -> S  J ? Q -> L  L ! M -> S  S after 5ms ? Late -> E",
      "var st: map K -> { t: timer, n: int[0..1] } max 1  on cli[k]?M { st[k] = { n: 1 }  start st[k].t after 5ms  send cli[k]!P }  on st[k].t { send cli[k]!Q }", "received"],
    ["timeout", "provides", "message P  message X  message Late  queue 2", "I ? M -> S  S ! P -> J  J ? M -> S  J after 5ms ? Late -> E  I ! X -> A  A ! X -> B  B ! X -> E",
      "on cli[k]?M { send cli[k]!P }  on cli[k]?Late { send cli[k]!X  send cli[k]!X  send cli[k]!X }", "violation queue_full"],
  ] as const;
  for (const [what, side, ms, protocol, on, want] of cases) {
    const due: Scheduled[] = [], now = { t: 1000 };
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Cli { key k: K  message M  ${ms}  protocol { initial I  ${protocol} } }
service S { ${side} cli: Cli max 1  time { timer lag 1ms } }`, `component C for S { ${on} }`), tmp, `room-${what}`), { output: () => {}, clock: () => now.t, schedule: (x) => { due.push(x); } });
    for (let n = 0; n < 5; n++) { const d = rt.receive("e", "cli", "M", [], { id: `m${n}`, key: "#a" }); if (d.outcome !== "received") return `the ${what}: M ${n} is ${d.outcome}`; }
    const x = due.filter((t) => (what === "timeout") === "port" in t).at(-1)!;
    now.t = x.at;
    const d = "port" in x ? rt.timeout("e", x.port, x.msg, x.generation, x.key) : rt.fire("e", x.timer, x.generation, x.key);
    const got = `${d?.outcome}${d?.violation ? ` ${d.violation.kind}` : ""}`;
    if (got !== want) return `the ${what} with 5 messages in flight that the peer took is ${got}, and not ${want}`;
  }
  return null;
}

/** L0-F23: the room of a queue that is not in order, with no settlement heard: a message that the peer can send only after it took what
 *  the component sent shows that room, and one that it may have sent before shows none. (`t`: the timer fires.) `narrow`: with a bound at
 *  its smallest, the refusals alone */
async function roomShown(tmp: string, R: typeof Runtime, narrow = false): Promise<string | null> {
  const cases = [
    ["ping-pong", 1, "I ? M -> W  W ! A -> I", "on cli?M { send cli!A }", "M M M M M M", ""],
    ["two messages in a step", 2, "I ? M -> I  I ! A -> P  P ! A -> P  P ? X -> I", "on cli?M { send cli!A  send cli!A }  on cli?X { send cli!A }", "M X X X X", ""],
    ...[9, 16].map((n) => [`${n} messages in a step`, n, `I ? M -> P0  ${Array.from({ length: n }, (_x, j) => `P${j} ! A -> ${j === n - 1 ? "I" : `P${j + 1}`}`).join("  ")}`, `on cli?M { ${"send cli!A  ".repeat(n)} }`, "M M M", ""] as const),
    ["a timer", 1, "I ? M -> S  S ! A -> J  J ? M -> K  K ! B -> E", "on cli?M { if n == 0 { n = 1  send cli!A } else { start t after 5ms } }  on t { send cli!B }", "M M t", ""],
    ["a message that the peer took and that settles as lost, and one like it on its way", 2, "I ? M -> P  P ! A -> Q  Q ! A -> R  Q ? N -> S  R ? N -> S  S ? X -> T  T ! B -> U  U ! B -> E", "on cli?M { send cli!A  send cli!A }  on cli?N { }  on cli?X { send cli!B  send cli!B }", "M N lost X", "X"],
    ["a message that needs no answer", 1, "I ? M -> I  I ! A -> I", "on cli?M { send cli!A }", "M M", "M"],
    ["one of two messages in a step", 2, "I ? M -> I  I ! A -> P  P ! A -> P  P ? X -> I", "on cli?M { send cli!A  send cli!A }  on cli?X { send cli!A  send cli!A }", "M X", "X"],
    ["one of two kinds, in the step that settles it", 2, "I ? M -> P  P ! A -> Q  Q ! B -> R  R ? N -> S  Q ? N -> F  F ! B -> S  S ! X -> G  G ! X -> T", "on cli?M { send cli!A  send cli!B }  on cli?N { send cli!X  send cli!X }", "M N", "N"],
    ["a timer, and a message that may have crossed", 1, "I ? M -> S  S ! A -> J  J ? M -> K  S ? M -> T  T ! A -> K  K ! B -> E", "on cli?M { if n == 0 { n = 1  send cli!A } else { start t after 5ms } }  on t { send cli!B }", "M M t", "t"],
  ] as const;
  for (const side of ["provides", "requires"] as const) for (const [k, how] of [["order none", ""], ["", "faults { reorder 1 on cli }"], ["order none", "faults { loss 1 on cli }"]].entries()) for (const [c, [name, queue, protocol, on, steps, refused]] of cases.entries()) {
    if (narrow && !refused) continue;
    const its = side === "provides" ? protocol : protocol.replace(/[?!]/g, (d) => (d === "?" ? "!" : "?")), msgs = ["M", "N", "X", "A", "B"].filter((m) => new RegExp(` ${m} `).test(protocol));
    const due: Scheduled[] = [], sent: Outbound[] = [], now = { t: 1000 };
    const rt = new R(await loadGenerated(load(`contract Cli { ${msgs.map((m) => `message ${m}`).join("  ")}  ${how[0]}  queue ${queue}  protocol { initial I  ${its} } }
service S { ${side} cli: Cli  ${how[1]}  ${/ t /.test(on) ? "time { timer lag 1ms }" : ""} }`, `component C for S { var n: int[0..1] = 0  ${/ t /.test(on) ? "timer t  " : ""}${on} }`), tmp, `shown-${side}-${k}-${c}`), { output: (o) => { sent.push(o); }, clock: () => now.t, schedule: (x) => { due.push(x); } });
    const got = steps.split(" ").map((m, j) => {
      let d: Delivery | undefined | null;
      if (m === "lost") { rt.settle("e", "cli", sent[0].id, "lost"); return "received"; }
      if (m === "t") { const x = due.at(-1)!; if (!("timer" in x)) return "no timer"; now.t = x.at; d = rt.fire("e", x.timer, x.generation, x.key); } else d = rt.receive("e", "cli", m, [], { id: `i${j}` });
      return `${d?.outcome}${d?.violation ? ` ${d.violation.kind}` : ""}`;
    });
    const want = steps.split(" ").map((_m, j, all) => (refused && j === all.length - 1 ? "violation queue_full" : "received"));
    if (got.join() !== want.join()) return `${name}, ${side}, ${how.filter(Boolean).join(", ")}: ${steps} are ${got.join()}, and not ${want.join()}`;
  }
  return null;
}

/** L0-F23 at the start of a keyed conversation, whose peer may have sent a Q of the one before that came late: the Q that shows that A was
 *  taken has its room, also where the peer may end the conversation in between, and with a kind that it may send at any time. A Q that the
 *  peer may have sent without A shows none. */
async function roomStarts(tmp: string, R: typeof Runtime): Promise<string | null> {
  for (const [c, [what, more, protocol, want]] of ([["the peer may end it", "", "I ? Q -> W  W ! A -> T  T ? Q -> W  T ? E -> Z", ""], ["the peer never ends it", "", "I ? Q -> W  W ! A -> T  T ? Q -> W", ""], ["each has one answer", "", "I ? Q -> W  W ! A -> Z", ""],
    ["the peer may send N at any time", "message N", "I ? Q -> W  W ! A -> T  T ? N -> T  T ? Q -> W  T ? E -> Z", ""], ["the peer may ask twice", "", "I ? Q -> W  W ? Q -> W  W ! A -> T  T ? Q -> W  T ? E -> Z", "queue_full"]] as const).entries())
    for (const [k, how] of [["order none", ""], ["", "faults { reorder 1 on p }"]].entries()) {
      const rt = new R(await loadGenerated(load(`type K = opaque
contract C { key k: K  message Q  message A  ${protocol.includes("? E") ? "message E" : ""}  ${more}  ${how[0]}  queue 1  protocol { initial I  ${protocol} } }
service S { provides p: C max 2  ${how[1]} }`, `component X for S { on p[k]?Q { send p[k]!A }${protocol.includes("? E") ? "  on p[k]?E { }" : ""}${more ? "  on p[k]?N { }" : ""} }`), tmp, `starts-${c}-${k}`), { output: () => {} });
      const got = Array.from({ length: 6 }, (_x, j) => { const d = rt.receive("e", "p", "Q", [], { id: `q${j}`, key: "#a" }); return d.violation?.kind ?? d.outcome; });
      if (got[0] !== "received" || got.slice(1).some((x) => x !== (want || "received"))) return `a keyed conversation, ${how.filter(Boolean).join()}, ${what}: six Q with no settlement are ${got.join()}`;
    }
  return null;
}

/** L0-F23, the work of a delivery out of order, by count: how often the rules look up a state of the contract. A larger `queue` makes no more of it, and a
 *  side has one entry for each kind at most. (`queue` messages with no settlement, and after each hundred two of the peer.) */
async function roomWork(tmp: string, R: typeof Runtime): Promise<string | null> {
  const shapes = [["I ? M -> I  I ? N -> J  J ? M -> I  J ? N -> J  I ! A -> I  I ! B -> J  J ! A -> J  J ! B -> I", ["M", "N"], ["A", "B"]],
    ["I ? M -> W  W ! A -> T  T ? M -> W  T ? N -> E", ["M", "N"], ["A"]], ["I ? M -> J  J ? M -> I  I ! A -> I  I ! B -> I  J ! A -> I  J ! B -> I", ["M"], ["A", "B"]], ["I ? M -> W  W ? N -> W  W ! A -> W  W ! B -> W  W ? M -> V  V ? N -> W", ["M", "N"], ["A", "B"]]] as const;
  for (const [s, [protocol, its, mine]] of shapes.entries()) for (const keyed of [false, true]) {
    const most: [first: number, later: number][] = [];
    for (const queue of [100, 1000]) {
      const at = keyed ? "[k]" : "", go = keyed ? "(k: K)" : "";
      const g = await loadGenerated(load(`type K = opaque
contract C { ${keyed ? "key k: K  " : ""}${[...its, ...mine].map((m) => `message ${m}`).join("  ")}  order none  queue ${queue}  protocol { initial I  ${protocol} } }
contract T { ${mine.map((m) => `message T${m}${go}`).join("  ")}  protocol { initial I  ${mine.map((m) => `I ? T${m} -> I`).join("  ")} } }
service S { provides p: C${keyed ? " max 3" : ""}  provides t: T }`, `component X for S { ${its.map((m) => `on p${at}?${m} { }`).join("  ")}  ${mine.map((m) => `on t?T${m}${keyed ? "(k)" : ""} { send p${at}!${m} }`).join("  ")} }`), tmp, `work-${s}-${keyed}-${queue}`);
      const rt = new R(g, { output: () => {} }), ct = rt.service.portByName.get("p")!.contract, get = ct.trans.get.bind(ct.trans);
      let looks = 0, worst = 0, id = 0;
      ct.trans.get = (e) => { looks++; return get(e); };
      const say = (port: string, m: string): string => {
        looks = 0;
        const d = rt.receive("e", port, m, port === "t" && keyed ? ["#a"] : [], { id: `i${id++}`, ...(port === "p" && keyed ? { key: "#a" } : {}) });
        worst = Math.max(worst, looks);
        return d.outcome;
      };
      say("p", "M"); // (the first makes the start, once for each port)
      const first = worst;
      worst = 0;
      for (let j = 0; j < queue; j++) { say("t", `T${mine[j % mine.length]}`); if (j % 100 === 99) for (const m of its) say("p", m); }
      const long = Math.max(...rt.exportInstance("e")!.peer.flatMap(([, x]) => x.cfg.flatMap((c) => [c.f.length, c.u.length])));
      if (long > its.length + mine.length) return `${protocol}${keyed ? ", keyed" : ""}, queue ${queue}: a list of a side has ${long} entries, for ${its.length + mine.length} kinds`;
      most.push([first, worst]);
    }
    const [[a, b], [c, d]] = most;
    if (c > 2 * a || d > 2 * b || d > 1_000) return `${protocol}${keyed ? ", keyed" : ""}: the first delivery and the costliest later one look a state up ${a} and ${b} times with a queue of 100, and ${c} and ${d} times with one of 1,000`;
    if (process.env.L0_WIDE) console.log(`    work ${s} ${keyed}: ${most.join(" ")}`);
  }
  return null;
}

/** L0-F23 where a step sends on two ports out of order: each queue has the room of its own peer. The client's M shows that it took
 *  the A before; the A that goes to the other peer with it waits for that peer's word, or for its settlement. */
async function roomOfTwo(tmp: string, R: typeof Runtime): Promise<string | null> {
  const rt = new R(await loadGenerated(load(`contract Cli { message M  message A  order none  queue 1  protocol { initial I  I ? M -> W  W ! A -> I } }
contract Back { message B  message P  order none  queue 1  protocol { initial I  I ? B -> W  W ? B -> W  W ! P -> I } }
service S { provides cli: Cli  requires be: Back }`, "component C for S { on cli?M { send cli!A  send be!B }  on be?P { } }"), tmp, "room-two"), { output: () => {} });
  let n = 0;
  const say = (port: string, m: string) => { const d = rt.receive("e", port, m, [], { id: `i${n++}` }); return `${d.outcome}${d.violation ? ` ${d.violation.kind}` : ""}`; };
  const got = [say("cli", "M"), say("cli", "M"), say("be", "P"), say("cli", "M"), say("cli", "M")].join();
  const want = "received,violation queue_full,received,received,violation queue_full";
  return got === want ? null : `a step that sends on two ports out of order: M, M, the other peer's P, M and M are ${got}, and not ${want}`;
}

/** Rule 4: the bound on the conversations held is at the `provides` end alone, and holds back openings alone. A message
 *  that opens nothing is the gate's, which rejects it; an opening on a port the component requires is taken, however many
 *  closed conversations have a message in flight. */
async function entriesHeld(tmp: string, R: typeof Runtime): Promise<string | null> {
  for (const side of ["provides", "requires"] as const) {
    const [its, mine] = side === "provides" ? ["?", "!"] : ["!", "?"], told: string[] = [];
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Cli { key k: K  message A  message B  message X  queue 2  protocol { initial I  I ${its} A -> S  S ${mine} X -> E  S ${its} B -> S  I ${mine} X -> W  W ${its} A -> E } }
service V { ${side} cli: Cli max 1 }`, `component C for V { var n: int[0..1] = 0  on cli[k]?A { send cli[k]!X }  on cli[k]?B { n = 1 } }`), tmp, `entries-${side}`), { output: () => {}, onNotice: (x) => { told.push(x); } });
    const say = (m: string, k: string) => { const d = rt.receive("e", "cli", m, [], { id: `${m}${k}`, key: k }); return `${d.outcome}${d.reason ? `/${d.reason}` : ""}`; };
    let n = 0, got = "";
    while (n < 200 && (got = say("A", `#k${n}`)) === "received") n++;
    if (side === "requires" ? n !== 200 : n !== 66 || got !== "deferred") return `at the ${side} end ${n} openings are taken, and the next is ${got}`;
    // (each opening past the bound counts once, and the host is told of the first, the second, the fourth and so on)
    if (told.length !== 1 + Math.floor(Math.log2(n - 65)) || told.some((x) => x.includes("#") || !x.includes("port 'cli'"))) return `at the ${side} end, with ${n} conversations, there are ${told.length} notices, the first ${told[0] ?? "none"}`;
    const b = say("B", "#z");
    if (b !== "rejected/protocol") return `at the ${side} end, with ${n} conversations, a message that opens nothing is ${b}`;
  }
  // the conversations that the component opens itself count for the notice, at both ends
  for (const side of ["provides", "requires"] as const) {
    const its = side === "provides" ? "!" : "?", told: string[] = [];
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Adm { message Go(k: K)  protocol { initial I  I ? Go -> I } }
contract Cli { key k: K  message Ping  protocol { initial I  I ${its} Ping -> E } }
service V { ${side} cli: Cli max 1  provides adm: Adm }`, "component C for V { on adm?Go(k) { send cli[k]!Ping } }"), tmp, `opened-${side}`), { output: () => {}, onNotice: (x) => { told.push(x); } });
    for (let n = 0; n < 68; n++) {
      const d = rt.receive("e", "adm", "Go", [`#k${n}`], { id: `g${n}` }).outcome;
      if (d !== "received" || told.length !== Math.max(0, n - 65)) return `at the ${side} end the component opens a conversation with ${n} held: ${d}, and ${told.length} notices so far`;
    }
    if (told.some((x) => x.includes("#") || !x.includes("port 'cli' has 6"))) return `the notices of the conversations that the component opens: ${told.join(" | ")}`;
  }
  // … those of one step too, which says how many there are after it, once; a step that is refused says nothing
  const many: string[] = [];
  const at = new R(await loadGenerated(load(`type K = opaque
contract Adm { message Go  message Bad  queue 1  protocol { initial I  I ? Go -> I  I ? Bad -> I } }
contract Cli { key k: K  message Ping  queue 1  protocol { initial I  I ! Ping -> E } }
service V { provides cli: Cli max 40  provides adm: Adm }`, `component C for V { var n: int[0..1] = 0
  on adm?Go { ${"send cli[new]!Ping  ".repeat(40)}}  on adm?Bad { ${"send cli[new]!Ping  ".repeat(40)} n = n + 2 } }`), tmp, "opened-at-once"), { output: () => {}, onNotice: (x) => { many.push(x); } });
  const steps = ["Go", "Bad", "Go", "Bad", "Go"].map((m, k) => `${at.receive("e", "adm", m, [], { id: `m${k}` }).outcome} ${many.length}`).join();
  if (steps !== "received 0,violation 0,received 0,violation 0,received 1" || !many[0].includes("port 'cli' has 120 conversations")) return `40 conversations opened in a step: ${steps}, and the notices are ${many.join(" | ") || "none"}`;
  return null;
}

/** L0-F11: a client that gives up a message that was deferred, and goes on with the next one, has sent both. The next one
 *  then implies no receipt that only a client which never sent the first would owe, and the retries write a bounded number
 *  of times. When a message waits is the bound's to say (`farAhead`); here the test says it, for B. */
async function givenUp(tmp: string, R: typeof Runtime): Promise<string | null> {
  const sent: Outbound[] = [];
  const rt = new R(await loadGenerated(load(`type K = opaque
contract Adm { message Tell  queue 1  protocol { initial I  I ? Tell -> I } }
contract Cli { message A  message B(v: K)  message C  message Item  message More  queue 2
  protocol { initial S  S ? A -> L  L ! Item -> I  I ! More -> M  L ? B -> W  M ? B -> Q  M ? C -> Z  W ? C -> Z } }
service S { provides cli: Cli  provides adm: Adm }`, `component C for S {
  var up: bool = false
  on cli?A { up = true  send cli!Item }
  on adm?Tell { if up { up = false  send cli!More } }
  on cli?B(v) { }
  on cli?C { }
}`), tmp, "given-up"), { output: (o) => { sent.push(o); } });
  const say = (port: string, m: string, id: string, vs: Value[] = []) => rt.receive("e", port, m, vs, { id }).outcome;
  const got = [say("cli", "A", "a"), say("adm", "Tell", "t")];
  rt.settle("e", "cli", sent[0].id);
  const part = rt as unknown as { peerFull(...x: unknown[]): boolean }, full = part.peerFull.bind(rt);
  part.peerFull = () => true;
  const size = () => JSON.stringify(rt.exportInstance("e")!.peer).length, sizes: number[] = [];
  for (let k = 0; k < 6; k++) { got.push(say("cli", "B", "b", ["#v"])); sizes.push(size()); }
  part.peerFull = full;
  if (got.join() !== `received,received${",deferred".repeat(6)}`) return `A, Tell and B, six times: ${got.join()}`;
  if (sizes[5] !== sizes[1]) return `the side grows with each retry: ${sizes.join()}`;
  const c = say("cli", "C", "c"), held = rt.snapshot("e").in_flight.cli ?? [];
  return c === "received" && held.includes(sent[1].id) ? null : `C is ${c}, and More ${held.includes(sent[1].id) ? "stays in flight" : "is settled, which the client never took"}`;
}

/** L0-F8: a retry of a message on record is no send of its peer, also once its timeline value left the window (rule 3): N, which
 *  the peer sends after it took A, is taken at once. */
async function rejectedRetry(tmp: string, R: typeof Runtime): Promise<string | null> {
  const pair = load(`
type H = timeline
contract Admin { message Go  protocol { initial I  I ? Go -> D } }
contract Back {
  message T(h: H[0..1])  message N  message A
  queue 2
  protocol { initial I  I ! T -> J  J ! T -> K  J ? A -> L  K ? A -> L  K ! N -> D  L ! N -> D }
}
service S { requires be: Back  provides adm: Admin }`, "component C for S { on adm?Go { send be!A }  on be?T(h) { }  on be?N { } }");
  let h = 5;
  const rt = new R(await loadGenerated(pair, tmp, "retry"), { output: () => {}, counters: { H: () => h } });
  const say = (port: string, msg: string, id: string, values: Value[] = []) => rt.receive("e", port, msg, values, { id }).outcome;
  const got = [say("be", "T", "t", [5]), say("adm", "Go", "g")];
  h = 9;
  got.push(say("be", "T", "t", [5]), say("be", "N", "n"));
  if (got.join() !== "received,received,discarded,received") return `T, Go, T again, N: ${got.join()}`;
  // in a unit deferred too, a message whose id the port has seen is no send
  const un = new R(await loadGenerated(load(`
contract Admin { message Go  protocol { initial I  I ? Go -> I } }
contract Cli { message A  message Z  message X  queue 2  protocol { initial S0  S0 ? A -> S1  S1 ? A -> S2  S2 ? Z -> S0  S0 ! X -> S0  S1 ! X -> S1  S2 ! X -> S2 } }
service S { provides cli: Cli dedup  provides adm: Admin }`, "component C for S { on cli?A { }  on cli?Z { }  on adm?Go { send cli!X } }"), tmp, "retry-unit"), { output: () => {} });
  un.receive("e", "adm", "Go", [], { id: "g" });
  if (un.receive("e", "cli", "A", [], { id: "a" }).outcome !== "received") return "the first A of a unit's client is not received";
  const at = (d: ReturnType<Runtime["exportInstance"]>) => d!.peer!.flatMap(([, x]) => x.cfg.map((c) => c.e)).filter((e) => e !== "I").sort().join(), was = un.exportInstance("e");
  const same = at(un.turnedAway("e", was, "cli", undefined, [{ msg: "A", id: "a" }])), other = at(un.turnedAway("e", was, "cli", undefined, [{ msg: "A", id: "b" }]));
  if (same !== at(was) || other === same) return `a unit turned away with A again: the client may be at ${same}, before it at ${at(was)}, and with another A at ${other}`;
  // on a request port nothing is written: the client is back at the component's state (RR-R)
  const rr = new R(await loadGenerated(load(`
type K = opaque
contract Ask {
  key k: K
  message Req  message End  message Resp  message Late
  queue 1
  protocol { initial Ready  Ready ? Req -> Waiting  Waiting ! Resp -> Held  Waiting ! Late -> Held  Held ? Req -> Waiting  Held ? End -> Ending  Ending ! Resp -> Done  Ending ! Late -> Done }
  request Req -> Resp within 5s else Late
  request End -> Resp within 5s else Late
}
service S { provides cli: Ask max 1  time { timer lag 50ms } }`, "component C for S { on cli[k]?Req { send cli[k]!Resp }  on cli[k]?End { send cli[k]!Resp } }"), tmp, "retry-request"), { output: () => {} });
  rr.receive("e", "cli", "Req", [], { key: "#a", id: "r" });
  const held = rr.exportInstance("e");
  return rr.turnedAway("e", held, "cli", "#a", [{ msg: "Req", id: "r2" }]) === held ? null : "a unit turned away on a request port moves its client's side";
}

/** L0-F8, lemma F's bounds on a rejected message sent early: A settles, B stays in flight, and the peer sent its messages
 *  before it took A. All of them are rejected, and P comes from the state after them. The run in which they were sent
 *  early has the runtime's state only if they fit in `queue` and have no opaque value. The component answers P with `queue`
 *  messages: that run has not taken B, so its queue is full, and the refusal is the model's. In the others only the mirror
 *  explains P, and it took B: the answers fit, and B is not settled by them. */
async function rejectedEarly(tmp: string, R: typeof Runtime): Promise<string | null> {
  for (const [name, kinds, queue, wants] of [["three in a queue of 3", ["M", "N", "O"], 3, "queue_full"], ["three in a queue of 2", ["M", "N", "O"], 2, "received"],
    ["one with a value", ["V"], 2, "received"], ["one", ["M"], 2, "queue_full"]] as const) {
    const pair = load(`
${kinds[0] === "V" ? "type K = opaque" : ""}
contract Adm { message Go  protocol { initial I  I ? Go -> D } }
contract Back {
  message A  message B  message C  ${kinds.map((m) => `message ${m}${m === "V" ? "(v: K)" : ""}`).join("  ")}  message P
  queue ${queue}
  protocol {
    initial I
    I ? A -> IA  IA ? B -> IB  IB ! P -> Q
    ${kinds.map((m, j) => `${j ? `S${j}` : "I"} ! ${m} -> S${j + 1}`).join("  ")}  S${kinds.length} ? A -> L  L ! P -> Q  Q ? C -> Q
  }
}
service S { provides adm: Adm  requires be: Back }`, `component C for S {
  on adm?Go { send be!A  send be!B }
  ${[...kinds].map((m) => (m === "V" ? "on be?V(v) { }" : `on be?${m} { }`)).join("  ")}  on be?P { ${"send be!C  ".repeat(queue)}}
}`);
    const ids: string[] = [], rt = new R(await loadGenerated(pair, tmp, `early-${kinds.length}-${queue}-${kinds[0]}`), { output: (m) => { ids.push(m.id); } });
    rt.receive("e", "adm", "Go", [], {});
    rt.settle("e", "be", ids[0]);
    const got = kinds.map((m, j) => rt.receive("e", "be", m, m === "V" ? ["#k"] : [], { id: `x${j}` }).outcome);
    if (got.some((x) => x !== "rejected")) return `${name}: ${got.join()}, and not rejected`;
    // (a side past its bound follows fewer runs, and has at least their room)
    const d = rt.receive("e", "be", "P", [], { id: "p" }), first = d.violation?.kind ?? d.outcome, held = rt.snapshot("e").in_flight.be ?? [];
    if (first !== wants && !(narrow && first === "received")) return `${name}, sent before A was taken: P, answered with ${queue} messages, is ${first}, and not ${wants}, with B in flight`;
    if (!held.includes(ids[1])) return `${name}: B is settled, and its peer may not have taken it`;
  }
  return null;
}

/** L0-F8, a broker's redelivery on a port whose conversations never end (nothing came before one), with the broker's
 *  message ids: no answer leads back to the initial state, where one is over and an old answer may still come. It implies nothing of what the component sent: the broker delivers again after a time of its own, whatever
 *  it has taken by then (L0-F10), and for as long as it has not taken the Ack (L0-F20). */
async function redelivery(tmp: string, R: typeof Runtime): Promise<string | null> {
  const again = (rt: Runtime) => rt.importInstance("e", structuredClone(rt.exportInstance("e")));
  const run = async (name: string, later: boolean, ack = "Ready") => {
    const sent: string[] = [], pair = load(`
type K = opaque
contract Admin { message Nack(k: K)  message Ack(k: K)  queue 1  protocol { initial I  I ? Nack -> I  I ? Ack -> I } }
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 2  protocol { initial First  First ? Job -> Working  Working ! Ack -> ${ack}  Working ! Nack -> Ready  Ready ? Job -> Working } }
service S { provides cli: Deliver max 1  provides adm: Admin  faults { redeliver on cli } }`, `component C for S {
  var busy: set K max 2
  on cli[k]?Job { ${later ? "add k to busy" : "send cli[k]!Nack"} }
  on adm?Nack(k) { if k in busy { remove k from busy  send cli[k]!Nack } }
  on adm?Ack(k) { if k in busy { remove k from busy  send cli[k]!Ack } }
}`);
    const rt = new R(await loadGenerated(pair, tmp, name), { output: (m) => { sent.push(m.id); } });
    const flight = () => rt.snapshot("e").in_flight["cli[#k]"] ?? [];
    return { sent, flight, stored: () => again(rt), job: (id?: string) => rt.receive("e", "cli", "Job", [], { key: "#k", ...(id ? { id } : {}) }).outcome,
      tell: (m: string) => rt.receive("e", "adm", m, ["#k"], {}).outcome, settle: (id: string) => rt.settle("e", "cli", id) };
  };
  // the redelivery crosses the Nack, with the id of the Job and without one
  for (const [name, id] of [["redelivery-crossing", "j"], ["redelivery-crossing-no-id", undefined]] as const) {
    const a = await run(name, true);
    const first = [a.job(id), a.tell("Nack")].join(), again = a.job(id);
    if (first !== "received,received" || again !== "received" || !a.flight().includes(a.sent[0])) return `a redelivery that crossed the Nack${id ? "" : ", without an id"}: ${first},${again}, ${a.flight().length} in flight`;
  }
  // the broker delivers again after a time of its own, whatever it has taken: the Nack of the same step stays (L0-F10)
  // (also where the Ack ends the conversation, so that the first Job may be a late one: the id tells them apart)
  for (const [name, ack] of [["redelivery-after", "Ready"], ["redelivery-after-last", "Done"]]) {
    const b = await run(name, false, ack), at = [b.job("j"), b.job("j")].join();
    if (!narrow && (at !== "received,received" || b.flight().length !== 2)) return `a redelivery after a Nack of the same step, Ack -> ${ack}: ${at}, ${b.flight().length} in flight`;
  }
  // the redelivery crosses the Ack
  const c = await run("redelivery-ack", true);
  const end = [c.job("j"), c.tell("Ack"), c.job("j")].join();
  if (end !== "received,received,received" || c.flight().length !== 1) return `a redelivery that crossed the Ack: ${end}, ${c.flight().length} in flight`;
  // and so after the instance was stored and read again
  const s = await run("redelivery-stored", true), first = [s.job("j"), s.tell("Ack")].join();
  s.stored();
  const then = s.job("j");
  if (first !== "received,received" || then !== "received" || s.flight().length !== 1) return `a redelivery that crossed the Ack, the instance stored and read again between: ${first},${then}, ${s.flight().length} in flight`;
  return null;
}

/** L0-F8, the bound: a client outside its contract that sends rejected messages for ever, with 64 settled messages it may
 *  not have taken, makes the instance no larger past one round of its states, and leaves a configuration per state (with 24 too, where the
 *  side is under `PEER_PLACES_MAX`). */
async function rejectedFlood(tmp: string, R: typeof Runtime, settled: number): Promise<string | null> {
  const n = 6, states = [...Array(n).keys()];
  const rt = new R(await loadGenerated(load(`
contract Admin { message Go  message End  protocol { initial I  I ? Go -> I  I ? End -> D } }
contract Ring {
  message A  message X  message Z
  protocol { initial S0 ${states.map((k) => ` S${k} ? A -> S${(k + 1) % n}  S${k} ! X -> S${k}  S${k} ! Z -> D`).join("")} }
}
service S { provides cli: Ring  provides adm: Admin }`, "component C for S { on cli?A { }  on adm?Go { send cli!X }  on adm?End { send cli!Z } }"), tmp, `flood-${settled}`),
  { output: (m) => { sent = m.id; } });
  let sent = "";
  for (let k = 0; k < settled; k++) { rt.receive("e", "adm", k < settled - 1 ? "Go" : "End", [], {}); rt.settle("e", "cli", sent); }
  const side = () => [...instOf(rt, "e")!.peer.values()].reduce((x, y) => (y.log.length > x.log.length ? y : x));
  let size = 0;
  for (let k = 1; k <= 200; k++) {
    if (rt.receive("e", "cli", "A", [], {}).outcome !== "rejected") return `message ${k} is not rejected`;
    if (k === n) size = JSON.stringify(side()).length;
  }
  const last = side();
  if ((!narrow && last.log.length !== settled) || last.cfg.length !== n) return `${last.cfg.length} configurations for ${n} states, with ${last.log.length} settled messages`;
  return JSON.stringify(last).length === size ? null : `the client's side has ${size} characters after ${n} rejected messages, ${JSON.stringify(last).length} after 200`;
}

/** L0-F8, the size: the same client with a large `queue` full of messages in flight. Whatever it sends, the places that the
 *  next message's configurations may take (`PEER_PLACES_MAX`), and what the instance stores, stay bounded. X leaves the
 *  client's state as it is, or moves it (then no configuration is another's next take). */
async function rejectedLarge(tmp: string, R: typeof Runtime): Promise<string | null> {
  const n = 40, queue = 256, states = [...Array(n).keys()];
  for (const [name, to] of [["ring", (k: number) => k], ["crossed", (k: number) => (k * k + 1) % 3]] as const) {
    const rt = new R(await loadGenerated(load(`
contract Admin { message Go  message End  protocol { initial I  I ? Go -> I  I ? End -> D } }
contract Ring {
  message A  message X  message Z
  queue ${queue}
  protocol { initial S0 ${states.map((k) => ` S${k} ? A -> S${(k + 1) % n}  S${k} ! X -> S${to(k)}  S${k} ! Z -> D`).join("")} }
}
service S { provides cli: Ring  provides adm: Admin }`, "component C for S { on cli?A { }  on adm?Go { send cli!X }  on adm?End { send cli!Z } }"), tmp, `large-${name}`), { output: () => {} });
    for (let k = 0; k < queue; k++) rt.receive("e", "adm", k < queue - 1 ? "Go" : "End", [], {});
    const side = () => [...instOf(rt, "e")!.peer.values()].reduce((x, y) => (y.log.length > x.log.length ? y : x));
    const before = JSON.stringify(side()).length;
    // (what is numbered up to `w` is no more told apart in `cfg`)
    const placesOf = ({ cfg, fol, log, w }: ReturnType<typeof side>) => Math.max(cfg.length * (log.filter((x) => x.n > (w ?? 0)).length + 1), fol!.length * (log.length + 1));
    // a unit turned away, which no step follows
    const unit = rt.turnedAway("e", rt.exportInstance("e"), "cli", undefined, [...Array(n + 5).keys()].map((k) => ({ msg: "A", id: `u${k}` })));
    const most = Math.max(...unit!.peer!.map(([, x]) => placesOf({ ...x, fol: x.fol ?? [] } as ReturnType<typeof side>)));
    if (most > 8_192) return `${name}: after a unit turned away, the next message may look at ${most} places`;
    for (let k = 1; k <= n + 5; k++) {
      if (rt.receive("e", "cli", "A", [], {}).outcome !== "rejected") return `${name}: message ${k} is not rejected`;
      const { cfg, fol } = side(), more = JSON.stringify(side()).length - before, places = placesOf(side());
      if (places > 8_192) return `${name}: after ${k} rejected messages, the next one may look at ${places} places (${cfg.length} and ${fol!.length} configurations)`;
      if (more > 40_000) return `${name}: after ${k} rejected messages, the client's side has ${more} characters more`;
    }
  }
  return null;
}

/** L0-F8, the size: a client that keeps its contract, with more messages in flight than a side tells apart, is taken
 *  from as any other one: its next request, sent once it took the last answer, does not wait for that answer's
 *  settlement, while the messages before are in flight, while they settle, and after. */
async function largeHeals(tmp: string, R: typeof Runtime): Promise<string | null> {
  const sent: Outbound[] = [];
  const rt = new R(await loadGenerated(load(`
contract Admin { message Go  message Answer  protocol { initial I  I ? Go -> I  I ? Answer -> I } }
contract Cli { message Ping  message Req  message Item  message Res  queue 200
  protocol { initial S  S ! Item -> T  T ! Item -> T  S ? Ping -> S  T ? Ping -> S  S ? Req -> W  T ? Req -> W  W ! Res -> S } }
service S { provides cli: Cli  provides adm: Admin }`, "component C for S { on cli?Ping { }  on cli?Req { }  on adm?Go { send cli!Item }  on adm?Answer { send cli!Res } }"), tmp, "large-heals"), { output: (o) => { sent.push(o); } });
  const got: string[] = [], say = (port: string, m: string) => { const d = rt.receive("e", port, m, [], {}); got.push(`${m} ${d.outcome}`); return d.outcome === "received"; };
  for (let k = 0; k < 91; k++) if (!say("adm", "Go")) return `Go ${k} is not taken`;
  if (!say("cli", "Ping") || !say("cli", "Req")) return got.slice(91).join(", ");
  rt.importInstance("e", structuredClone(rt.exportInstance("e")));
  const side = () => [...instOf(rt, "e")!.peer.values()].reduce((x, y) => (y.cfg.some((c) => c.e !== "I") ? y : x));
  if (side().w === undefined) return "the side was not bounded, and this checks nothing";
  for (let round = 0; round < 4; round++) {
    // (the client took all that came, Res the last; the settlements of the items come a part a round)
    if (!say("adm", "Answer") || !say("cli", "Req")) return `round ${round}: ${got.slice(91).join(", ")}`;
    for (const o of sent.filter((x) => x.msg === "Item").slice(round * 30, (round + 1) * 30)) rt.settle("e", "cli", o.id);
  }
  return side().w === undefined ? null : "with everything settled the side is still bounded";
}

/** L0-F8, an opening refused past `max` while the side is kept. The client had taken nothing of Bye when it sent A, and
 *  its host hands A again: it is at L all the time, so its B does not say that it took More. And it goes on with D
 *  instead, which the component takes for another opening: that does not say that it took Bye. And the opening
 *  that the client sends after it took Bye is refused past `max` at once, and does not settle Bye. */
/** Two services over HTTP, each the peer of the other, and no fault declared. The client's B crossed Item and More, and
 *  is deferred five times (by the network here, in the words of the wire: the server itself would take it); the client
 *  sends C behind it. A client that gave B up after its tries and sent C would have More settled though it never took it:
 *  C is sent only after B. */
async function deferredBehind(tmp: string): Promise<string | null> {
  const { serveHttp } = await import("../src/runtime/http-store.js"), http = await import("node:http");
  const cli = `contract Cli { message A  message B(v: K)  message C  message Item  message More  queue 4
  protocol { initial S  S ? A -> L  L ! Item -> I  I ! More -> M  L ? B -> W  M ? B -> Q  M ? C -> Z  W ? C -> Z } }`;
  const adm = "type K = opaque\ncontract Admin { message Go  queue 1  protocol { initial I  I ? Go -> I } }";
  const g = [await loadGenerated(load(`${adm}\n${cli}\nservice S { provides cli: Cli  provides adm: Admin }`, `component C for S { var s: int[0..3] = 0
  on cli?A { s = 1 }  on cli?B(v) { s = 0 }  on cli?C { s = 0 }
  on adm?Go { if s == 1 { s = 2  send cli!Item } else { if s == 2 { s = 3  send cli!More } } } }`), tmp, "behind-server"),
  await loadGenerated(load(`${adm}\n${cli}\nservice P { requires cli: Cli  provides adm: Admin }`, `component D for P { var n: int[0..3] = 0
  on adm?Go { if n == 0 { n = 1  send cli!A } else { if n == 1 { n = 2  send cli!B(new) } else { if n == 2 { n = 3  send cli!C } } } }
  on cli?Item { }  on cli?More { } }`), tmp, "behind-client")];
  const urls: string[] = [], saw: string[] = [], lost: string[] = [], servers: import("node:http").Server[] = [];
  let itemGone = false, moreCame = 0, waits = 0;
  const until = async (ok: () => boolean) => { for (let k = 0; k < 1000 && !ok(); k++) await new Promise((go) => setTimeout(go, 5)); return ok(); };
  // the network in front of end `to`: Item arrives once B left, B once the server sent More, and More gets no answer
  // until B was deferred five times, more than the client's tries
  const net = async (to: 0 | 1) => {
    const srv = http.createServer((req, res) => {
      const xs: Buffer[] = [];
      req.on("data", (x: Buffer) => xs.push(x));
      req.on("end", async () => {
        const m = req.url!.split("/").pop()!;
        if (m === "Item") await until(() => itemGone);
        if (m === "B") { itemGone = true; await until(() => moreCame > 0); }
        if (m === "More" && ++moreCame && waits < 5) { req.socket.destroy(); return; }
        if (m === "B" && waits < 5) { waits++; res.writeHead(503, { "content-type": "application/json", "retry-after": "0" }).end('{"outcome":"deferred","reason":"receipt"}'); return; }
        const pass = ["message-id", "idempotency-key"].map((h) => [h, String(req.headers[h])]);
        const a = await fetch(urls[to] + req.url, { method: "POST", headers: { "content-type": "application/json", ...Object.fromEntries(pass) }, body: Buffer.concat(xs) }), text = await a.text();
        const how = (JSON.parse(text) as { outcome: string }).outcome;
        saw.push(`${m} ${how}`);
        res.writeHead(a.status, { "content-type": "application/json", "retry-after": "0" }).end(text);
      });
    });
    servers.push(srv);
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
    return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  };
  const onLost = (o: Outbound) => { lost.push(o.msg); };
  const server = await serveHttp(g[0], {}, { peers: { cli: await net(1) }, attempts: 1000, retryDelay: 20, onLost }), client = await serveHttp(g[1], {}, { peers: { cli: await net(0) }, retryDelay: 20, onLost });
  urls.push(server.url, client.url);
  try {
    client.runtime.receive("e", "adm", "Go", [], { id: "1" });
    await client.idle();
    for (const id of ["1", "2"]) server.runtime.receive("e", "adm", "Go", [], { id });
    for (const id of ["2", "3"]) client.runtime.receive("e", "adm", "Go", [], { id });
    // (the servers try again a thousand times: with a message missing, idle would come long after)
    if (!await until(() => saw.length === 5)) return `five messages were to be taken: B deferred ${waits} times, then ${saw.join(", ") || "none"}; given up: ${lost.join() || "none"}`;
    await Promise.all([server.idle(), client.idle()]);
  } finally { await Promise.all([server.close(), client.close()]); for (const x of servers) { x.closeAllConnections(); x.close(); } }
  const at = (m: string) => saw.findIndex((x) => x.startsWith(`${m} `));
  return waits === 5 && !lost.length && at("More") >= 0 && at("B") >= 0 && at("B") < at("C") ? null : `B deferred ${waits} times, then ${saw.join(", ")}; given up: ${lost.join() || "none"}`;
}
async function refusedOpening(tmp: string, R: typeof Runtime): Promise<string | null> {
  type M = [string, string, string];
  const again: M[] = [["S0", "C", "K"], ["K", "!Bye", "E"], ["K", "A", "L"], ["S0", "A", "L"], ["L", "A", "M"], ["M", "!More", "N"], ["N", "B", "F"], ["L", "!More", "V"], ["L", "B", "F"], ["V", "B", "F"], ["F", "!Y", "E"]];
  const on: M[] = [["S0", "C", "K"], ["K", "!Bye", "E"], ["K", "A", "L"], ["S0", "A", "L"], ["L", "D", "M"], ["M", "B", "F"], ["M", "!Y", "E"], ["F", "!Y", "E"], ["S0", "D", "V"], ["V", "!More", "N"], ["N", "B", "F"]];
  const after = on.filter((x) => x[0] !== "K" || x[1] !== "A");
  for (const [name, mv, third] of [["again", again, "A"], ["on", on, "D"], ["after", after, ""]] as const) {
    const st = [...new Set(mv.flatMap((x) => [x[0], x[2]]))], at = (s: string) => st.indexOf(s), its = ["C", "A", "B", "D"].filter((m) => mv.some((x) => x[1] === m)), mine = ["Bye", "More", "Y"];
    const go = (x: M) => `${x[2] === "E" ? "remove st[k]" : `st[k] = { s: ${at(x[2])} }`} ${x[1][0] === "!" ? `send cli[k]${x[1]}` : ""}`;
    const body = (m: string) => {
      const xs = mv.filter((x) => x[1] === m), o = xs.find((x) => x[0] === "S0");
      return `if k in st { ${xs.filter((x) => x !== o).reduceRight((rest, x) => `if st[k].s == ${at(x[0])} { ${go(x)} }${rest && ` else { ${rest} }`}`, "")} }${o ? ` else { ${go(o)} }` : ""}`;
    };
    const sent: Outbound[] = [];
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Admin { ${mine.map((m) => `message T${m}(k: K)`).join("  ")}  queue 1  protocol { initial I ${mine.map((m) => ` I ? T${m} -> I`).join("")} } }
contract Cli { key k: K  ${[...its, ...mine].map((m) => `message ${m}`).join("  ")}  queue 2
  protocol { initial S0 ${mv.map((x) => ` ${x[0]} ${x[1][0] === "!" ? x[1].replace("!", "! ") : `? ${x[1]}`} -> ${x[2]}`).join("")} } }
service S { provides cli: Cli max 1  provides adm: Admin }`, `component C for S { var st: map K -> { s: int[0..9] } max 2
${its.map((m) => `  on cli[k]?${m} { ${body(m)} }`).join("\n")}
${mine.map((m) => `  on adm?T${m}(k) { ${body(`!${m}`)} }`).join("\n")} }`), tmp, `refused-${name}`), { output: (o) => { sent.push(o); } });
    const say = (m: string, key: string) => { const d = rt.receive("e", "cli", m, [], { key }); return `${d.outcome}${d.reason ? `/${d.reason}` : ""}`; }, adm = (m: string, k: string) => rt.receive("e", "adm", m, [k], {}).outcome;
    const got = [say("C", "#a"), adm("TBye", "#a"), say("C", "#b"), say("A", "#a")];
    if (!third) {
      if (got.join() !== "received,received,received,refused" || !rt.snapshot("e").in_flight["cli[#a]"]?.includes(sent[0].id)) return `an opening past max sent after Bye was taken: ${got.join()}, or Bye is settled`;
      continue;
    }
    got.push(adm("TBye", "#b"), say(third, "#a"));
    if (third === "D" && !rt.snapshot("e").in_flight["cli[#a]"]?.includes(sent[0].id)) return "an opening refused past max, then D: Bye is settled, and its client has not taken it";
    rt.settle("e", "cli", sent[0].id);
    got.push(adm("TMore", "#a"));
    say("B", "#a");
    if (got.join() !== "received,received,received,refused,received,received,received") return `an opening refused past max, then ${third}: ${got.join()}`;
    if (!rt.snapshot("e").in_flight["cli[#a]"]?.includes(sent.find((o) => o.msg === "More")!.id)) return `an opening refused past max, then ${third}: More is settled, and its client has not taken it`;
  }
  return null;
}

/** L0-F8, a start that is no wider than it must be: in the first conversation of a key a client takes the answer and
 *  sends its next message, which does not wait for that answer's settlement; on a port with an instance per key too,
 *  and on one the component requires. */
async function firstConversation(tmp: string, R: typeof Runtime): Promise<string | null> {
  for (const [name, side, per] of [["keyed", "provides", false], ["instance", "provides", true], ["required", "requires", false]] as const) {
    const [q, x] = side === "provides" ? ["?", "!"] : ["!", "?"], cli = per ? "cli" : "cli[k]";
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Cli { key k: K  message Ask  message Offer  message Accept  queue 1
  protocol { initial S0  S0 ${q} Ask -> L  L ${x} Offer -> M  M ${q} Accept -> E } }
service S { ${side} cli: Cli${per ? "" : " max 2"} }`, `component C for S${per ? " per one: K" : ""} { on ${cli}?Ask { send ${cli}!Offer }  on ${cli}?Accept { } }`), tmp, `first-${name}`), { output: () => {}, instanceKey: () => "#a" });
    const say = (m: string) => { const d = rt.receive("e", "cli", m, [], { id: m, ...(per ? {} : { key: "#a" }) }); return `${d.outcome}${d.reason ? `/${d.reason}` : ""}`; };
    const got = [say("Ask"), say("Accept")].join();
    if (got !== "received,received") return `the first conversation of a key, ${name}: ${got}`;
  }
  // Q is taken at S1, in a unit too (L0-F16: it is not turned away for another message of it): no client can be at T while
  // the component is at M, and take X, which ends the conversation, to be at P
  const rt = new R(await loadGenerated(load(`type K = opaque
contract Cli { key k: K  message A  message Q  message Z  message X  queue 2
  protocol { initial S0  S0 ? A -> S1  S1 ? Q -> S2  S1 ? Z -> M  S2 ? Z -> T  T ! X -> P  M ! X -> E  P ? A -> P } }
service S { provides cli: Cli max 1 }`, "component C for S { on cli[k]?A { }  on cli[k]?Q { }  on cli[k]?Z { } }"), tmp, "first-units"), { output: () => {} });
  const set = (rt as unknown as Points).peerStarts(0).map((c) => c.e).sort().join();
  if (set !== "S0") return `a conversation starts from ${set}, and the client is at S0`;
  return null;
}

/** L0-F8, the work of a start (`PEER_START_WORK`): past it at every length the start is the widest, a state each and
 *  every kind to take; at a length that has room for the contract it is not. */
async function startWork(tmp: string, R: typeof Runtime): Promise<string | null> {
  for (const [states, kinds, wide] of [[8, 40, true], [2, 100, true], [3, 6, false]] as const) {
    const xs = [...Array(kinds).keys()].map((k) => `X${k}`), on = [...Array(states).keys()].map((k) => `S${k + 1}`), next = (k: number) => on[(k + 1) % states];
    const rt = new R(await loadGenerated(load(`type K = opaque
contract Cli { key k: K  message A  message N  message Q  ${xs.map((m) => `message ${m}`).join("  ")}  queue 2
  protocol { initial S0  S0 ? A -> S1 ${on.map((s, k) => ` ${s} ? Q -> E  ${s} ? N -> ${next(k)}${xs.map((m) => `  ${s} ! ${m} -> ${next(k)}`).join("")}`).join("")} } }
service S { provides cli: Cli max 1 }`, "component C for S { on cli[k]?A { }  on cli[k]?N { }  on cli[k]?Q { } }"), tmp, `work-${states}-${kinds}`), { output: () => {} });
    const set = (rt as unknown as Points).peerStarts(0), widest = set.length === states + 2 && set.every((c) => c.f.length === kinds + 3);
    if (widest !== wide) return `a contract of ${states} states and ${kinds} kinds the component sends: its start is ${widest ? "" : "not "}the widest`;
  }
  // L0-F14, rule 8 of the set: the peer in the initial state may turn an opening away, and take a later one. Without it the
  // set of this contract lacks S3 (no walk of `startWalks` needs it: the set is wider than the walks)
  const turns = new R(await loadGenerated(load(`type K = opaque
contract C { key k: K  message A  message B  message X  message Y  queue 2
  protocol { initial S0  S0 ! X -> S3  S0 ! Y -> S4  S3 ? A -> S5  S3 ? B -> S5  S3 ! Y -> S3  S4 ? B -> S4 } }
service S { provides c: C max 1 }`, "component D for S { on c[k]?A { }  on c[k]?B { } }"), tmp, "start-turns"), { output: () => {} });
  const at = (turns as unknown as Points).peerStarts(0).map((c) => c.e).sort().join();
  if (at !== "S0,S3,S4") return `the start of a contract whose peer may turn an opening away is ${at}, and not S0,S3,S4`;
  return null;
}

interface Points { peerStarts(i: number): Conf[] }
/** L0-F8, `Start(i)` against walks of the two sides of a contract written here apart from the runtime: a component and a
 *  peer that keep it, the messages of the component on their way in order, closes, rejections, refusals, copies, a
 *  broker's redeliveries, timeouts and the faults of the port. What a timeout discarded, at either end, comes at any time
 *  after, behind newer messages too, or never. Wherever the peer sends next after a time without a
 *  conversation, a point of the set holds its state, and what it has not taken. */
async function startWalks(tmp: string, R: typeof Runtime): Promise<string | null> {
  const FORMS = ["", "time", "dedup", "dup", "loss", "reorder", "broker", "both", "dead", "timeout", "peer"] as const;
  let checked = 0, left = 0;
  const played: Record<string, number> = {};
  // (the written ones first, since most mutations of the start fail there)
  const written = [245, 246, 247, 248, 278, 308];
  for (const seed of [...written, ...Array.from({ length: 308 }, (_x, k) => k + 1).filter((k) => !written.includes(k))]) {
    const rnd = rng(7000 + seed), int = (k: number) => Math.floor(rnd() * k), letter = seed === 308, late = seed > 277 && !letter, ends = seed > 247 && !letter, fixed = seed > 244 && !ends && !letter, wide = seed > 240 && !fixed && !ends && !letter, form = letter ? "dead" : late ? "peer" : ends ? "timeout" : seed === 247 ? "" : fixed ? "time" : seed > 96 && !wide ? (["time", "broker", "dead"] as const)[seed % 3] : FORMS[seed % 9], broker = form === "broker" || form === "dead", timed = fixed || seed % 2 ? "B" : "A", window = seed === 246 ? "(t: Day[0..1])" : "(t: time[0ms..1ms])";
    const states = wide ? 16 : 3 + int(3), its = fixed ? ["A", "B", "C"] : ["A", "B"], mine = seed === 247 ? ["X", "Y", "W"] : wide ? [...Array(14).keys()].map((k) => `X${k}`) : broker ? ["Ack", "Nack"] : ["X", "Y"], end = states - 1;
    const moves = [...Array(end).keys()].flatMap((from) => [...its, ...mine].flatMap((m) =>
      (rnd() < (wide ? 0.8 : 0.5) && !(from === 0 && !its.includes(m) && form !== "both") && !(broker && !its.includes(m) && !from)
        ? [{ from, m, to: rnd() < (wide ? 0.05 : 0.4) ? end : int(end) }] : [])));
    if (broker) for (const m of mine) if (!moves.some((x) => x.m === m)) moves.push({ from: 1 + int(end - 1), m, to: int(states) });
    // B taken after three messages that its peer had not taken: only then is the peer in S7 with the last of them to take
    if (seed === 247) moves.splice(0, moves.length, { from: 0, m: "A", to: 1 }, { from: 1, m: "X", to: 2 }, { from: 2, m: "Y", to: 3 }, { from: 3, m: "W", to: 4 }, { from: 4, m: "B", to: 8 }, { from: 1, m: "B", to: 5 }, { from: 5, m: "X", to: 6 }, { from: 6, m: "Y", to: 7 }, { from: 7, m: "A", to: 8 });
    // B late, then C taken where B was not, then X: only then is the peer in S3 with X to take and no conversation
    else if (fixed) moves.splice(0, moves.length, { from: 0, m: "A", to: 1 }, { from: 1, m: "B", to: 2 }, { from: 1, m: "C", to: 4 }, { from: 2, m: "C", to: 3 }, { from: 3, m: "A", to: 5 }, { from: 4, m: "X", to: 6 });
    // X and Y in flight at the timeout: the peer never took X, and Y after it, so it is in S5, and sends B
    else if (seed === 248) moves.splice(0, moves.length, { from: 2, m: "X", to: 3 }, { from: 0, m: "A", to: 1 }, { from: 1, m: "X", to: 2 }, { from: 3, m: "B", to: 7 }, { from: 2, m: "Y", to: 4 }, { from: 4, m: "B", to: 7 }, { from: 0, m: "Y", to: 5 }, { from: 5, m: "B", to: 7 });
    // B on its way at the peer's timeout: it opens a conversation that the peer, which is in S0, has not begun
    else if (seed === 278) moves.splice(0, moves.length, { from: 1, m: "B", to: 2 }, { from: 0, m: "A", to: 1 }, { from: 1, m: "X", to: 4 }, { from: 0, m: "B", to: 3 }, { from: 3, m: "Y", to: 4 }, { from: 2, m: "X", to: 4 });
    // the dead letter leads to S2, which ends no conversation in the contract: the peer sends the next A from there
    else if (letter) moves.splice(0, moves.length, { from: 0, m: "A", to: 1 }, { from: 1, m: "Nack", to: 2 }, { from: 1, m: "Ack", to: 3 }, { from: 2, m: "A", to: 1 });
    if (!moves.some((x) => x.from === 0 && x.m === "A")) moves.unshift({ from: 0, m: "A", to: 1 });
    // (a broker's contract takes no message while the last one has no answer: `type.broker_second_message`)
    if (broker) for (const x of moves) if (its.includes(x.m) && x.to === 0) x.to = 1; // (nor in the initial state, where one always may come)
    for (let k = 0; broker && k >= 0;) {
      const seen = new Set([0]), open = new Set<number>(), todo: [number, boolean][] = [[0, false]];
      for (const [s, was] of todo) for (const x of moves) if (x.from === s) {
        const owes = its.includes(x.m), set = owes ? open : seen; // (its own messages are Ack and Nack)
        if (!was || !owes) if (!set.has(x.to)) { set.add(x.to); todo.push([x.to, owes]); }
      }
      k = moves.findIndex((x) => its.includes(x.m) && open.has(x.from));
      if (k >= 0) moves.splice(k, 1);
    }
    // (and it has both answers: where the move to the state of one went, the first answer that is reached gets the other beside it)
    if (broker) for (const m of mine) {
      const live = new Set([0]);
      for (const x of live) for (const y of moves) if (y.from === x) live.add(y.to);
      if (!moves.some((x) => x.m === m && live.has(x.from))) moves.push({ from: moves.find((x) => mine.includes(x.m) && live.has(x.from))?.from ?? moves.find((x) => x.from === 0)!.to, m, to: end });
    }
    // (what no state reaches is no part of the contract)
    const live = new Set([0]);
    for (const x of live) for (const y of moves) if (y.from === x) live.add(y.to);
    const on = moves.filter((x) => live.has(x.from)), used = [...its, ...mine].filter((m) => on.some((x) => x.m === m));
    // the state whose contract timeout ends the conversation, which its peer is not told (`late`: it is the peer's, and the
    // component is not told)
    const after = ends ? on.find((x) => x.to && on.some((y) => y.from === x.to))?.to : undefined;
    if (ends && after === undefined) { left++; continue; }
    const svc = `type K = opaque${seed === 246 ? "\ntype Day = date 1d in @2027-01-01 .. @2027-01-10 zone +00:00" : ""}
contract Cli {
  key k: K
${used.map((m) => `  message ${m}${form === "time" && m === timed ? window : ""}`).join("\n")}${ends ? "\n  message Late" : ""}
  queue 2
  protocol { initial S0 ${on.map((x) => ` S${x.from} ${its.includes(x.m) ? "?" : "!"} ${x.m} -> S${x.to}`).join("")}${ends ? ` S${after} after 1ms ${late ? "!" : "?"} Late -> E` : ""} }
}
service S { provides cli: Cli max 1${form === "dedup" ? " dedup" : ""}${form === "time" || ends ? "  time { timer lag 1ms }" : ""}${["dup", "loss", "reorder"].includes(form) ? `  faults { ${form} 1 on cli }` : form === "broker" ? "  faults { redeliver on cli }" : form === "dead" ? "  faults { redeliver on cli, dead_letter 1 on cli }" : ""} }`;
    const comp = `component C for S { ${used.filter((m) => its.includes(m)).map((m) => `on cli[k]?${m}${form === "time" && m === timed ? "(t)" : ""} { }`).join("  ")}${ends && !late ? "  on cli[k]?Late { }" : ""} }`;
    let pair: Pair;
    try { pair = load(svc, comp); } catch (e) { if (fixed) throw e; if (process.env.L0_DEBUG) console.log(form, (e as Error).message); left++; continue; }
    const rt = new R(await loadGenerated(pair, tmp, `start-${seed}`), { output: () => {} });
    const set = (rt as unknown as Points).peerStarts(0);
    played[form] = (played[form] ?? 0) + 1;
    const to = (s: number, m: string) => { const t = on.find((x) => x.from === s && x.m === m)?.to; return t === undefined ? undefined : t !== 0 && !on.some((x) => x.from === t) ? -1 : t; };
    const state = (t: number) => (t === -1 ? 0 : t);
    const copies = form === "dedup" || form === "dup", ordered = form !== "reorder";
    for (let w = 0; w < (seed === 247 ? 400 : 60); w++) {
      // m: the component's state (-1: no conversation); e: the peer's; y: what it has not taken; u: what it sent before
      // (g: what a timeout of the component discarded, and the peer has not taken; `u` has what one of the peer discarded)
      let m = -1, e = 0, y: string[] = [], u: string[] = [], g: string[] = [];
      // the message a broker may deliver again, and the redelivery that is on its way
      let owed: string | null = null, again: string | null = null;
      // while no message of the conversation that is open was passed: what is left of `y` from before it, and `u` then
      let old: { left: number; u: string[] } | null = null;
      const trail: string[] = [];
      const check = (left: string[], u0: string[]): string | null => {
        checked++;
        left = [...left, ...g];
        const ok = set.some((c) => c.e === `S${e}` && holds(c.f, left) && holds(c.u, u0));
        // (with a `dup` budget the takes of `f` are among the moves the runtime counts anyway)
        return ok ? null : `${pair.service.name} ${form || "ordered"}, contract ${seed}: the peer is in S${e} with ${left.join() || "nothing"} to take${u0.length ? ` and ${u0} sent before` : ""}, which no point of the start holds (${set.map((c) => `${c.e}{${c.f}}{${c.u}}`).join(" ")}); ${trail.join(" ")}`;
      };
      for (let k = 0; k < (wide ? 40 : 30); k++) {
        const at = state(m), acts: (() => string | null)[] = [];
        const go = (name: string, f: () => string | null | void) => acts.push(() => { trail.push(name); return f() ?? null; });
        const opened = () => { if (m === -1) old = { left: y.length, u: [...u] }; };
        for (const x of mine) if (to(at, x) !== undefined) go(`!${x}`, () => {
          opened(); y.push(x); m = to(at, x)!;
          // (a Nack after the answer is no dead letter)
          if (form === "dead" && x === "Nack" && owed) m = -1;
          if (x === "Ack" || form === "dead") owed = null;
        });
        for (const [j, x] of (ordered ? y.slice(0, 1) : y).entries()) {
          const pass = (moved: boolean) => {
            if (old && j < old.left) old.left--;
            // (a message of the conversation is passed next: the point is before it)
            else if (old) { const d = old.left && !ordered ? null : check(y.slice(0, old.left), old.u); old = null; if (d) return d; }
            y = y.filter((_z, q) => q !== j);
            if (moved) { const t = to(e, x); if (t !== undefined) e = state(t); }
            // (what the transport gave up may still come: L0-F19)
            else if (form === "loss") g = [...g, x];
            return null;
          };
          go(`take ${x}`, () => pass(true));
          // (a peer at its own `max` refuses an opening; one whose timeout ended the conversation may drop what was in it)
          if (form === "loss" || late || !e) go(`${form === "loss" ? "lose" : "turn away"} ${x}`, () => pass(false));
        }
        if (form === "broker" && owed && !again && !y.length && to(e, owed) === undefined) go(`${owed} again leaves`, () => { again = owed; });
        if (late && e === after) go("the peer's timeout", () => { e = 0; });
        if (!late && m >= 0 && at === after) go("the timeout", () => { m = -1; g = [...g, ...y]; y = []; old = { left: 0, u: old?.u ?? [...u] }; });
        for (const x of new Set(g)) go(`take ${x} from before`, () => { g = g.filter((_z, q) => q !== g.indexOf(x)); const t = to(e, x); if (t !== undefined) e = state(t); });
        if (again) go(`${again} again`, () => { const x = again!, t = to(at, x); again = null; if (t !== undefined) { opened(); m = t; owed = x; } });
        // (a queue keeps its order: what the peer sends later comes after it)
        for (const x of again ? [] : its) {
          const mt = to(at, x), et = to(e, x);
          if (et !== undefined) {
            const turned = mt === undefined || form === "loss" || (form === "time" && x === timed) || m === -1;
            // the peer's next send: its point is here
            const point = (opens: boolean) => (old ? check(y.slice(0, old.left), old.u) : opens && m === -1 ? check(y, u) : null);
            if (mt !== undefined) go(`?${x}`, () => { const d = point(true); if (d) return d; e = state(et); m = mt; old = null; owed = x; });
            if (turned) go(`?${x} not taken`, () => { const d = m === -1 ? null : point(false); if (d) return d; if (m !== -1) old = null; e = state(et); if (form === "loss") u.push(x); });
            if (!ordered) go(`${x} on its way`, () => { const d = point(false); if (d) return d; old = null; e = state(et); u.push(x); });
            if (late && et === after) go(`${x} on its way, and the peer's timeout`, () => { const d = point(false); if (d) return d; old = null; e = 0; u.push(x); });
          }
          if (mt !== undefined && copies) go(`?${x} a copy`, () => { opened(); m = mt; });
          if (mt !== undefined && u.includes(x)) go(`?${x} from before`, () => { const d = m === -1 && !ordered ? check(y, u) : null; if (ordered) opened(); m = mt; u = u.filter((_z, q) => q !== u.indexOf(x)); return d; });
        }
        if (!acts.length) break;
        const d = acts[int(acts.length)]();
        if (d) return d;
      }
    }
  }
  if (process.env.L0_DEBUG) console.log(`${Object.values(played).reduce((x, y) => x + y)} contracts, ${left} left out, ${checked} points`);
  const few = FORMS.filter((x) => (played[x] ?? 0) < 6);
  if (few.length) return `fewer than 6 contracts were played with ${few.map((x) => x || "no fault").join(", ")}`;
  return checked < 2000 ? `only ${checked} points were compared` : null;
}

/** L0-F8, the bound: messages of 8 kinds settle, and the client's own go on arriving. Counted: at most a configuration per
 *  state and place in the log, for a client the runtime takes every message of and for one whose messages it rejects; and
 *  for one that sends less, so that its side is under `PEER_PLACES_MAX`, one for each state and place. */
async function subsets(tmp: string, R: typeof Runtime): Promise<string | null> {
  const xs = [...Array(8).keys()], kinds = xs.map((k) => `message X${k}`).join("  ");
  const shapes: [string, number, string][] = [
    ["taken", 1, `initial S  S ? Ping -> S ${xs.map((k) => ` S ! X${k} -> S`).join("")}`],
    ["rejected", 5, `initial S  S ? Ping -> Q0 ${xs.map((k) => ` S ! X${k} -> P  P ! X${k} -> P`).join("")}
      ${[0, 1, 2].map((q) => ` Q${q} ? Ping -> Q${Math.min(q + 1, 2)} ${xs.map((k) => ` Q${q} ! X${k} -> Q0`).join("")}`).join("")}`],
  ];
  for (const [name, states, protocol, each] of [...shapes.map((x) => [...x, 1] as const), ["taken, one in 15", 3, `initial S  S ? Ping -> S  T ? Ping -> U  U ? Ping -> U ${xs.map((k) => ` S ! X${k} -> T  T ! X${k} -> S  U ! X${k} -> S`).join("")}`, 15] as const]) {
    let sent = "", worst = 0, l = 0;
    const rt = new R(await loadGenerated(load(`
contract Admin { ${xs.map((k) => `message G${k}`).join("  ")}  queue 2  protocol { initial I ${xs.map((k) => ` I ? G${k} -> I`).join("")} } }
contract Ticks { ${kinds}  message Ping  queue 2  protocol { ${protocol} } }
service S { provides cli: Ticks  provides adm: Admin }`, `component C for S { on cli?Ping { } ${xs.map((k) => ` on adm?G${k} { send cli!X${k} }`).join("")} }`), tmp, `subsets-${name}-${each}`), { output: (m) => { sent = m.id; } });
    for (let k = 0; k < 64 + 14 + (each > 1 ? 40 : 0); k++) {
      rt.receive("e", "adm", `G${k % 8}`, [], { id: `g${k}` });
      rt.settle("e", "cli", sent);
      if (k % each) continue;
      const got = rt.receive("e", "cli", "Ping", [], { id: `p${k}` }).outcome, want = name === "rejected" ? "rejected" : "received";
      if (got !== want && k) return `${name}: message ${k} is ${got}`;
      const side = [...instOf(rt, "e")!.peer.values()].reduce((x, y) => (y.log.length > x.log.length ? y : x));
      worst = Math.max(worst, side.cfg.length, side.fol?.length ?? 0);
      l = Math.max(l, side.log.length);
      const places = new Set(side.cfg.map((c) => JSON.stringify([c.e, c.p, c.u])));
      if (places.size !== side.cfg.length) return `${name}: ${side.cfg.length} configurations at ${places.size} places, after message ${k}`;
    }
    // (what a bounded side had settled leaves its log)
    if (l !== 64 && !narrow) return `${name}: the log holds ${l} messages, not 64`;
    if (worst > states * (l + 1)) return `${name}: ${worst} configurations, more than ${states} states times ${l + 1} places in the log`;
  }
  return null;
}

/** L0-F8, L0-F9: the client whose second A crossed Bye sends B while More is in flight: it is taken at once, and More,
 *  which the client may not have taken, stays in flight until it settles. */
async function closedToTheEnd(tmp: string, R: typeof Runtime): Promise<string | null> {
  const sent: Outbound[] = [];
  const rt = new R(await loadGenerated(load(closedSvc(), closedComp()), tmp, "closed-end"), { output: (o) => { sent.push(o); } });
  const say = (msg: string, id: string) => rt.receive("e", "cli", msg, [], { id, key: "#a" }), adm = (msg: string) => rt.receive("e", "adm", msg, ["#a"], { id: msg }).outcome;
  const settle = (msg: string) => rt.settle("e", "cli", sent.find((o) => o.msg === msg)!.id);
  const got: string[] = [say("A", "a1").outcome, adm("Close")];
  settle("Bye");
  got.push(say("A", "a2").outcome, adm("Tell"));
  got.push(say("B", "b").outcome, `${rt.snapshot("e").in_flight["cli[#a]"]?.filter((id) => id === sent.find((o) => o.msg === "More")!.id).length}`);
  settle("More");
  const want = "received,received,received,received,received,1";
  return got.join() === want ? null : `${got.join()} and not ${want}`;
}

/** The same over HTTP, where the client's answer to More is its settlement: B gets 200 while the client holds that
 *  answer. */
async function closedOverHttp(tmp: string): Promise<string | null> {
  const { serveHttp } = await import("../src/runtime/http-store.js"), http = await import("node:http");
  let release = () => {}, came = () => {};
  const held = new Promise<void>((ok) => { release = ok; }), more = new Promise<void>((ok) => { came = ok; });
  const client = http.createServer((req, res) => {
    req.resume();
    req.on("end", async () => { if (req.url!.endsWith("/More")) { came(); await held; } res.writeHead(200).end("{}"); });
  });
  await new Promise<void>((ok) => client.listen(0, "127.0.0.1", ok));
  const h = await serveHttp(await loadGenerated(load(closedSvc(), closedComp()), tmp, "closed-http"), {}, { peers: { cli: `http://127.0.0.1:${(client.address() as { port: number }).port}` } });
  const post = async (port: string, msg: string, id: string, body: object) => {
    const r = await fetch(`${h.url}/v0/e/${port}/${msg}`, { method: "POST", headers: { "content-type": "application/json", "message-id": id, ...(port === "cli" ? { "conversation-key": "#a" } : {}) }, body: JSON.stringify(body) });
    const got = await r.json() as { outcome?: string };
    return `${r.status} ${got.outcome}${r.headers.get("retry-after") ? ` retry ${r.headers.get("retry-after")}` : ""}`;
  };
  try {
    const got = [await post("cli", "A", "a1", {}), await post("adm", "Close", "c", { k: "#a" })];
    await h.idle();
    got.push(await post("cli", "A", "a2", {}), await post("adm", "Tell", "t", { k: "#a" }));
    await Promise.race([more, new Promise((_r, no) => setTimeout(() => no(new Error("More did not reach the client within 10 s")), 10_000).unref())]);
    got.push(await post("cli", "B", "b", {}), `${h.runtime.snapshot("e").in_flight["cli[#a]"]?.length} in flight`);
    release();
    await h.idle();
    const want = `${"200 received,".repeat(5)}1 in flight`;
    return got.join() === want ? null : `${got.join()} and not ${want}`;
  } catch (e) { return `threw ${(e as Error).message}`; } finally { release(); await h.close(); client.close(); }
}

/** L0-F23 over HTTP: a client whose answer was lost sends the same request again, named by either header or by both. It is no
 *  second M, which the client would send only after it took X: X stays in flight, and Y has no room. */
async function sentAgain(tmp: string, H?: typeof import("../src/runtime/http-store.js")): Promise<string | null> {
  const { serveHttp, serveDurable } = H ?? await import("../src/runtime/http-store.js"), { MemoryStore } = await import("../src/runtime/store/memory.js"), http = await import("node:http");
  // (a program with a read or a sender has an adapter of its own, and so has a host with `authenticate` or `cors`)
  const make = (read: boolean, sender: boolean) => loadGenerated(load(`type K = opaque
contract Q { key k: K  message A  message M  message X  message Y  order none  queue 1  protocol { initial S0  S0 ? A -> S1  S1 ? M -> T1  T1 ! X -> T2  T2 ? M -> T3  T3 ! Y -> E }${read ? "  read N: int[0..1]" : ""} }
contract Adm { message TX(k: K)  message TY(k: K)  queue 9  protocol { initial I  I ? TX -> I  I ? TY -> I } }
service V { provides cli: Q${sender ? " from K" : ""} max 3  provides adm: Adm${sender ? `  allow { cli?A by any  cli?M by any${read ? "  cli@N by any" : ""} }` : ""} }`, `component C for V { ${read ? "read N = 0  " : ""}on cli[k]?A { }  on cli[k]?M { }  on adm?TX(k) { send cli[k]!X }  on adm?TY(k) { send cli[k]!Y } }`), tmp, `sent-again-${read}-${sender}`);
  const plain = await make(false, false), read = await make(true, false), sender = await make(false, true), authenticate = () => "#s";
  const client = http.createServer((q) => { q.resume(); }); // (X is on its way: it is not answered)
  await new Promise<void>((ok) => client.listen(0, "127.0.0.1", ok));
  const peers = { cli: `http://127.0.0.1:${(client.address() as { port: number }).port}` };
  try {
    for (const [what, durable, g, o] of [["serveHttp", false, plain, {}], ["serveHttp with `authenticate`", false, plain, { authenticate }], ["serveHttp with `cors`", false, plain, { cors: { origins: ["http://localhost:5173"] as string[] } }],
      ["serveHttp of a program with a read", false, read, {}], ["serveHttp of a program with a sender", false, sender, { authenticate }], ["serveDurable", true, plain, {}], ["serveDurable with `authenticate`", true, plain, { authenticate }]] as const) for (const names of [["message-id"], ["idempotency-key"], ["message-id", "idempotency-key"]]) {
      const h = !durable ? await serveHttp(g, { onNotice: () => {} }, { peers, onLost: () => {}, ...o } as never) : await serveDurable(g, { store: new MemoryStore(), generation: 1, peerAuth: "none", peers, onNotice: () => {}, onBreach: () => {}, ...o } as never);
      const post = async (at: string, id: string, body: object, headers = Object.fromEntries(names.map((n) => [n, id]))) => {
        const r = await fetch(`${h.url}/v0/e/${at}`, { method: "POST", headers: { "content-type": "application/json", ...(at.startsWith("cli") ? { "conversation-key": "#a" } : {}), ...headers }, body: JSON.stringify(body) });
        await r.text();
        return `${r.status}${r.headers.get("idempotent-replayed") ? " replayed" : ""}`;
      };
      try {
        const got = [await post("cli/A", "a", {}), await post("cli/M", "m", {}), await post("adm/TX", "t", { k: "#a" }), await post("cli/M", "m", {}), await post("adm/TY", "u", { k: "#a" }), await post("cli/M", "n", {}, { "message-id": "n", "idempotency-key": "o" })].join();
        if (got !== "200,200,200,200 replayed,500,400") return `${what}, a request named by ${names.join(" and ")} and sent again: A, M, TX, M again, TY, and one with two names: ${got}`;
      } finally { client.closeAllConnections(); await h.close(); }
    }
    return null;
  } finally { client.closeAllConnections(); client.close(); }
}

/** L0-F23 over HTTP, item9-proof.md 3.11, 8: a request sent again with its value in another form of the wire is the same request, in each adapter, for each
 *  type, also once the clock and the counter have moved out of the value's window; one with another value is not, where the adapter compares
 *  (`serveDurable` with neither reads, senders, `authenticate` nor `cors` keeps no content). An empty name is none. */
async function sameRequest(tmp: string, H?: typeof import("../src/runtime/http-store.js")): Promise<string | null> {
  const { serveHttp, serveDurable } = H ?? await import("../src/runtime/http-store.js"), { MemoryStore } = await import("../src/runtime/store/memory.js"), t0 = Date.UTC(2027, 0, 2);
  // (the forms of one value, another value, and a text that is none, but is how the component has the first)
  const types: [what: string, decl: string, type: string, forms: string[], other: string, none?: string][] = [
    ["int", "", "int[-9..9]", ["1", "1.0", "10e-1"], "2"], ["int zero", "", "int[-9..9]", ["0", "-0", "-0.0"], "1"], ["bool", "", "bool", ["true", " true "], "false"],
    ["enum", "type E = enum { Red, Blue }", "E", ['"Red"', '"\\u0052ed"'], '"Blue"'], ["opaque", "type K = opaque", "K", ['"#\u00e9"', '"#\\u00e9"'], '"#e\u0301"'],
    ["ordered", "type O = ordered", "O", ["12.5", '"12.5"', '"12.50"', "1.25e1"], "12.25", '"~12.5"'], ["ordered, large", "type O = ordered", "O", ['"9007199254740993"', '"9007199254740993.0"'], '"9007199254740992"'],
    ["date", "type D = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00", "D", ['"2027-01-02"', '"2027-01-02T00:00"', '"@2027-01-02T00:00:00.000"'], '"2027-01-03"', "1"],
    ["date with an offset", "type D = date 1h in @2027-01-01T00:00 .. @2027-01-04T00:00 zone -03:00", "D", ['"2027-01-02T09:00"', '"2027-01-02T09:00:00"', '"2027-01-02T09:00:00.0"'], '"2027-01-02T10:00"', "33"],
    ["date of a named zone", "type D = date 1h in @2027-10-30T00:00 .. @2027-11-01T23:00 zone Europe/Paris", "D", ['"2027-10-31T02:00"', '"2027-10-31T02:00:00"'], '"2027-10-31T03:00"', "26"],
    ["instant", "", "time[0ms..10ms]", [`${t0}`, `${t0}.0`, `${t0 / 1e5}e5`], `${t0 + 1}`], ["timeline", "type L = timeline", "L[0..1]", ["5", "5.0", "50e-1"], "4"]];
  for (const [n, [what, decl, type, forms, other, none]] of types.entries()) {
    const g = await loadGenerated(load(`${decl}
contract C { message M(v: ${type})  protocol { initial I  I ? M -> I } }
service S { ${decl.includes("Europe") ? "tz 2026f  " : ""}provides cli: C${type.startsWith("time") ? "  time { timer lag 1ms }" : ""} }`, "component X for S { on cli?M(v) { } }"), tmp, `same-${n}`);
    for (const [mode, durable, compares, o] of [["serveHttp", false, true, {}], ["serveHttp with `cors`", false, true, { cors: { origins: ["http://localhost:5173"] } }], ["serveDurable", true, false, {}], ["serveDurable with `cors`", true, true, { cors: { origins: ["http://localhost:5173"] } }]] as const) {
      const at = { now: t0, line: 5 }, host = { onNotice: () => {}, onBreach: () => {}, onRequestError: () => {}, clock: () => at.now, counters: { L: () => at.line } };
      const h = !durable ? await serveHttp(g, host as never, { peers: {}, ...o } as never) : await serveDurable(g, { store: new MemoryStore(), generation: 1, peerAuth: "none", peers: {}, ...host, ...o } as never);
      const send = async (path: string, body: string, headers: Record<string, string>) => {
        const r = await fetch(`${h.url}/v0/e/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }), { code } = await r.json() as { code?: string };
        return `${r.status}${code ? ` ${code}` : ""}${r.headers.get("idempotent-replayed") ? " replayed" : ""}`;
      };
      const unit = (v: string, id: string) => send("cli", `{"messages":[{"message":"M","id":"${id}","fields":{"v":${v}}}]}`, {});
      try {
        for (const name of ["message-id", "idempotency-key"]) {
          Object.assign(at, { now: t0, line: 5 });
          const one = (v: string) => send("cli/M", `{"v":${v}}`, { [name]: name }), got = [await one(forms[0])];
          Object.assign(at, { now: t0 + 60_000, line: 50 });
          for (const v of forms) got.push(await one(v));
          if (compares) got.push(await one(other));
          const want = ["200", ...forms.map(() => "200 replayed"), ...(compares ? ["409 runtime.id_reuse"] : [])];
          if (got.join() !== want.join()) return `${mode}, ${what}, named by ${name}: ${[forms[0], ...forms, ...(compares ? [other] : [])].join(" ")} are ${got.join()}, and not ${want.join()}`;
          const bad = none !== undefined && compares ? await one(none) : "400";
          if (!bad.startsWith("4")) return `${mode}, ${what}, named by ${name}: ${none} after ${forms[0]} is ${bad}`;
        }
        if (durable && compares) {
          Object.assign(at, { now: t0, line: 5 });
          const got = [await unit(forms[0], "u"), await unit(forms.at(-1)!, "u"), await unit(other, "u")].join();
          if (got !== "200,200 replayed,409 runtime.id_reuse") return `${mode}, ${what}, a unit: ${forms[0]}, ${forms.at(-1)} and ${other} are ${got}`;
        }
        const empty = [await send("cli/M", `{"v":${forms[0]}}`, { "message-id": "" }), await send("cli/M", `{"v":${forms[0]}}`, { "message-id": "" })].join();
        if (!n && empty !== "200,200") return `${mode}, two requests with an empty Message-Id: ${empty}`;
      } finally { await h.close(); }
    }
  }
  return null;
}

/** L0-F23 over HTTP: a request that was only early, before the message that it follows or past `max`, and is sent again. Under a `Message-Id`
 *  alone it is delivered again, and taken; under an `Idempotency-Key` it has the first answer. That it was rejected once gives no room: X
 *  stays in flight. A name that has another content is refused, and the last 1,024 answers under a `Message-Id` are kept. */
async function sentEarly(tmp: string, H?: typeof import("../src/runtime/http-store.js")): Promise<string | null> {
  const { serveHttp } = H ?? await import("../src/runtime/http-store.js"), http = await import("node:http");
  const make = (read: boolean) => loadGenerated(load(`type K = opaque
contract Q { key k: K  message A  message M  message X  message Y  message Z  order none  queue 1  protocol { initial S0  S0 ? A -> S1  S1 ? M -> T1  S1 ? Z -> E  T1 ! X -> T2  T2 ? M -> T3  T3 ! Y -> E }${read ? "  read N: int[0..1]" : ""} }
contract Adm { message TX(k: K)  message TY(k: K)  message Note(n: int[0..1])  queue 9  protocol { initial I  I ? TX -> I  I ? TY -> I  I ? Note -> I } }
service V { provides cli: Q max 2  provides adm: Adm }`, `component C for V { ${read ? "read N = 0  " : ""}on cli[k]?A { }  on cli[k]?M { }  on cli[k]?Z { }  on adm?TX(k) { send cli[k]!X }  on adm?TY(k) { send cli[k]!Y }  on adm?Note(n) { } }`), tmp, `sent-early-${read}`);
  const client = http.createServer((q) => { q.resume(); });
  await new Promise<void>((ok) => client.listen(0, "127.0.0.1", ok));
  const peers = { cli: `http://127.0.0.1:${(client.address() as { port: number }).port}` };
  try {
    for (const [what, read, o] of [["serveHttp", false, {}], ["serveHttp with `authenticate`", false, { authenticate: () => "#s" }], ["serveHttp of a program with a read", true, {}]] as const) for (const names of [["message-id"], ["idempotency-key"], ["message-id", "idempotency-key"]]) {
      const h = await serveHttp(await make(read), { onNotice: () => {} }, { peers, onLost: () => {}, ...o } as never), alone = !names.includes("idempotency-key");
      const post = async (at: string, id: string, body: object = {}, key = "#a") => {
        const r = await fetch(`${h.url}/v0/e/${at}`, { method: "POST", headers: { "content-type": "application/json", ...(at.startsWith("cli") ? { "conversation-key": key } : {}), ...Object.fromEntries(names.map((n) => [n, id])) }, body: JSON.stringify(body) });
        const { code } = await r.json() as { code?: string };
        return `${r.status}${code ? ` ${code}` : ""}${r.headers.get("idempotent-replayed") ? " replayed" : ""}`;
      };
      const all = async (...xs: [string, string, object?, string?][]) => { const l: string[] = []; for (const x of xs) l.push(await post(...x)); return l.join(); };
      const is = (saw: string, want: string, how: string) => (saw === want ? null : `${what}, requests named by ${names.join(" and ")}, ${how}: ${saw}, and not ${want}`);
      try {
        const bad = is(await all(["cli/M", "m"], ["cli/A", "a"], ["cli/M", "m"], ...(alone ? [["adm/TX", "t", { k: "#a" }], ["cli/M", "m"], ["adm/TY", "y", { k: "#a" }]] as [string, string, object?][] : [])),
          alone ? "409,200,200,200,200 replayed,500" : "409,200,409 replayed", "M, A, M again, and then TX, M again, TY")
          ?? is(await all(["cli/A", "b", {}, "#b"], ["cli/A", "c", {}, "#c"], ["cli/Z", "z", {}, "#b"], ["cli/A", "c", {}, "#c"], ["cli/A", "c", {}, "#c"]),
            alone ? "200,429,200,200,200 replayed" : "200,429,200,429 replayed,429 replayed", "A past `max`, and again once there is room")
          ?? is(await all(["adm/Note", "n", { n: 0 }], ["adm/Note", "n", { n: 1 }], ["adm/TX", "n", { k: "#a" }], ["adm/Note", "n", { n: 0 }], ["adm/Note", "n", {}]),
            "200,409 runtime.id_reuse,409 runtime.id_reuse,200 replayed,400", "a name with another content, with another message, with its own, and with a field that is not there")
          ?? (alone ? is(await all(["cli/A", "", {}, "#c"], ["adm/Note", "", { n: 0 }], ["adm/Note", "", { n: 1 }], ["adm/Note", "", { n: 1 }]), "409,200,200,200", "with an empty name") : null);
        if (bad) return bad;
        if (alone) {
          await post("adm/Note", "first", { n: 0 });
          for (let j = 0; j < 1023; j += 31) await Promise.all(Array.from({ length: 31 }, (_x, i) => post("adm/Note", `k${j + i}`, { n: 0 })));
          const last = is(await all(["adm/Note", "first", { n: 0 }], ["adm/Note", "n", { n: 0 }]), "200 replayed,200", "the first of the 1,024 last ones, and the one before it");
          if (last) return last;
        }
      } finally { client.closeAllConnections(); await h.close(); }
    }
    return null;
  } finally { client.closeAllConnections(); client.close(); }
}

/** The mutations of L0-F8's rule: each must fail one of its checks. */
const BOUNDED = { from: "const PEER_PLACES_MAX = 8_192;", to: "const PEER_PLACES_MAX = 1;" };
const START_ONE = { from: "const PEER_START_KEEP = [8, 4, 2, 1];", to: "const PEER_START_KEEP = [1];" };
const START_WIDEST = { from: "const PEER_START_KEEP = [8, 4, 2, 1];", to: "const PEER_START_KEEP: number[] = [];" };
/** The bounds at their smallest: no check but those of the bound itself may fail (a run may wait more). */
const VARIANTS: { name: string; also: { from: string; to: string } }[] = [
  { name: "every side bounded at once", also: BOUNDED },
  { name: "a start that keeps one message in order", also: START_ONE },
  { name: "the widest start", also: START_WIDEST },
];
/** (`also`: the bound at its smallest, under which the mutation is made) */
/** (`first`: the check that finds it, asked before the others to save time; if it finds nothing all of them are) */
type Check = (tmp: string, R: typeof Runtime) => Promise<string | null>;
/** the pairs with `of` in their name */
const pairsOf = (of: string): Check => async (tmp, R) => {
  for (const e of pairs().filter((x) => x.name.includes(of))) { const r = await playPair(e, load(e.svc, e.comp), tmp, R); if (r?.bad) return `${e.name}: ${r.first}`; }
  return null;
};
/** the ports whose stored side is never exact again (durable-l0.md 6.7) */
const NOT_MET = 'if (!this.inOrder(i) || this.hasFault(i, "dup") || this.hasFault(i, "loss") || this.brokerOf(i) || (p.provided && p.dedup) || ct.timeouts?.size || ct.exchange) return null;';
const MUTATIONS: { name: string; from: string; to: string; file?: string; also?: { from: string; to: string }; first?: Check; over?: typeof sentAgain }[] = [
  { name: "the side of a conversation that a timeout closed goes on (L0-F17)", from: "      inst.peer.delete(qk);\n      if (this", to: "      if (this", first: pairsOf("inline/reopened-retry") },
  { name: "a timeout ends the side once the handler sent (L0-F17)", from: "      inst.peer.delete(qk);\n      if (this", to: "      queueMicrotask(() => inst.peer.delete(qk));\n      if (this", first: pairsOf("inline/reopened-retry") },
  { name: "a timeout keeps the side of a keyed port that is provided (L0-F17)", from: "      inst.peer.delete(qk);\n      if (this", to: "      if (!(this.sem.kind[i] === \"keyed\" && this.sem.ports[i].provided)) inst.peer.delete(qk);\n      if (this", first: timedOut },
  { name: "a timeout keeps the side of a port with a fault (L0-F17)", from: "      inst.peer.delete(qk);\n      if (this", to: "      if (this.exact(i)) inst.peer.delete(qk);\n      if (this", first: timedOut },
  { name: "a stored side past a timeout has the mirror of another conversation, with an instance per key (L0-F17)", from: "as Value : kind === \"inst\" ? inst.state.ik : null)", to: "as Value : null)", first: timedOut },
  { name: "the notice of the conversations comes twice", from: "held.some((c) => !was.has(c.k))) this.entriesNotice(i, held.length);", to: "held.some((c) => !was.has(c.k))) for (const _twice of [1, 2]) this.entriesNotice(i, held.length);", first: entriesHeld },
  { name: "the exchange that a timeout's handler opens has the id of the one that closed (L0-F17)", from: "      if (this.sem.kind[i] === \"exchange\") inst.exch[i] = null;\n", to: "", first: timedOut },
  ...([
    ["a queue out of order has the room that it shows, and no more", "const cs = side?.fol ?? side?.cfg ?? [];", "const cs = side?.fol ?? [];"],
    ["out of order there is the room of the explanation that passed the most", "passed = Math.min(...(cs.length ? cs : [null]).map((c) => [...held]", "passed = Math.max(...(cs.length ? cs : [null]).map((c) => [...held]"],
    ["a message of the peer that came may still come again", "joined(u, [m]) : this.peerMore(i, most);", "joined(u, [m]) : this.inOrder(i) ? more : (u, m) => joined(u, [m]);"],
    ["what was sent may be taken any number of times", ": free ? { ...c, f: this.peerMore(i)(c.f, x.m) } : c));", ": free ? { ...c, f: joined(c.f, [x.m]) } : c));"],
    ["what was sent is counted once", ": free ? { ...c, f: this.peerMore(i)(c.f, x.m) } : c));", ": free ? { ...c, f: joined(c.f, [once(x.m)]) } : c));"],
    ["what the peer took, it may take again", "f: dup ? c.f : less(c.f, m)", "f: c.f"],
    ["a message that settled as lost is one less for the peer to take", "was.cfg.map(without(some)), fol", "was.cfg.map((c) => (how === \"lost\" && !this.inOrder(j) ? { ...c, f: less(c.f, q[k].m) } : without(some)(c))), fol"],
    ["what a step settles gives its room twice", "if (!q[x].d && !cut.has(id)) { const [all", "if (!q[x].d) { const [all"],
    ["one configuration is enough for a receipt out of order", "!cs.some((c) => has(c.f, co[x].m))", "!cs.every((c) => has(c.f, co[x].m))"],
  ] as const).map(([name, from, to]) => ({ name: `${name} (L0-F23)`, from, to, first: (tmp: string, R: typeof Runtime): Promise<string | null> => roomShown(tmp, R) })),
  { name: "the points of a start at one state are one, out of order (L0-F23)", from: "return ordered || got.length > PEER_CONF_MAX ?", to: "return ordered || got.length ?", first: roomStarts },
  { name: "what the peer may send again and again is counted one by one (L0-F23)", from: "c = { ...c, u: joined(c.u, this.peerPumps(", to: "c = { ...c, u: joined(c.u, [] ?? this.peerPumps(", first: roomWork },
  { name: "a start counts up to `queue` (L0-F23)", from: "const PEER_START_COUNT = 32;", to: "const PEER_START_COUNT = Infinity;", first: roomWork },
  { name: "a list has an entry for each message (L0-F23)", from: "[...l.filter((x) => nameOf(x) !== m), ...(n", to: "[...l, ...(n", first: roomWork },
  ...([
    ["a message that came early is rejected for good under its Message-Id", "(idem === undefined && !names.always && status !== 200)", "false"],
    ["another content under a name has the first answer", "was && was.h !== h ?", "was && !h ?"],
    ["an empty Message-Id is a name", "const named = id || undefined;", "const named = id;"],
    ["the answers under a Message-Id are kept without end", "if (free || of.size - x.unit.n < KEPT) break;", "break;"],
    ["one answer less is kept", "const KEPT = 1024;", "const KEPT = 1023;"],
  ] as const).map(([name, from, to]) => ({ name: `${name} (L0-F23)`, file: "runtime/http-frontend.ts", from, to, over: sentEarly })),
  { name: "a value in another form is another content (L0-F23)", from: "datesOf(this.sem.ports[this.port(port)].contract.messages.get(msg)!.fields, its, \"out\")]);", to: "values]);", over: sameRequest },
  { name: "what is no message has the content of one (L0-F23)", from: "    const its = this.message(port, msg, values);", to: "    let its = values;\n    try { its = this.message(port, msg, values); } catch { /* as it came */ }", over: sameRequest },
  { name: "every value is one content (L0-F23)", file: "runtime/http-frontend.ts", from: "rt.asksOf(port, m.msg, m.values, by)", to: "m.msg", over: sameRequest },
  { name: "the durable adapter's hash is of the values as they were written (L0-F23)", file: "runtime/http.ts", from: "contentOf(runtime.inner, port, by ?? null, m)", to: "JSON.stringify([by ?? null, m.msg, m.values])", over: sameRequest },
  { name: "the durable adapter reads an empty Message-Id by itself (L0-F23)", file: "runtime/http.ts", from: "id = n.id ?? n.idem;", to: "id = req.headers[\"message-id\"] as string ?? n.idem;", over: sameRequest },
  { name: "an empty Message-Id is a name (L0-F23)", file: "runtime/http-frontend.ts", from: "const named = id || undefined;", to: "const named = id;", over: sameRequest },
  { name: "the counts of the rules before are read as these (L0-F23)", from: "d.sides !== SIDES - 1)", to: "(d.sides ?? 0) < SIDES - 2)", first: storedCounts },
  { name: "the answers under a Message-Id are kept without end, but with `authenticate`, `cors`, a read or a sender (L0-F23)", file: "runtime/http-frontend.ts", from: "const free = keys && idem !== undefined,", to: "const free = keys,", over: sentEarly },
  { name: "a retry by Message-Id alone is a message of its own (L0-F23)", file: "runtime/http-frontend.ts", from: "retry: idem ?? (once ? named : undefined) }", to: "retry: idem }", over: sentAgain },
  { name: "a retry by Message-Id alone is a message of its own, with `authenticate`, `cors`, a read or a sender (L0-F23)", file: "runtime/http-frontend.ts", from: "!wire && runtime.comesOnce(port)", to: "false", over: sentAgain },
  { name: "Message-Id and Idempotency-Key may differ (L0-F23)", file: "runtime/http-frontend.ts", from: "idem !== undefined && id !== idem) throw", to: "idem !== undefined && !id) throw", over: sentAgain },
  { name: "the mark of the sides is not read (L0-F14, L0-F17)", from: "    if (d.sides !== SIDES && (this.brokered || d.sides !== SIDES - 1)) this.peerWiden(inst);\n", to: "", first: timedOut },
  { name: "the mark of the sides is not written", from: "...(i.peer.size ? { sides: SIDES } : {}),", to: "", first: storedSides },
  { name: "the mark of the sides is read as a yes or no", from: "if (d.sides !== SIDES && (this.brokered || d.sides !== SIDES - 1))", to: "if (!d.sides)", first: storedSides },
  { name: "the number before is not read as these rules where no port has a broker", from: "if (d.sides !== SIDES && (this.brokered || d.sides !== SIDES - 1))", to: "if (d.sides !== SIDES)", first: storedSides },
  { name: "the number before is read as these rules on a broker's port", from: "(this.brokered || d.sides !== SIDES - 1)", to: "d.sides !== SIDES - 1", first: storedBroker },
  { name: "every side is widened as it is read", from: "if (d.sides !== SIDES && (this.brokered || d.sides !== SIDES - 1))", to: "if (true)", first: storedSides },
  { name: "the mark is in each side, where an older version keeps it", from: "peer: [...i.peer], replies", to: "peer: [...i.peer].map(([k, x]) => [k, { ...x, by: SIDES }]), replies",
    also: { from: "if (d.sides !== SIDES && (this.brokered || d.sides !== SIDES - 1))", to: "if (d.peer.some(([, x]) => (x as { by?: number }).by !== SIDES))" }, first: storedSides },
  { name: "a unit turned away marks an older side that is not widened", from: "inst = this.stored(from);", to: "inst = instanceOf(from);", first: storedSides },
  { name: "retention by age marks an older side that is not widened", from: "const inst = this.stored(d);\n    this.ageGroups", to: "const inst = instanceOf(d);\n    this.ageGroups", first: storedSides },
  { name: "a stored side is exact where messages may cross", from: "if ((mine.length && its.length) || todo.length", to: "if (todo.length", first: storedPoints },
  { name: "a stored side is never exact again", from: "if (met) {", to: "if (met && !met) {", first: storedRounds },
  { name: "a stored side, exact again, takes each message to be taken", from: "for (const to of [e, this.peerTakes(i, e, dm.slice(1))])", to: "for (const to of [this.peerTakes(i, e, dm.slice(1))])", first: storedPoints },
  { name: "a stored side, exact again, takes each message of the peer to be taken", from: "for (const to of [m, this.peerMove(i, m, S, dm.slice(1)) ?? m])", to: "for (const to of [this.peerMove(i, m, S, dm.slice(1)) ?? m])", first: storedPoints },
  { name: "a stored side, exact again, has the messages in flight passed", from: "      if (!k) break;\n      from =", to: "      break;\n      from =", first: storedPoints },
  { name: "a stored side, exact again, has none of the messages in flight passed", from: "cfg.push({ e, p, f: [], u: [] });\n      if (!k)", to: "if (!k) cfg.push({ e, p, f: [], u: [] });\n      if (!k)", first: storedPoints },
  { name: "a stored side is exact without the messages of its log that are not in flight", from: "    if (held.length !== ids.length || held.some((x, k) => x.id !== ids[k])) return null;\n", to: "", first: storedWidest },
  ...([["a queue out of order", "!this.inOrder(i)"], ["a dup budget", 'this.hasFault(i, "dup")'], ["a loss budget", 'this.hasFault(i, "loss")'], ["a broker", "this.brokerOf(i)"], ["dedup", "(p.provided && p.dedup)"], ["a contract timeout", "ct.timeouts?.size"], ["an exchange", "ct.exchange"]] as const)
    .map(([what, cond]) => ({ name: `a stored side is exact again with ${what}`, from: NOT_MET, to: NOT_MET.replace(cond === "ct.exchange" ? ` || ${cond}` : `${cond} || `, ""), first: storedWidest })),
  { name: "a stored side is exact again with a contract timeout of the peer (L0-F18)", from: NOT_MET, to: NOT_MET.replace("ct.timeouts?.size", "[...ct.timeouts?.values() ?? []].some((xs) => xs.some((x) => x.dm[0] === Semantics.peerSendDir(p)))"), first: storedWidest },
  { name: "the followed run of a widened side without conversations is at the start", from: "const at = kind === \"plain\" ? inst.state.mv[i] : c?.mv", to: "const at = c?.mv", first: storedSides },
  { name: "a stored side past a timeout has its peer at the start alone (L0-F17)", from: "log: this.inOrder(i) ? log : [], cfg: this.peerAnywhere(i),", to: "log, cfg: [{ e: this.sem.ports[i].contract.initial, p: [], f: [], u: [] }],", first: timedOut },
  { name: "a stored side past a timeout has its peer where the component is (L0-F17)", from: "log: this.inOrder(i) ? log : [], cfg: this.peerAnywhere(i),", to: "log, cfg: [{ e: at, p: log.map((x) => x.n), f: [], u: [] }],", first: timedOut },
  { name: "what the message settles counts for the bound", from: "x.id !== undefined && !taken.includes(x) && (inst", to: "x.id !== undefined && (inst", first: pastBound },
  { name: "the bound is the queue and 64", from: "held.length <= queue + Math.max(queue, PEER_AHEAD)", to: "held.length <= queue + PEER_AHEAD", first: (tmp, R) => farAhead(tmp, R, 100) },
  { name: "an opening past max is refused past the bound", from: "    if (run === \"refused\" && this.peerFull(inst, i, was, [])) return \"defer\";\n", to: "", first: pastBound },
  { name: "a peer takes no opening for refused on a port keyed by the instance (L0-F14)", from: "return (this.sem.kind[i] !== \"plain\" && e === ct.initial)", to: "return (this.sem.kind[i] === \"keyed\" && e === ct.initial)", first: turnedByPeer },
  { name: "the notice of the conversations names a key", from: "`port '${this.sem.ports[i].name}' has ${held} conversations,", to: "`port '${this.sem.ports[i].name}' has ${held} conversations (the last ${String([...this.instances.values()][0].state.cv![i].at(-1)!.k)}),", first: entriesHeld },
  { name: "no notice of the conversations that the component opens", from: "    this.openedPast(inst, r.state);\n", to: "", first: entriesHeld },
  { name: "the notice counts what was there before the step (L0-F13)", from: "    this.openedPast(inst, r.state);\n", to: "    this.openedPast(inst, s);\n", first: entriesHeld },
  { name: "the room of a step ends with a step within it", file: "run/step.ts", from: "      this.passed = outer.passed;\n", to: "      this.passed = undefined;\n", first: nestedRoom },
  { name: "a message rejected is no send in an exchange, or with an instance per key", from: "if (conv === undefined || !this.inOrder(i)", to: "if (kind === \"inst\" || kind === \"exchange\" || conv === undefined || !this.inOrder(i)" },
  { name: "a followed configuration sends a rejected message early whatever the room", from: "return !first || ((first.a ?? 0) + 1 <= ct.queue && !first.v && early);", to: "return !first || (!first.v && early);" },
  { name: "a followed configuration sends a rejected message early whatever the values and the port", from: "return !first || ((first.a ?? 0) + 1 <= ct.queue && !first.v && early);", to: "return !first || ((first.a ?? 0) + 1 <= ct.queue || early);" },
  { name: "no followed configuration sends a rejected message with a value, on any port", from: "run === \"rejected\" && valued && p.provided ? [] : sent(", to: "valued ? [] : sent(" },
  { name: "a date outside its window is taken for a message the step takes", from: "head, !!act.late || !!win, m?.id, ", to: "head, !!act.late, m?.id, " },
  { name: "a retry on record outside its window is a send", from: "if (isRR(p) || (copy && !this.redelivers(i))) return null;", to: "if (isRR(p)) return null;" },
  { name: "past the bound, configurations are left out", from: "cfg = cfg.map((c) => ({ ...c, p: [], f: joined(", to: "cfg = cfg.slice(0, 1).map((c) => ({ ...c, p: [], f: joined(", also: BOUNDED },
  { name: "past the bound, a configuration takes nothing more", from: "f: joined(c.f, its.slice(c.p.length).map((x) => x.m)) }));", to: "f: c.f }));", also: BOUNDED },
  { name: "past the bound, no mirror is kept", from: "const kept = mirror ? [mirror] : [];", to: "const kept: PeerConf[] = [];", also: BOUNDED },
  { name: "past the bound, only the mirror is kept", from: "if (some && kept.length >= most) break;", to: "if (kept.length) break;", also: BOUNDED },
  { name: "the side is not bounded", from: "if (peerLarge(cfg, its)) {", to: "if (!cfg.length) {" },
  { name: "the followed configurations are not bounded", from: "if (fol && peerLarge(fol, side.log)) {", to: "if (fol && !fol.length) {" },
  { name: "no date is outside its window", from: "|| x.type.k === \"date\" ||", to: "||", first: startWalks },
  { name: "a rejected message moves nothing", from: "sent(this.peerClosure(i, logOf(was), was.cfg)), m), cfg = [", to: "[], m), cfg = [" },
  { name: "the configurations before a rejected message are dropped", from: "cfg = [...was.cfg, ...moved];", to: "cfg = moved.length ? moved : was.cfg;" },
  { name: "a rejected message moves another conversation's side", from: "return side && { qk, cut: [], side };", to: "return side && { qk: [...inst.peer.keys()].find((k) => k !== qk && k.startsWith(`${i}|`)) ?? qk, cut: [], side };" },
  { name: "a followed configuration sends a rejected message whose value the model keeps", from: "run === \"rejected\" && valued && p.provided ? [] : sent(", to: "sent(" },
  { name: "a rejected message is not counted in the model's queue", from: "a: Math.min((x.a ?? 0) + 1, ct.queue + 1), v: !!x.v || !early", to: "" },
  { name: "a configuration that another reaches is kept", from: "return !to || joined(to.f, c.f) !== to.f || joined(to.u, c.u) !== to.u; });", to: "return !to || !!c; });" },
  { name: "a memo entry is forgotten at a rejection", from: "inst.state = r.state;", to: "inst.state = r.state; if (r.outcome === \"rejected\") inst.state.px = [];" },
  { name: "no run is followed after a rejected message with a value", from: "cfg, run === \"refused\" && fol.length ? fol : [...was.fol, ...fol]);", to: "cfg, valued ? [] : [...was.fol, ...fol]);" },
  { name: "the mirror of the component is not followed", from: "after.length ? after : was.cfg, ok);", to: "after.length ? after : was.cfg, ok.length > 1 ? ok.filter((c) => !was.log.length || !was.log.every((x) => c.p.includes(x.n))) : ok);" },
  { name: "a conversation starts from the initial state alone", from: "cfg: this.peerStarts(i),", to: "cfg: [{ e: this.sem.ports[i].contract.initial, p: [], f: [], u: [] }]," },
  { name: "no opening is refused", from: "|| loss || n.m === CLOSED ||", to: "|| loss ||", first: startWalks },
  { name: "no opening is late", from: "x.type.k === \"time\" || x.type.k === \"date\" || x.type.k === \"timeline\")) add({ ...n, e: to, u: loss", to: "x.type.k === \"none\")) add({ ...n, e: to, u: loss", first: startWalks },
  { name: "a close leaves nothing to take", from: "if (dm[0] === T) for (const m of", to: "if (dm[0] === T && side(dm) === CLOSED) add({ ...n, m: CLOSED, y: [], f: [] }); else if (dm[0] === T) for (const m of" },
  { name: "no copy opens a conversation", from: "else if (copies || (again", to: "else if ((again" },
  { name: "of the later messages one is left", from: "for (const rest of [[], f])", to: "for (const rest of [[]])", also: START_ONE },
  { name: "nothing was later in no node that is joined", from: "if (f.length) add({ ...n, e: to, g, y: y.slice(1), f: [] });", to: "", also: START_ONE },
  { name: "no redelivery comes after the component went on", from: "(again && !ct.trans.get(e)!.has(dm))", to: "(again && !y.length && !f.length && !ct.trans.get(e)!.has(dm))" },
  { name: "no redelivery opens a conversation", from: "any = !ordered || copies || again ||", to: "any = !ordered || copies ||" },
  { name: "a redelivery passed all that was sent", from: "else if (stays) to.push(c);", to: "else if (stays && its.every((x) => hasPassed(c, x.n))) to.push(c);" },
  { name: "a redelivery passed what was sent before its message was taken (L0-F10)", from: "else if (stays) to.push(c);", to: "else if (stays && (!was.rd || its.every((x) => x.n > was.rd!.n || hasPassed(c, x.n)))) to.push(c);" },
  { name: "a redelivery without an id is another message", from: "mark.id === undefined || id === undefined ? mark.m === head.m : mark.id === id", to: "mark.id !== undefined && mark.id === id" },
  { name: "past the work the set is what was found", from: "if (work > PEER_START_WORK) return null;", to: "if (work > PEER_START_WORK) break;" },
  { name: "a start is bounded by its nodes, not by its work", from: "if (work > PEER_START_WORK) return null;", to: "if (nodes.size > 4_000) return null;" },
  { name: "a message is refused in every state, as for another one of its unit (L0-F16)", from: "if (other || !mine.has(dm)", to: "if (true || !mine.has(dm)" },
  { name: "every start is the widest", from: START_WIDEST.from, to: START_WIDEST.to },
  { name: "no contract timeout ends a conversation in the start", from: "if (ct.timeouts?.get(at)?.some((x) => x.dm[0] === S)) add(", to: "if (!at) add(" },
  { name: "what a timeout discarded comes before the next message (L0-F17)", from: "add({ ...n, m: CLOSED, y: [], f: [], g: joined(y.reduce(more, g), f) });", to: "add({ ...n, m: CLOSED });", first: startWalks },
  { name: "what the peer's timeout discarded opens nothing (L0-F18)", from: "if (drops.has(to)) add({ ...n, e: to, h: true, u: gone(u, msg) });", to: "", first: startWalks },
  { name: "an opening refused past max is taken for one the step takes", from: "if (record || !gate || full) {", to: "if (record || !gate) {" },
  { name: "a side is not bounded after a unit turned away", from: "    if (moved) this.peerRestarts(inst);\n    return moved;", to: "    return moved;" },
  { name: "a unit turned away on a request port moves its client", from: "if (isRR(p) || (copy && !this.redelivers(i))) return null;", to: "if (copy && !this.redelivers(i)) return null;" },
  { name: "a message seen before counts in a unit turned away", from: "copy: inst.seen[i].has(id) })))", to: "copy: false })))" },
  { name: "a stored side forgets the redelivery", from: "peer: [...i.peer], replies", to: "peer: [...i.peer].map(([q, { rd: _rd, ...x }]) => [q, x] as [string, PeerSide]), replies", first: newJob },
  { name: "a stored side forgets its bound", from: "peer: [...i.peer], replies", to: "peer: [...i.peer].map(([q, { w: _w, ...x }]) => [q, x] as [string, PeerSide]), replies" },
  { name: "a peer takes no opening for refused (L0-F14)", from: "return (this.sem.kind[i] !== \"plain\" && e === ct.initial)", to: "return false" },
  { name: "no message is turned away for its date (L0-F14)", from: "|| ct.messages.get(m)!.fields.some((x) => x.type.k === \"date\");", to: ";" },
  { name: "a peer turns a message away for another one of its unit (L0-F16)", from: "return (this.sem.kind[i] !== \"plain\" && e === ct.initial)", to: "return true" },
  { name: "a unit waits for what it sends itself (L0-F16)", from: "(inst.unit?.ids.has(x.id) ?? true)", to: "true" },
  { name: "a unit waits for the conversations it leaves itself (L0-F16)", from: "inst.unit?.keys.has(x.k) ?? true).length", to: "true).length" },
  { name: "the notice of the conversations leaves out those that a unit's own messages leave (L0-F13, L0-F16)", from: "const held = cs.filter(isEntry), was", to: "const held = cs.filter((c) => isEntry(c) && (inst.unit?.keys.has(c.k) ?? true)), was", first: unitsOwn },
  { name: "nothing holds back a message of a unit (L0-F16)", from: "(inst.unit?.ids.has(x.id) ?? true)", to: "!inst.unit" },
  { name: "no timeout ends the peer's conversation (L0-F14)", from: "return !!p.contract.timeouts?.get(e)?.some((x) => x.dm[0] === dir);", to: "return !!p.contract.timeouts?.get(e)?.some((x) => !dir && x.dm[0] === dir);" },
  { name: "a followed run ends by a timeout of the peer (L0-F14)", from: "if (!run && this.peerEnds(i, c.e))", to: "if (this.peerEnds(i, c.e))" },
  { name: "no timeout of the peer in the start (L0-F14)", from: "if (this.peerEnds(i, e)) add({ ...n, e: ct.initial, h: false });", to: "" },
  { name: "nothing is turned away in the start (L0-F14)", from: "...(this.peerTurns(i, e, y[0]) ? [[e, n.g] as const] : []), ", to: "" },
  { name: "the component has the room of the run that passed the most", from: "passed = Math.min(...cs.map((c) => held", to: "passed = Math.max(...cs.map((c) => held" },
  { name: "the room is the one before the message", from: "side = mine ? now.side : inst.peer.get(qk);", to: "side = inst.peer.get(qk);" },
  { name: "no message in flight leaves its room", from: "if ((!side || !cs.length) && !past.size) return 0;", to: "if ((!side || !cs.length || side.log) && !past.size) return 0;" },
  { name: "a timer has the room of all that is in flight", from: "(act.type === \"timeout\" && this.qkey(j, k!)", to: "(act.type === \"timer\" || act.type === \"timeout\" && this.qkey(j, k!)" },
  { name: "a timeout has the room of the messages it drops", from: "act.type === \"timeout\" && this.qkey(j, k!) === this.qkey(i, key) ? 0 : this.peerPassed(", to: "this.peerPassed(" },
  { name: "the requires end holds an opening back too (L0-F13)", from: "if (p.provided && this.opensPast(inst, i)) return", to: "if (this.opensPast(inst, i)) return" },
  { name: "a message that opens nothing is held back", from: "if ((!c || !isEntry(c)) && p.contract.trans.get(p.contract.initial)!.has(Semantics.peerSendDir(p) + msg)) {", to: "if (!c || !isEntry(c)) {" },
  { name: "past the bound on the messages in flight, a message is taken", from: "if (held.length <= queue + Math.max(queue, PEER_AHEAD)) return false;", to: "if (held.length >= 0) return false;" },
  { name: "a message waits past the contract's queue", from: "held.length <= queue + Math.max(queue, PEER_AHEAD)", to: "held.length <= queue" },
  { name: "a message that waits is refused with a violation", from: "        return { outcome: \"deferred\", reason: \"receipt\", events: [], sent: [] };", to: "        return { outcome: \"violation\", events: [], sent: [], violation: { kind: \"runtime_error\", message: \"x\" } };" },
  { name: "a message that waits, which its client may give up, moves nothing (L0-F11)", from: "        this.turnAway(inst, i, key, [{ msg: head!.m, copy: !!head!.d }]);\n", to: "" },
  { name: "past the bound, a later message is not told from those before", from: "x.n > side.w!));", to: "x.n > side.n));", also: BOUNDED },
  { name: "past the bound, a message of the log is told although it is in `f`", from: "...(w !== undefined ? { w } : {}) };", to: "};", also: BOUNDED },
  { name: "past every length the start is the initial state", from: "return [...ct.trans.keys()].map((e) => ({ e, p: [],", to: "return [ct.initial].map((e) => ({ e, p: [],", also: START_WIDEST },
  { name: "a point with messages to take is left out", from: "(ordered && (n.y.length || !any) && !goes(n))", to: "(ordered && (n.y.length || !goes(n)))" },
  { name: "equal places with other kinds to take are kept apart", from: "const k = placeKey(c, ordered), was = by.get(k);", to: "const k = `${placeKey(c, ordered)} ${c.f}`, was = by.get(k);" },
  { name: "a message rejected for its instant moves nothing", from: "const got = head && !att?.request && !this.fromLog(i) ?", to: "const got = head && !act.late && !win && !att?.request && !this.fromLog(i) ?" },
  { name: "a message with a timeline value outside its window moves nothing", from: "const got = head && !att?.request && !this.fromLog(i) ?", to: "const got = head && !att?.window && !att?.request && !this.fromLog(i) ?" },
  { name: "a stored side of a port with a loss budget goes on (L0-F19)", from: "if (d.sides !== SIDES && (this.brokered || d.sides !== SIDES - 1))", to: "if (d.sides !== SIDES && !this.hasFault(0, \"loss\"))", first: comesLate },
  { name: "with a loss budget no run is followed (L0-F19)", from: "private follows(i: number): boolean { return this.inOrder(i) && !this.hasFault(i, \"dup\"); }", to: "private follows(i: number): boolean { return this.exact(i); }", first: comesLate },
  { name: "a message given up comes any number of times (L0-F19)", from: "const once = (m: string) => `\\u0005${m}`;", to: "const once = (m: string) => m;", first: comesLate },
  { name: "a message that settled as lost took its room from the run that is followed (L0-F19)", from: "const fol = was.fol && some ? this.peerClosure(j, was.log, was.fol, true) : was.fol;", to: "const fol = was.fol;", first: comesLate },
];
/** the pairs with the most runs, played last */
const SLOW = ["inline/rejected-copy", "inline/broker-crossing", "inline/broker-crossing-on", "inline/broker-crossing-dup", "inline/broker-crossing-on-dup", "inline/rejected-race", "inline/rejected-instance"];
async function mutations(tmp: string): Promise<number> {
  const src = path.join(ROOT, "packages", "vizlang", "src");
  const small = pairs().filter((e) => (e.name.startsWith("inline/rejected") || e.name.startsWith("inline/closed") || e.name.startsWith("inline/reopened") || e.name.startsWith("inline/broker")) && e.name !== "inline/rejected-dup")
    .sort((a, b) => Number(SLOW.includes(a.name)) - Number(SLOW.includes(b.name)));
  let bad = 0;
  type Change = { name: string; from?: string; to?: string; file?: string; also?: { from: string; to: string }; first?: Check; over?: typeof sentAgain };
  const all: Change[] = [{ name: "" }, ...VARIANTS.filter((m) => !filter || m.name.includes(filter)), ...MUTATIONS.filter((m) => !filter || m.name.includes(filter))];
  for (const [n, mu] of all.entries()) {
    const t0 = performance.now();
    const dir = path.join(tmp, `mutant-${n}`), main = path.join(dir, "runtime", "index.ts"), file = path.join(dir, mu.file ?? "runtime/index.ts");
    fs.cpSync(src, dir, { recursive: true });
    let text = fs.readFileSync(file, "utf8");
    for (const c of [mu, mu.also]) {
      if (c?.from === undefined) continue;
      if (text.split(c.from).length !== 2) throw new Error(`the text to replace of '${mu.name}' occurs ${text.split(c.from).length - 1} times in ${mu.file ?? "runtime/index.ts"}`);
      text = text.replace(c.from, () => c.to!);
    }
    fs.writeFileSync(file, text);
    narrow = mu.also === BOUNDED;
    const R = ((await import(pathToFileURL(main).href)) as { Runtime: typeof Runtime }).Runtime;
    // (the quick checks first; with a bound at its smallest a peer may wait, so what asks for no wait is not asked)
    let why = await mu.over?.(tmp, (await import(pathToFileURL(path.join(dir, "runtime", "http-store.ts")).href)) as never) ?? await mu.first?.(tmp, R) ?? await roomShown(tmp, R, !!mu.also) ?? await rejectedLine(tmp, R) ?? await rejectedEarly(tmp, R) ?? await redelivery(tmp, R) ?? await rejectedRetry(tmp, R) ?? await rejectedFlood(tmp, R, 64) ?? await rejectedFlood(tmp, R, 24) ?? await rejectedLarge(tmp, R) ?? await refusedOpening(tmp, R) ?? (mu.also || !mu.from && mu.name ? null : await largeHeals(tmp, R) ?? await firstConversation(tmp, R) ?? await startWork(tmp, R)) ?? await subsets(tmp, R) ?? await closedToTheEnd(tmp, R) ?? await turnedByPeer(tmp, R, !!mu.also) ?? await unitsOwn(tmp, R) ?? await farAhead(tmp, R) ?? await farAhead(tmp, R, 100) ?? (mu.also ? null : await pastBound(tmp, R)) ?? await timedOut(tmp, R) ?? await storedSides(tmp, R, !!mu.also) ?? await nestedRoom(tmp, R) ?? await comesLate(tmp, R, !mu.also && (!!mu.from || !mu.name)) ?? await givenUp(tmp, R) ?? await roomLeft(tmp, R, !!mu.also) ?? (mu.also ? null : await roomLater(tmp, R)) ?? await entriesHeld(tmp, R) ?? "";
    if (!why) for (const e of small) { const r = await playPair(e, load(e.svc, e.comp), tmp, R); if (r?.bad) { why = `${e.name}: ${r.first}`; break; } }
    why ||= await startWalks(tmp, R) ?? (mu.from === undefined ? await storedWidest(tmp, R) ?? await storedPoints(tmp, R) : null) ?? "";
    const fails = mu.from !== undefined;
    if (fails ? !why : why) bad++;
    console.log(`  ${(fails ? why : !why) ? "ok  " : "FAIL"} ${fails ? `mutation '${mu.name}'` : mu.name ? `the code, ${mu.name}` : "the code"}: ${why.slice(0, Number(process.env.L0_WIDE ?? 260)) || "every check passes"} (~${Math.round((performance.now() - t0) / 1000)} s)`);
  }
  return bad;
}
if (argv.includes("--mutations")) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-l0-"));
  let bad = 0;
  if (filter && ![...VARIANTS, ...MUTATIONS].some((m) => m.name.includes(filter))) usage(`no mutation's name holds '${filter}'`);
  try { bad = await mutations(tmp); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log(bad ? `\n${bad} FAILED` : "\nevery mutation fails a check");
  process.exit(bad ? 1 : 0);
}

if (filter && !pairs().some((e) => e.name.includes(filter))) usage(`no pair's name holds '${filter}'`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-l0-"));
let failures = 0, passes = 0, runs = 0, compared = 0, calls = 0, withG = 0, peers = 0, deferred = 0, left = 0, units = 0, mixed = 0, ended = 0, came = 0;
/** what became of the generated contracts of each kind: a generator that makes few that are played, or few whose messages
 *  cross, checks little, and fails */
const generated: Record<string, { all: number; played: number; rejecting: number }> = {};
try {
  for (const e of pairs()) {
    if (filter && !e.name.includes(filter)) continue;
    const pair = load(e.svc, e.comp);
    const got = await playPair(e, pair, tmp, Runtime);
    const made = e.name.startsWith("generated/") ? (generated[e.name.replace(/-\d+$/, "")] ??= { all: 0, played: 0, rejecting: 0 }) : null;
    if (made) made.all++;
    if (!got) { left++; continue; }
    const { t, stats } = got;
    if (made) { made.played++; if (stats.rejected) made.rejecting++; }

    let { bad, first } = got;
    runs += t.traces.length;
    compared += stats.compared;
    calls += stats.calls;
    withG += stats.withG;
    peers += stats.peers;
    deferred += stats.deferred;
    units += stats.units;
    mixed += stats.mixed;
    ended += stats.ended;
    came += stats.came;
    // (a pair with no run compared nothing)
    if (!t.traces.length) { bad++; first = `no run within ${MAX_STATES} states (--max-states): nothing is compared`; }
    const ok = bad === 0;
    if (ok) passes++; else failures++;
    const more = `${stats.withG ? ` (${stats.withG} with G)` : ""}`
      + `${stats.calls ? `, ${stats.calls} external calls matched` : ""}`
      + `${stats.deferred ? `, ${stats.deferred} deferred or refused then taken` : ""}`;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${e.name}: ${t.traces.length} runs (${t.states} states`
      + `${t.complete ? "" : ", budget reached"}), alpha compared ${stats.compared} times${more}`
      + `${bad ? `; ${bad} differ, first ${first}` : ""}`);
  }
  if (!filter) for (const [kind, g] of Object.entries(generated)) {
    const enough = g.played * 2 >= g.all && g.rejecting * 5 >= g.all;
    if (!enough) failures++;
    console.log(`  ${enough ? "ok  " : "FAIL"} ${kind}: of ${g.all} contracts, ${g.played} are played (the checker would refuse the others), and ${g.rejecting} of these reject a message; at least a half and a fifth are asked for`);
  }
  // L0-F16: units are played, and some with messages rejected beside others taken
  if (!filter && !mixed) { failures++; console.log("  FAIL no unit has a message that is not taken beside one that is"); }
  // F9', rules 9 and 10: the time of a late `Ack` ends, and the broker takes some of them after all
  if (!filter && !(came && ended > came)) { failures++; console.log(`  FAIL the time of ${ended} late Acks ended, and ${came} of them came after it: both kinds are asked for`); }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED, ${passes} passed`
  : `\nall ${passes} pairs agree: ${runs} runs, alpha compared ${compared} times`
  + `${withG ? ` (${withG} with G not empty)` : ""}, the peer's side of a queue ${peers} times, ${calls} external calls matched by name and arguments`
  + `, ${units} units of more than one message, ${mixed} of them with messages not taken beside others taken`
  + `${ended ? `, the time of ${ended} late Acks ended and ${came} of them came after it` : ""}`
  + `${deferred ? `, ${deferred} steps deferred or refused then taken` : ""}`
  + `${left ? `, ${left} generated programs left out, which the checker would refuse` : ""}`);
process.exit(failures ? 1 : 0);

