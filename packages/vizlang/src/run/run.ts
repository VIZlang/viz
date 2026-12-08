// `viz run`: drives the step function (step.ts) with actions read from a trace, then, with a seed, with actions chosen
// pseudo-randomly from it. It never reads the wall clock, so the same input gives the same output, byte for byte.
//
// The trace format is the counterexample format of `viz check`: a list of steps, each with `act` (the action as data)
// and `externals` (the results of the handler's external calls). `viz run` prints its own run in the same format, so
// its output is again a valid input, and replaying a counterexample of `viz check` prints that counterexample's steps.
import { RPort, RService, RType, Value, typeName } from "../lang/typecheck.js";
import type { Step } from "../check/explore.js";
import { ComponentImpl, checkValue } from "../check/impl.js";
import { Renderer } from "./render.js";
import { Action, Call, Semantics, State } from "./step.js";

export interface RunOptions {
  /** the steps to replay first, in the trace format (a step without `act`, such as the initial state, is skipped) */
  trace?: unknown[];
  /** after the trace, choose actions and external results pseudo-randomly from this seed */
  seed?: number;
  /** with a seed, the most steps to add after the trace (default 100) */
  steps?: number;
  /** with time (F5): ticks of the virtual clock per ms, a power of 10. Default: enough for every decimal of the
   *  trace's `advance` and `times` */
  scale?: number;
}

/** An action that can happen next. A peer's send lists the fields to fill in rather than every value; on a keyed
 *  port, it names its conversation's key, or says it opens a conversation (`opens`, with a key of your choice). */
export type Enabled =
  | Exclude<Action, { type: "env_send" }>
  | { type: "env_send"; port: string; key?: Value; opens?: true; msg: string; fields: { name: string; type: string }[] };

export type RunResult =
  | {
      result: "violation";
      kind: string;
      property?: string;
      /** for a runtime_error: the error's message */
      message?: string;
      steps: Step[];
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
    }
  | { result: "error"; message: string; steps?: Step[] };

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

/** The decimals of the instants of a trace: `advance` and the `times` of a delivery. */
/** The most decimals of ms a trace may use: ticks stay exact integers. */
const MAX_DIGITS = 9;
function traceDigits(trace: unknown[]): number {
  let digits = 0;
  const see = (x: unknown) => {
    if (typeof x !== "number" || !Number.isFinite(x)) return;
    // String(1e-7) is "1e-7": the decimals of the mantissa plus the exponent
    const [mantissa, exponent] = String(x).split("e-");
    digits = Math.max(digits, (mantissa.split(".")[1] ?? "").length + (exponent === undefined ? 0 : Number(exponent)));
  };
  for (const st of trace) {
    const act = (st as { act?: { type?: string; ms?: unknown; times?: unknown } } | null)?.act;
    if (!act || typeof act !== "object") continue;
    if (act.type === "advance") see(act.ms);
    if (Array.isArray(act.times)) act.times.forEach(see);
  }
  return digits;
}

