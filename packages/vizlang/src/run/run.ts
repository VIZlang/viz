// `viz run`: drives the step function (step.ts) with actions read from a trace, then, with a seed, with actions chosen
// pseudo-randomly from it. It never reads the wall clock, so the same input gives the same output, byte for byte.
//
// The trace format is the counterexample format of `viz check`: a list of steps, each with `act` (the action as data)
// and `externals` (the results of the handler's external calls). `viz run` prints its own run in the same format, so
// its output is again a valid input, and replaying a counterexample of `viz check` prints that counterexample's steps.
import { errorCode, type RuntimeCode, type StopCode, type TraceCode } from "../codes/index.js";
import { RPort, RService, RType, Value, typeName } from "../lang/typecheck.js";
import { DEFAULT_MAX_STATES, type Step } from "../check/explore.js";
import { ComponentImpl, checkValue } from "../check/impl.js";
import { eachDuration } from "../check/timed.js";
import { Renderer } from "./render.js";
import { Action, AnswerStop, Call, Semantics, State, StepResult, entryTimersOf, readLimitText, inexact, ticksInMs, ticksOf, whole } from "./step.js";
import { Clocks, type RunStart, parseUnit, startOf } from "../lang/dates.js";
import { gaps, ordOf, orderedIn } from "../lang/ordered.js";

export interface RunOptions {
  /** the steps to replay first, in the trace format (a step without `act`, such as the initial state, is skipped) */
  trace?: unknown[];
  /** after the trace, choose actions and external results pseudo-randomly from this seed */
  seed?: number;
  /** with a seed, the most steps to add after the trace (default 100) */
  steps?: number;
  /** with time (F5): ticks of the virtual clock per ms, a power of 10. Another is an error, and so is one below 1 at which
   *  a duration of the program or a unit of its dates is no whole number of ticks. Default: enough for every decimal of the
   *  trace's `advance` and `times` */
  scale?: number;
  /** with date clocks (F5b): the run's first instant, as "@2027-01-05T13:20:00.000" in the first clock's offset
   *  (or with its own, "…+01:00"), or ms after the first instant where the clocks' ranges overlap. Default: the
   *  trace's first step's `start`, else that first instant */
  start?: string | number;
  /** item 9: the most combinations of arguments of a read that a state evaluates, as `maxStates` of `check`
   *  (default 10,000,000): beyond it the run ends `inconclusive` */
  maxStates?: number;
  /** for the search: at the end of the trace, the ends of the messages whose last Nack the broker took. The search does not see
   *  them when nothing else does, and its state is quiet before them */
  ends?: boolean;
  /** for the search: the state at the end of the trace */
  atEnd?: (s: State) => void;
}

/** An action that can happen next. A peer's send lists the fields to fill in rather than every value; on a keyed
 *  port, it names its conversation's key, or says it opens a conversation (`opens`, with a key of your choice). */
export type Enabled =
  | Exclude<Action, { type: "env_send" | "read" }>
  | { type: "read"; port: string; read: string; fields: { name: string; type: string; allow?: string[] }[] }
  /** `allow`: item 9, the senders `allow` lists, on the field of the sender */
  | { type: "env_send"; port: string; key?: Value; opens?: true; msg: string; fields: { name: string; type: string; allow?: string[] }[] };

export type RunResult =
  | {
      result: "violation";
      kind: string;
      property?: string;
      /** for a runtime_error: the error's message */
      message?: string;
      /** for a runtime_error (PO17): where in the component it happened ("line N"), when known */
      where?: string;
      steps: Step[];
      /** for a runtime_error (item 10): its code, and the values of its message */
      code?: RuntimeCode;
      values?: Record<string, unknown>;
    }
  | {
      result: "stopped";
      /** why the run stopped: "end of trace", "step limit", "no action enabled" or "external result needed" */
      reason: string;
      steps: Step[];
      /** the actions that can happen next */
      enabled?: Enabled[];
      /** for "external result needed": the step that needs it, and the call; add its result to that step's
       *  `externals` to go on */
      needs?: { step: number; act: Action; call: string };
      /** why, as a code (item 10) */
      code: StopCode;
    }
  /** item 9: the reads of a state take more combinations of arguments than the budget: the run ends at that state, and
   *  says nothing of it */
  | { result: "inconclusive"; reason: string; steps: Step[]; max_states: number; code: "limit.read_arguments" }
  | { result: "error"; message: string; steps?: Step[]; code: TraceCode };

const DEFAULT_SEED_STEPS = 100;

/** A small deterministic generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class BadInput extends Error {}
/** a crash of the checker, which is never a step refused */
const isCrash = (e: unknown): boolean => e instanceof TypeError || e instanceof RangeError || /^internal error/.test((e as Error).message);

/** The decimals of the instants of a trace: `advance` and the `times` of a delivery. */
/** The most decimals of ms a trace may use: ticks stay exact integers. */
const MAX_DIGITS = 9;
/** The decimals of a number of ms. String(1e-7) is "1e-7": the decimals of the mantissa plus the exponent */
function decimals(x: number): number {
  const [mantissa, exponent] = String(x).split("e-");
  return (mantissa.split(".")[1] ?? "").length + (exponent === undefined ? 0 : Number(exponent));
}
function traceDigits(trace: unknown[]): number {
  let digits = 0;
  const see = (x: unknown) => {
    if (typeof x !== "number" || !Number.isFinite(x)) return;
    digits = Math.max(digits, decimals(x));
  };
  for (const st of trace) {
    const act = (st as { act?: { type?: string; ms?: unknown; times?: unknown } } | null)?.act;
    if (!act || typeof act !== "object") continue;
    if (act.type === "advance") see(act.ms);
    if (Array.isArray(act.times)) act.times.forEach(see);
  }
  return digits;
}

/** a start in ms after the first instant, in decimals */
const msOf = (s: RunStart): string => `${s.ms}${s.dec && `.${s.dec}`}`;

export function run(service: RService, impl: ComponentImpl, opts: RunOptions = {}): RunResult {
  const decl = impl.declaration();
  const per = decl.per;
  if (opts.scale !== undefined && Number(`1e${Math.round(Math.log10(opts.scale))}`) !== opts.scale) {
    return { result: "error", message: `the scale of the run, ${opts.scale} ticks per ms, is not a power of 10`, code: "trace.invalid" };
  }
  // F5b: where a run with date clocks starts; its decimals of ms count with the trace's
  const clocks = decl.clocks?.length ? new Clocks(decl.clocks) : null;
  let dateStart: RunStart | undefined;
  if (clocks) {
    const given = opts.start ?? (opts.trace?.[0] as { start?: unknown } | undefined)?.start;
    const at = given === undefined ? 0 : given;
    const parsed = typeof at === "number" ? null : clocks.parseStart(at);
    if (typeof parsed === "string") return { result: "error", message: parsed, code: "trace.start" };
    // a written start has the decimals it writes, below 1 ms after its three of ms
    const sub = typeof given === "string" ? (/\.\d{3}(\d+)/.exec(given)?.[1].length ?? 0) : decimals(at as number);
    if (sub > MAX_DIGITS) return { result: "error", message: `the run's start has ${sub} decimals of ms; at most ${MAX_DIGITS} are exact`, code: "trace.decimals" };
    // (a number below 0, or not one at all, is no start)
    const st = parsed ?? ((at as number) >= 0 && (at as number) < clocks.span ? startOf(at as number, sub) : null);
    if (!st) return { result: "error", message: `the run starts ${at as number} ms after ${clocks.startText(startOf(0, 0))}, outside ${clocks.text().replace(/^runs inside /, "")}`, code: "trace.start" };
    dateStart = st;
  }
  const digits = Math.max(traceDigits(opts.trace ?? []), dateStart ? dateStart.dec.length : 0);
  if (opts.scale === undefined && digits > MAX_DIGITS) {
    return { result: "error", message: `the trace writes an instant with ${digits} decimals of ms; at most ${MAX_DIGITS} are exact`, code: "trace.decimals" };
  }
  const scale = opts.scale ?? 10 ** digits;
  // F5b: with a scale given, the start is one of its ticks (an inferred scale counts the start's decimals). With 10^k
  // ticks per ms, a tick has at most k decimals of ms, or for k below 0 is a multiple of 10^-k ms, which needs no
  // product of floating-point numbers
  const onTick = (at: RunStart): boolean => {
    const k = Math.round(Math.log10(scale));
    return at.dec.length <= Math.max(k, 0) && (k >= 0 || at.ms % Number(`1e${-k}`) === 0);
  };
  if (opts.scale !== undefined && dateStart !== undefined && !onTick(dateStart)) {
    return { result: "error", message: `the run starts ${msOf(dateStart)} ms after ${clocks!.startText(startOf(0, 0))}, between two ticks of the clock (${scale} per ms)`, code: "trace.start" };
  }
  // the clock holds whole ticks: a timer of 4 ms on ticks of 10 ms would fire at once, and before one of 1 ms. The language's
  // durations are whole ms, so only a scale below 1 has one that is between two ticks
  if (scale < 1 && (service.time || clocks)) {
    const tick = Number(`1e${-Math.round(Math.log10(scale))}`);
    let bad = "";
    eachDuration(service, decl, (ms, what) => { if (!bad && ms % tick !== 0) bad = `${ms} ms (${what})`; });
    const end = bad ? null : clocks?.between(tick);
    if (end) bad = `${end.ms} ms (the end of a unit of ${end.name}, from ${clocks!.startText(startOf(0, 0))})`;
    if (bad) return { result: "error", message: `the scale of the run, ${scale} ticks per ms, has no whole number of ticks for ${bad}`, code: "trace.invalid" };
  }
  // F7: a run (a trace or a seed) may send again a value that left the state, so it keeps every result of a pure
  // external; only the checker, whose values never come back, drops them (and so for the used keys of 'key fresh')
  const sem = new Semantics(service, impl, { ...(per ? { per: per.type } : {}), timers: decl.timers ?? [], entryTimers: entryTimersOf(impl.variables()), scale, ...(dateStart !== undefined ? { dateStart } : {}), keepMemo: true, keepUsed: true });
  const ports = service.ports;
  const portOf = (name: string): [RPort, number] => {
    const i = ports.findIndex((p) => p.name === name);
    if (i < 0) throw new BadInput(`no port '${name}'`);
    return [ports[i], i];
  };

  // ---- rendering, in the words of the checker's counterexamples
  const view = new Renderer(sem, impl.variables());
  const render = (st: State, n: number, action: string, act?: Action, events: string[] = [], calls: Call[] = []): Step =>
    view.step(st, n, action, act, events, calls);

  // ---- reading an action of the trace
  /** on a keyed port, `key` is required; any action may carry `watch` and `order` */
  const KEYS: Record<Action["type"], string[]> = {
    env_send: ["port", "msg", "values"],
    env_receive: ["port"],
    deliver: ["port"],
    lose: ["port", "queue", "index"],
    dup: ["port", "queue", "index"],
    resend: ["port"],
    redeliver: ["port"],
    advance: ["ms"],
    timer: ["timer"],
    timeout: ["port", "msg"],
    begin: ["unit"],
    tick: [],
    move: ["line", "delta"],
    read: ["port", "read", "values"],
  };
  /** `order` (F3): the choices of the loops and the aggregates whose body does not commute, whole numbers 0 or more */
  const readAction = (x: unknown): Action => {
    const a = readAction0(x);
    const o = x as Record<string, unknown>;
    if (!("order" in o)) return a;
    if (!Array.isArray(o.order) || o.order.some((i) => !Number.isInteger(i) || (i as number) < 0)) throw new BadInput(`'order' must be a list of whole numbers, 0 or more`);
    return { ...a, order: o.order as number[] };
  };
  const readAction0 = (x: unknown): Action => {
    if (!x || typeof x !== "object" || Array.isArray(x)) throw new BadInput("'act' must be an object");
    const o = x as Record<string, unknown>;
    const type = o.type as Action["type"];
    if (typeof type !== "string" || !(type in KEYS)) throw new BadInput(`unknown action type ${JSON.stringify(o.type)}`);
    // F5b: viz run starts at the trace's 'start', and a unit ends as time passes
    if (type === "begin" || type === "tick") throw new BadInput(`action '${type}' is the checker's: a trace gives the start of the run as 'start', and the units of a date end as time passes`);
    for (const k of KEYS[type]) if (!(k in o)) throw new BadInput(`action '${type}' needs '${k}'`);
    if ((type === "advance" || type === "timer" || type === "timeout") && !sem.timed) throw new BadInput(`action '${type}': the program does not use time`);
    if (type === "move") {
      // F6b: the counter of a timeline moves, forward by a whole amount or back within its budget
      for (const k of Object.keys(o)) if (k !== "type" && k !== "watch" && !KEYS.move.includes(k)) throw new BadInput(`action 'move' has no '${k}'`);
      if (!sem.lines.some((l) => l.name === o.line)) throw new BadInput(`'line' of 'move' is a timeline the component reads; ${JSON.stringify(o.line)} is not one`);
      if (!Number.isSafeInteger(o.delta)) throw new BadInput(`'delta' of 'move' is a whole amount: positive forward, negative back`);
      if ("watch" in o && (!Array.isArray(o.watch) || o.watch.some((w) => typeof w !== "boolean"))) throw new BadInput(`'watch' must be a list of true and false`);
      return { type, line: String(o.line), delta: o.delta as number, ...("watch" in o ? { watch: o.watch as boolean[] } : {}) };
    }
    if (type === "advance" || type === "timer") {
      // the timer of a map entry (F3), `m.t`, names its entry by `key`
      const entry = type === "timer" && sem.entryTimers.some((t) => `${t.map}.${t.field}` === String(o.timer));
      for (const k of Object.keys(o)) if (k !== "type" && k !== "watch" && k !== "order" && !(k === "key" && entry) && !KEYS[type].includes(k)) throw new BadInput(`action '${type}' has no '${k}'`);
      if ("watch" in o && (!Array.isArray(o.watch) || o.watch.some((w) => typeof w !== "boolean"))) throw new BadInput(`'watch' must be a list of true and false`);
      const watch = "watch" in o ? { watch: o.watch as boolean[] } : {};
      if (type === "advance") {
        if (typeof o.ms !== "number" || !(o.ms >= 0)) throw new BadInput(`'ms' of 'advance' is the time that passes, in ms, 0 or more`);
        return { type, ms: o.ms, ...watch };
      }
      if (entry) {
        if (!("key" in o)) throw new BadInput(`timer '${String(o.timer)}' is the timer of a map entry: the action needs 'key'`);
        return { type, timer: String(o.timer), key: o.key as Value, ...watch };
      }
      if (!sem.timers.includes(String(o.timer))) throw new BadInput(`no timer '${String(o.timer)}'`);
      return { type, timer: String(o.timer), ...watch };
    }
    const [p, pi] = portOf(String(o.port));
    // item 9: a read is of the whole instance, so it names no conversation
    const keyed = sem.kind[pi] === "keyed" && type !== "read";
    for (const k of Object.keys(o)) {
      const out = (k === "index" && (type === "deliver" || type === "env_receive")) || (k === "late_ack" && type === "env_receive") || ((k === "times" || k === "late" || k === "lines") && type === "deliver");
      if (k !== "type" && k !== "watch" && k !== "order" && !(k === "key" && keyed) && !out && !KEYS[type].includes(k)) throw new BadInput(`action '${type}' has no '${k}'`);
    }
    if (keyed && !("key" in o)) throw new BadInput(`port '${p.name}' is keyed: action '${type}' needs 'key'`);
    const extra: { key?: Value; watch?: boolean[] } = {};
    if (keyed) {
      if (!(typeof o.key === "string" && /^#[1-9][0-9]*$/.test(o.key))) throw new BadInput(`'key': a key of ${typeName(p.contract.key!.type)} is written "#1", "#2", …`);
      extra.key = o.key;
    }
    if ("watch" in o) {
      if (!Array.isArray(o.watch) || o.watch.some((w) => typeof w !== "boolean")) throw new BadInput(`'watch' must be a list of true and false`);
      extra.watch = o.watch as boolean[];
    }
    if (type === "env_send" || type === "read") {
      const rd = type === "read" ? p.contract.reads?.find((r) => r.name === o.read) : undefined;
      if (type === "read" && !(rd && p.provided)) throw new BadInput(`port '${p.name}' has no read ${JSON.stringify(o.read)}`);
      const msg = rd ? { name: rd.name, fields: sem.readSent(p, rd.name) } : p.contract.messages.get(String(o.msg));
      if (!msg) throw new BadInput(`port '${p.name}' has no message '${String(o.msg)}'`);
      if (!Array.isArray(o.values) || o.values.length !== msg.fields.length) {
        throw new BadInput(`${msg.name} has ${msg.fields.length} field(s); 'values' must list one value for each`);
      }
      const values = o.values.map((v, k) => {
        const t = msg.fields[k].type;
        if (t.k === "opaque" && !(typeof v === "string" && /^#[1-9][0-9]*$/.test(v))) throw new BadInput(`field '${msg.fields[k].name}': a value of ${t.name} is written "#1", "#2", …`);
        if (t.k === "ordered") {
          // an ordered value as the trace writes it (F6): a number, or a string of a decimal number
          const o = ordOf(v);
          if (o === null) throw new BadInput(`field '${msg.fields[k].name}': a value of ${typeName(t)} is a number, or a string of a decimal number such as "12.5"; it is ${JSON.stringify(v)}`);
          return o;
        }
        if (t.k === "date") {
          // a date as the trace writes it (F5b): "@2026-01-31"
          const u = parseUnit(v, t, `field '${msg.fields[k].name}'`);
          if (typeof u === "string") throw new BadInput(u);
          return u;
        }
        try { return checkValue(t, v, `field '${msg.fields[k].name}'`); } catch (e) { throw new BadInput((e as Error).message); }
      });
      if (type === "read") return { type, port: p.name, read: msg.name, values, ...(extra.watch ? { watch: extra.watch } : {}) };
      return { type, port: p.name, ...(keyed ? { key: extra.key } : {}), msg: msg.name, values, ...(extra.watch ? { watch: extra.watch } : {}) };
    }
    if (type === "timeout") {
      return { type, port: p.name, ...(keyed ? { key: extra.key } : {}), msg: String(o.msg), ...(extra.watch ? { watch: extra.watch } : {}) };
    }
    if (type === "lose" || type === "dup") {
      if (o.queue !== "to_component" && o.queue !== "from_component") throw new BadInput(`'queue' must be "to_component" or "from_component"`);
      if (!Number.isInteger(o.index) || (o.index as number) < 0) throw new BadInput(`'index' must be a whole number`);
      return { type, port: p.name, ...(keyed ? { key: extra.key } : {}), queue: o.queue, index: o.index as number, ...(extra.watch ? { watch: extra.watch } : {}) };
    }
    // deliver and env_receive: `index`, a message taken before older ones (order none, or a reorder fault)
    if ("index" in o && (!Number.isInteger(o.index) || (o.index as number) < 1)) {
      throw new BadInput(`'index' of '${type}' is the position of a message that is not first (1, 2, …); leave it out for the first`);
    }
    if ("late_ack" in o && ((o.late_ack !== "taken" && o.late_ack !== "passed") || "index" in o)) throw new BadInput(`'late_ack' of 'env_receive' is "taken" or "passed", without 'index'`);
    const time: { times?: number[]; late?: true } = {};
    if ("times" in o) {
      if (!Array.isArray(o.times) || o.times.some((t) => typeof t !== "number")) throw new BadInput(`'times' must be a list of offsets in ms, one for each instant of the message`);
      time.times = o.times as number[];
    }
    if ("late" in o) {
      if (o.late !== true) throw new BadInput(`'late' is true or absent`);
      time.late = true;
    }
    if ("lines" in o) {
      // F6b: the offset of each timeline value of the message from now(H), in its window
      if (!Array.isArray(o.lines) || o.lines.some((t) => !Number.isSafeInteger(t))) throw new BadInput(`'lines' must be a list of whole offsets, one for each timeline value of the message`);
      (time as { lines?: number[] }).lines = o.lines as number[];
    }
    return { type, port: p.name, ...(keyed ? { key: extra.key } : {}), ...("index" in o ? { index: o.index as number } : {}), ...("late_ack" in o ? { late_ack: o.late_ack } : {}), ...time, ...(extra.watch ? { watch: extra.watch } : {}) } as Action;
  };
  const readExternals = (x: unknown): boolean[] => {
    if (x === undefined) return [];
    if (!Array.isArray(x)) throw new BadInput("'externals' must be a list");
    // F7: a call a pure external answered from the memo takes no result
    return x.filter((e) => !(e && typeof e === "object" && (e as Record<string, unknown>).memo === true)).map((e) => {
      const r = e && typeof e === "object" ? (e as Record<string, unknown>).result : undefined;
      if (typeof r !== "boolean") throw new BadInput("each external needs \"result\": true or false");
      return r;
    });
  };
  /** Whether `a` is enabled in `s` (the step function throws on an action that is not). */
  const enabledIn = (s: State, a: Action): boolean => {
    if (a.type === "advance" || a.type === "timer" || a.type === "timeout" || (a.type === "deliver" && (a.times || a.late))) {
      try { const r = sem.step(s, { ...a, watch: a.watch ?? [] }); return r.k !== "disabled"; } catch (e) { if (isCrash(e)) throw e; return false; }
    }
    if (a.type === "read") {
      // the checks of the action's form are done: what is left is its sender (a read that fails is a violation)
      return sem.allowed(portOf(a.port)[0], `@${a.read}`, a.values);
    }
    if (a.type === "env_send") {
      const [p, i] = portOf(a.port);
      if (!sem.allowed(p, `?${a.msg}`, a.values)) return false;
      if (sem.kind[i] !== "plain") {
        try { sem.step(s, { ...a, watch: [] }); return true; } catch (e) { if (isCrash(e)) throw e; return false; }
      }
      const to = p.contract.trans.get(s.ev[i])!.get(Semantics.peerSendDir(p) + a.msg);
      return !!to && s.ci[i].filter((m) => !m.d).length < p.contract.queue;
    }
    const { watch: _w, order: _o, ...bare } = a;
    return sem.enabled(s, () => [null]).some((b) => JSON.stringify(b) === JSON.stringify(bare));
  };
  /** The peer's sends that open a conversation on a keyed port, with `key` unset: a key of the caller's choice. */
  const openings = (s: State): Action[] => sem.ports.flatMap((p, i): Action[] => {
    if (sem.kind[i] !== "keyed" || !sem.mayOpen(s, i)) return [];
    return [...p.contract.trans.get(p.contract.initial)!.keys()].filter((dm) => dm[0] === Semantics.peerSendDir(p))
      .map((dm) => ({ type: "env_send", port: p.name, key: null, msg: dm.slice(1), values: [] }));
  });
  /** a timer or timeout is listed once it is due */
  const due = (s: State, a: Action) => (a.type !== "timer" && a.type !== "timeout") || enabledIn(s, a);
  /** item 9: the reads no property or goal names, which the search does not explore (they change nothing) */
  const unnamed = sem.ports.flatMap((p, i): Action[] => (p.provided ? p.contract.reads ?? [] : []).filter((r) => !sem.readNames[i].includes(r.name)).map((r) => ({ type: "read", port: p.name, read: r.name, values: [] })));
  /** a move back keeps the counter of its timeline an exact integer (the step function refuses one that does not) */
  const fits = (s: State, a: Action) => a.type !== "move" || Number.isSafeInteger(s.tl!.h[sem.lines.findIndex((l) => l.name === a.line)] + a.delta);
  /** The actions possible in `s`, those that a trace may take: not the end of a unit of dates (the checker's tick), which
   *  time that passes takes, and at the end of a range of dates none but a move, since every other step is refused there
   *  (item4-proof.md, O6) */
  const listEnabled = (s: State): Enabled[] => [...sem.enabled(s, () => [null]).filter((a) => due(s, a)), ...openings(s), ...unnamed].filter((a) => fits(s, a) && (a.type === "move" || (a.type !== "tick" && sem.ended(s) < 0))).flatMap((a): Enabled[] => {
    if (a.type !== "env_send" && a.type !== "read") return [a];
    const p = portOf(a.port)[0];
    /** each field with its type, and the sender (item 9) with the values `allow` lists */
    const typed = (fields: { name: string; type: RType }[], ev: string) => {
      const by = p.from?.allow.find((x) => x.ev === ev)?.by;
      return fields.map((f, k) => ({ name: f.name, type: typeName(f.type), ...(Array.isArray(by) && k === fields.length - 1 ? { allow: by } : {}) }));
    };
    if (a.type === "read") return [{ type: "read", port: a.port, read: a.read, fields: typed(sem.readSent(p, a.read), `@${a.read}`) }];
    const fields = p.contract.messages.get(a.msg)!.fields;
    const key = a.key === null ? { opens: true as const } : a.key !== undefined ? { key: a.key } : {};
    return [{ type: "env_send", port: a.port, ...key, msg: a.msg, fields: typed(fields, `?${a.msg}`) }];
  });

  // ---- the run
  const start = sem.initial();
  if (start.k !== "ok") return { result: "violation", kind: "runtime_error", message: "error creating the initial state", steps: [] };
  let s = start.state;
  const steps: Step[] = [render(s, 0, "initial state")];
  if (dateStart !== undefined) steps[0] = { ...steps[0], start: clocks!.startText(dateStart) };
  const maxStates = opts.maxStates ?? DEFAULT_MAX_STATES;
  // the run evaluates each read, but makes no list of the client's choices: it shows a read once, with the types of its
  // parameters, and a seeded run draws one value of each
  const wide = sem.readsFixedOver(maxStates, false);
  const stateCheck = (): RunResult | null => {
    // item 9: a read with more combinations than viz check would evaluate is not evaluated here either
    const over = wide ?? sem.readsOver(s, maxStates);
    if (over) return { result: "inconclusive", reason: readLimitText(over, maxStates), steps, max_states: maxStates, code: "limit.read_arguments" };
    const c = sem.checkState(s);
    if (!c) return null;
    // item 9: a read that has no value in this state
    if (c.kind === "runtime_error") return { result: "violation", kind: c.kind, message: c.message, ...(c.where !== undefined ? { where: c.where } : {}), steps, ...errorCode(c) };
    return c.kind === "obligation"
      ? { result: "violation", kind: c.kind, property: c.property, steps }
      : { result: "violation", kind: c.kind, steps };
  };
  /** Applies `a` with the external results `ext`; returns a result if the run ends here. With `pick`, an external
   *  call beyond `ext` is decided by it; without, the run stops and names the call. */
  const apply = (a: Action, ext: boolean[], pick?: () => boolean): RunResult | null => {
    // PO9, Q2: each call is answered where it is made, so the handler runs once, whatever its number of calls: from
    // `ext` in call order, then from `pick`; without `pick`, the run stops and names the call
    let next = 0;
    const answers = (name: string, args: Value[]): boolean => {
      if (next < ext.length) return ext[next++];
      if (!pick) throw new AnswerStop({ name, args });
      next++;
      return pick();
    };
    let r: StepResult;
    try {
      r = sem.step(s, a, answers);
    } catch (e) {
      if (!(e instanceof AnswerStop)) throw e;
      const c = e.cause as { name: string; args: Value[] };
      return {
        result: "stopped", reason: "external result needed", steps,
        needs: { step: steps.length, act: a, call: `${c.name}(${c.args.map((v) => JSON.stringify(v)).join(", ")})` }, code: "stop.external_needed",
      };
    }
    if (r.k === "need_external" || r.k === "cut") throw new Error("internal error: an external call not answered by the run");
    if (r.k === "need_watch") throw new Error("internal error: a choice of a 'for each' monitor without fork");
    if (r.k === "need_order") throw new Error("internal error: a 'for' order choice without fork");
    if (r.k === "need_test") throw new Error("internal error: a symbolic choice on the concrete clock");
    if (r.k === "disabled") throw new BadInput(`step ${steps.length}: ${JSON.stringify(a)} is not enabled: ${r.why}`);
    const used = r.calls?.filter((c) => !c.memo).length ?? 0;
    if (used < ext.length) throw new BadInput(`step ${steps.length} gives ${ext.length} external result(s), and the handler made ${used} call(s)`);
    steps.push(render(r.state, steps.length, view.actionText(s, a, r), a, view.eventNames(r), r.calls));
    if (r.k === "violation") {
      return r.kind === "runtime_error"
        ? { result: "violation", kind: r.kind, message: r.message, ...(r.where !== undefined ? { where: r.where } : {}), steps, ...errorCode(r) }
        : { result: "violation", kind: r.kind, ...(r.property !== undefined ? { property: r.property } : {}), ...(r.message !== undefined ? { message: r.message } : {}), steps };
    }
    s = r.state;
    return stateCheck();
  };

  try {
    const first = stateCheck();
    if (first) return first;
    for (const x of opts.trace ?? []) {
      if (!x || typeof x !== "object") throw new BadInput(`step ${steps.length}: each step must be an object`);
      const o = x as Record<string, unknown>;
      if (o.act === undefined) {
        if (o.action === "initial state" || o.step === 0) continue;
        throw new BadInput(`step ${steps.length}: no 'act'`);
      }
      let a: Action, ext: boolean[];
      try { a = readAction(o.act); ext = readExternals(o.externals); } catch (e) {
        throw new BadInput(`step ${steps.length}: ${(e as Error).message}`);
      }
      // an action on time says why it is not enabled (the step function's reason)
      // F6b: a move's amount and a delivery's offsets are any in range; the step function says when one is not
      const timeAct = a.type === "advance" || a.type === "timer" || a.type === "timeout" || a.type === "move" || (a.type === "deliver" && (a.times !== undefined || a.late || a.lines !== undefined));
      if (!timeAct && !enabledIn(s, a)) throw new BadInput(`step ${steps.length}: ${JSON.stringify(a)} is not enabled`);
      let end: RunResult | null;
      try { end = apply(a, ext); } catch (e) {
        // (a crash is not an action refused)
        if (e instanceof BadInput || !timeAct || isCrash(e)) throw e;
        throw new BadInput(`step ${steps.length}: ${JSON.stringify(a)} is not enabled: ${(e as Error).message}`);
      }
      if (end) return end;
    }
    for (let a: Action | null; opts.ends && (a = sem.lastEnd(s)); ) { const end = apply(a, []); if (end) return end; }
    opts.atEnd?.(s);
    if (opts.seed === undefined) return { result: "stopped", reason: "end of trace", steps, enabled: listEnabled(s), code: "stop.end_of_trace" };

    const rand = rng(opts.seed);
    const below = (n: number) => Math.floor(rand() * n);
    // opaque values: an earlier one of the run, or a new one
    let top = 0;
    const seen = new Map<string, Set<string>>();
    const note = (t: RType, v: Value) => {
      if (t.k !== "opaque" || typeof v !== "string") return;
      if (!seen.has(t.name)) seen.set(t.name, new Set());
      seen.get(t.name)!.add(v);
    };
    JSON.stringify(s, (_k, v) => { if (typeof v === "string" && /^#[0-9]+$/.test(v)) top = Math.max(top, Number(v.slice(1))); return v; });
    let ordPool: string[] | null = null;
    const value = (t: RType): Value => {
      switch (t.k) {
        case "bool": return below(2) === 1;
        case "int": return t.lo + below(t.hi - t.lo + 1);
        case "enum": return t.values[below(t.values.length)];
        case "opaque": {
          const old = [...(seen.get(t.name) ?? [])];
          return old.length && below(2) === 0 ? old[below(old.length)] : `#${++top}`;
        }
        case "duration": return t.values[below(t.values.length)];
        case "date": return below(t.n);
        case "ordered": {
          // a value present in the run's state, or one in a gap between them (F6), from the pool of the message
          const all = ordPool ?? [...orderedIn(s), ...gaps(orderedIn(s), 1).flat()];
          return all[below(all.length)];
        }
        case "time": case "timeline": return null;
        case "map": case "set": throw new Error("internal error: a message field of a collection type");
      }
    };
    const limit = opts.steps ?? DEFAULT_SEED_STEPS;
    for (let k = 0; k < limit; k++) {
      // at the end of a range of dates every step is refused but the move of a timeline, which nothing can see any more
      if (sem.ended(s) >= 0) return { result: "stopped", reason: "no action enabled", steps, enabled: listEnabled(s), code: "stop.no_action" };
      // one entry per message for a peer's send (its values are drawn below), so that wide fields do not crowd out
      // the other actions; the end of a unit of dates (the checker's tick) is no action of a run: time that passes takes it
      const choices = [...sem.enabled(s, () => [null]).filter((a) => a.type !== "tick" && due(s, a) && fits(s, a)), ...openings(s)];
      // with time: time may pass to the next deadline (the end of a unit of dates is one), and not when something is at
      // its own, which comes first
      const next = sem.timed ? Math.min(...sem.invariants(s).map((x) => x.h + whole(x.b, scale) - s.now!)) : 0;
      const passes = (ticks: number) => {
        // (near 2^53 ticks and past it, two instants a tick apart may be one number of ms: a part that is exact passes, then the rest)
        let part = ticks;
        while (Number.isFinite(part) && part > 0 && (!Number.isSafeInteger(part) || ticksOf(ticksInMs(part, scale), scale) !== part)) part = Math.floor(part / 2);
        if (part > 0 && Number.isFinite(part)) choices.push({ type: "advance", ms: ticksInMs(part, scale) });
      };
      passes(next);
      // a read no property names is still possible and is listed; it is not drawn, since it changes nothing
      if (!choices.length) return { result: "stopped", reason: "no action enabled", steps, enabled: listEnabled(s), code: "stop.no_action" };
      // the part of a field's window that the timeline's counter reaches in exact integers (none: the window, refused)
      const within = (name: string, w: { lo: number; hi: number }) => {
        const h = s.tl!.h[sem.lines.findIndex((l) => l.name === name)];
        const lo = Math.max(w.lo, Number.MIN_SAFE_INTEGER - h), hi = Math.min(w.hi, Number.MAX_SAFE_INTEGER - h);
        return lo <= hi ? { lo, hi } : w;
      };
      // a step that would leave the exact integers is refused; another one is drawn, and when none is left the run ends
      let end: RunResult | null, far = "", bounded = false;
      for (;;) {
        // before that, the time to a deadline past the exact integers passes as far as they go
        if (!choices.length && !bounded && Number.isFinite(next)) {
          bounded = true;
          passes(Math.min(next, Number.MAX_SAFE_INTEGER - (s.now ?? 0)));
        }
        if (!choices.length) return { result: "error", message: `${far}: no other step is left to draw`, steps, code: "trace.decimals" };
        const drawn = below(choices.length);
        let a = choices[drawn];
        // F6b: a message with timeline values takes each in its window, drawn at random
        if (a.type === "deliver" && !a.late && s.tl && sem.kind[portOf(a.port)[1]] === "plain") {
          const [p, i] = portOf(a.port);
          const head = s.ci[i][a.index ?? 0];
          const ws = head ? p.contract.messages.get(head.m)!.fields.flatMap((f) => (f.type.k === "timeline" ? [within(f.type.name, f.type.win!)] : [])) : [];
          if (ws.length) a = { ...a, lines: ws.map((w) => w.lo + below(w.hi - w.lo + 1)) };
        }
        if (a.type === "env_send" || a.type === "read") {
          const [p, i] = portOf(a.port);
          const fields = a.type === "read" ? sem.readSent(p, a.read) : p.contract.messages.get(a.msg)!.fields;
          if (a.type === "env_send" && a.key === null) {
            // an opening: a key that no conversation of the port has, an earlier one of the run or a new one
            const kt = p.contract.key!.type;
            let k = value(kt);
            while (s.cv![i].some((c) => c.k === k) || sem.usedKey(s, i, k)) k = `#${++top}`;
            note(kt, k);
            a = { ...a, key: k };
          }
          // F6: a pool with as many values in each gap as the message has ordered fields, drawn from independently, so
          // that equal values and both orders are possible
          const w = fields.filter((f) => f.type.k === "ordered").length;
          ordPool = w ? [...orderedIn(s), ...gaps(orderedIn(s), w).flat()] : null;
          // item 9, SN2: the sender (the last field) is one that `allow` lists
          const by = p.from?.allow.find((x) => x.ev === (a.type === "read" ? `@${a.read}` : `?${(a as { msg: string }).msg}`))?.by;
          const values = fields.map((f, j) => (Array.isArray(by) && j === fields.length - 1 ? by[below(by.length)] : value(f.type)));
          fields.forEach((f, j) => note(f.type, values[j]));
          a = { ...a, values };
        }
        try { end = apply(a, [], () => below(2) === 1); } catch (e) {
          if (isCrash(e) || !inexact((e as Error).message)) throw e;
          far = (e as Error).message;
          choices.splice(drawn, 1);
          continue;
        }
        break;
      }
      if (end) return end;
    }
    return { result: "stopped", reason: "step limit", steps, enabled: listEnabled(s), code: "stop.step_limit" };
  } catch (e) {
    if (e instanceof BadInput) return { result: "error", message: e.message, steps, code: "trace.invalid" };
    throw e;
  }
}