export function run(service: RService, impl: ComponentImpl, opts: RunOptions = {}): RunResult {
  const decl = impl.declaration();
  const per = decl.per;
  const digits = traceDigits(opts.trace ?? []);
  if (opts.scale === undefined && digits > MAX_DIGITS) {
    return { result: "error", message: `the trace writes an instant with ${digits} decimals of ms; at most ${MAX_DIGITS} are exact` };
  }
  const scale = opts.scale ?? 10 ** digits;
  const sem = new Semantics(service, impl, { ...(per ? { per: per.type } : {}), timers: decl.timers ?? [], scale });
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
  /** on a keyed port, `key` is required; any action may carry `watch` */
  const KEYS: Record<Action["type"], string[]> = {
    env_send: ["port", "msg", "values"],
    env_receive: ["port"],
    deliver: ["port"],
    lose: ["port", "queue", "index"],
    dup: ["port", "queue", "index"],
    resend: ["port"],
    advance: ["ms"],
    timer: ["timer"],
    timeout: ["port", "msg"],
  };
  const readAction = (x: unknown): Action => {
    if (!x || typeof x !== "object" || Array.isArray(x)) throw new BadInput("'act' must be an object");
    const o = x as Record<string, unknown>;
    const type = o.type as Action["type"];
    if (typeof type !== "string" || !(type in KEYS)) throw new BadInput(`unknown action type ${JSON.stringify(o.type)}`);
    for (const k of KEYS[type]) if (!(k in o)) throw new BadInput(`action '${type}' needs '${k}'`);
    if ((type === "advance" || type === "timer" || type === "timeout") && !sem.timed) throw new BadInput(`action '${type}': the program does not use time`);
    if (type === "advance" || type === "timer") {
      for (const k of Object.keys(o)) if (k !== "type" && k !== "watch" && !KEYS[type].includes(k)) throw new BadInput(`action '${type}' has no '${k}'`);
      if ("watch" in o && (!Array.isArray(o.watch) || o.watch.some((w) => typeof w !== "boolean"))) throw new BadInput(`'watch' must be a list of true and false`);
      const watch = "watch" in o ? { watch: o.watch as boolean[] } : {};
      if (type === "advance") {
        if (typeof o.ms !== "number" || !(o.ms >= 0)) throw new BadInput(`'ms' of 'advance' is the time that passes, in ms, 0 or more`);
        return { type, ms: o.ms, ...watch };
      }
      if (!sem.timers.includes(String(o.timer))) throw new BadInput(`no timer '${String(o.timer)}'`);
      return { type, timer: String(o.timer), ...watch };
    }
    const [p, pi] = portOf(String(o.port));
    const keyed = sem.kind[pi] === "keyed";
    for (const k of Object.keys(o)) {
      const out = (k === "index" && (type === "deliver" || type === "env_receive")) || ((k === "times" || k === "late") && type === "deliver");
      if (k !== "type" && k !== "watch" && !(k === "key" && keyed) && !out && !KEYS[type].includes(k)) throw new BadInput(`action '${type}' has no '${k}'`);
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
    if (type === "env_send") {
      const msg = p.contract.messages.get(String(o.msg));
      if (!msg) throw new BadInput(`port '${p.name}' has no message '${String(o.msg)}'`);
      if (!Array.isArray(o.values) || o.values.length !== msg.fields.length) {
        throw new BadInput(`${msg.name} has ${msg.fields.length} field(s); 'values' must list one value for each`);
      }
      const values = o.values.map((v, k) => {
        const t = msg.fields[k].type;
        if (t.k === "opaque" && !(typeof v === "string" && /^#[1-9][0-9]*$/.test(v))) throw new BadInput(`field '${msg.fields[k].name}': a value of ${t.name} is written "#1", "#2", …`);
        try { return checkValue(t, v, `field '${msg.fields[k].name}'`); } catch (e) { throw new BadInput((e as Error).message); }
      });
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
    const time: { times?: number[]; late?: true } = {};
    if ("times" in o) {
      if (!Array.isArray(o.times) || o.times.some((t) => typeof t !== "number")) throw new BadInput(`'times' must be a list of offsets in ms, one for each instant of the message`);
      time.times = o.times as number[];
    }
    if ("late" in o) {
      if (o.late !== true) throw new BadInput(`'late' is true or absent`);
      time.late = true;
    }
    return { type, port: p.name, ...(keyed ? { key: extra.key } : {}), ...("index" in o ? { index: o.index as number } : {}), ...time, ...(extra.watch ? { watch: extra.watch } : {}) } as Action;
  };
  const readExternals = (x: unknown): boolean[] => {
    if (x === undefined) return [];
    if (!Array.isArray(x)) throw new BadInput("'externals' must be a list");
    return x.map((e) => {
      const r = e && typeof e === "object" ? (e as Record<string, unknown>).result : undefined;
      if (typeof r !== "boolean") throw new BadInput("each external needs \"result\": true or false");
      return r;
    });
  };
  /** Whether `a` is enabled in `s` (the step function throws on an action that is not). */
  const enabledIn = (s: State, a: Action): boolean => {
    if (a.type === "advance" || a.type === "timer" || a.type === "timeout" || (a.type === "deliver" && (a.times || a.late))) {
      try { const r = sem.step(s, { ...a, watch: a.watch ?? [] }); return r.k !== "disabled"; } catch { return false; }
    }
    if (a.type === "env_send") {
      const [p, i] = portOf(a.port);
      if (sem.kind[i] !== "plain") {
        try { sem.step(s, { ...a, watch: [] }); return true; } catch { return false; }
      }
      const to = p.contract.trans.get(s.ev[i])!.get(Semantics.peerSendDir(p) + a.msg);
      return !!to && s.ci[i].filter((m) => !m.d).length < p.contract.queue;
    }
    const { watch: _w, ...bare } = a;
    return sem.enabled(s, () => [null]).some((b) => JSON.stringify(b) === JSON.stringify(bare));
  };
  /** The peer's sends that open a conversation on a keyed port, with `key` unset: a key of the caller's choice. */
  const openings = (s: State): Action[] => sem.ports.flatMap((p, i): Action[] => {
    if (sem.kind[i] !== "keyed" || s.cv![i].length >= sem.cap(i)) return [];
    return [...p.contract.trans.get(p.contract.initial)!.keys()].filter((dm) => dm[0] === Semantics.peerSendDir(p))
      .map((dm) => ({ type: "env_send", port: p.name, key: null, msg: dm.slice(1), values: [] }));
  });
  /** a timer or timeout is listed once it is due */
  const due = (s: State, a: Action) => (a.type !== "timer" && a.type !== "timeout") || enabledIn(s, a);
  const listEnabled = (s: State): Enabled[] => [...sem.enabled(s, () => [null]).filter((a) => due(s, a)), ...openings(s)].flatMap((a): Enabled[] => {
    if (a.type !== "env_send") return [a];
    const fields = portOf(a.port)[0].contract.messages.get(a.msg)!.fields;
    const key = a.key === null ? { opens: true as const } : a.key !== undefined ? { key: a.key } : {};
    return [{ type: "env_send", port: a.port, ...key, msg: a.msg, fields: fields.map((f) => ({ name: f.name, type: typeName(f.type) })) }];
  });

  // ---- the run
  const start = sem.initial();
  if (start.k !== "ok") return { result: "violation", kind: "runtime_error", message: "error creating the initial state", steps: [] };
  let s = start.state;
  const steps: Step[] = [render(s, 0, "initial state")];
  const stateCheck = (): RunResult | null => {
    const c = sem.checkState(s);
    if (!c) return null;
    return c.kind === "obligation"
      ? { result: "violation", kind: c.kind, property: c.property, steps }
      : { result: "violation", kind: c.kind, steps };
  };
  /** Applies `a` with the external results `ext`; returns a result if the run ends here. With `pick`, an external
   *  call beyond `ext` is decided by it; without, the run stops and names the call. */
  const apply = (a: Action, ext: boolean[], pick?: () => boolean): RunResult | null => {
    let r = sem.step(s, a, ext);
    while (r.k === "need_external") {
      if (!pick) {
        return {
          result: "stopped", reason: "external result needed", steps,
          needs: { step: steps.length, act: a, call: `${r.name}(${r.args.map((v) => JSON.stringify(v)).join(", ")})` },
        };
      }
      ext = [...ext, pick()];
      r = sem.step(s, a, ext);
    }
    if (r.k === "need_watch") throw new Error("internal error: a choice of a 'for each' monitor without fork");
    if (r.k === "need_test") throw new Error("internal error: a symbolic choice on the concrete clock");
    if (r.k === "disabled") throw new BadInput(`step ${steps.length}: ${JSON.stringify(a)} is not enabled: ${r.why}`);
    const used = r.calls?.length ?? 0;
    if (used < ext.length) throw new BadInput(`step ${steps.length} gives ${ext.length} external result(s), and the handler made ${used} call(s)`);
    steps.push(render(r.state, steps.length, view.actionText(s, a, r), a, view.eventNames(r), r.calls));
    if (r.k === "violation") {
      return r.kind === "runtime_error"
        ? { result: "violation", kind: r.kind, message: r.message, steps }
        : { result: "violation", kind: r.kind, ...(r.property !== undefined ? { property: r.property } : {}), steps };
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
      const timeAct = a.type === "advance" || a.type === "timer" || a.type === "timeout" || (a.type === "deliver" && (a.times !== undefined || a.late));
      if (!timeAct && !enabledIn(s, a)) throw new BadInput(`step ${steps.length}: ${JSON.stringify(a)} is not enabled`);
      let end: RunResult | null;
      try { end = apply(a, ext); } catch (e) {
        if (e instanceof BadInput || !timeAct) throw e;
        throw new BadInput(`step ${steps.length}: ${JSON.stringify(a)} is not enabled: ${(e as Error).message}`);
      }
      if (end) return end;
    }
    if (opts.seed === undefined) return { result: "stopped", reason: "end of trace", steps, enabled: listEnabled(s) };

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
        case "time": return null;
      }
    };
    const limit = opts.steps ?? DEFAULT_SEED_STEPS;
    for (let k = 0; k < limit; k++) {
      // one entry per message for a peer's send (its values are drawn below), so that wide fields do not crowd out
      // the other actions
      const choices = [...sem.enabled(s, () => [null]).filter((a) => due(s, a)), ...openings(s)];
      // with time: time may pass to the next deadline
      if (sem.timed) {
        const next = Math.min(...sem.invariants(s).map((x) => x.h + x.b * scale - s.now!).filter((d) => d > 0));
        if (Number.isFinite(next)) choices.push({ type: "advance", ms: next / scale });
      }
      if (!choices.length) return { result: "stopped", reason: "no action enabled", steps, enabled: [] };
      let a = choices[below(choices.length)];
      if (a.type === "env_send") {
        const [p, i] = portOf(a.port);
        const fields = p.contract.messages.get(a.msg)!.fields;
        if (a.key === null) {
          // an opening: a key that no conversation of the port has, an earlier one of the run or a new one
          const kt = p.contract.key!.type;
          let k = value(kt);
          while (s.cv![i].some((c) => c.k === k)) k = `#${++top}`;
          note(kt, k);
          a = { ...a, key: k };
        }
        const values = fields.map((f) => value(f.type));
        fields.forEach((f, j) => note(f.type, values[j]));
        a = { ...a, values };
      }
      const end = apply(a, [], () => below(2) === 1);
      if (end) return end;
    }
    return { result: "stopped", reason: "step limit", steps, enabled: listEnabled(s) };
  } catch (e) {
    if (e instanceof BadInput) return { result: "error", message: e.message, steps };
    throw e;
  }
}
