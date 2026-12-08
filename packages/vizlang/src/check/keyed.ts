// The checker for programs that use the 0.1 forms of F1 and F2 (docs/design/0.1-language.md): keys and
// conversations, `per`, `max`, `key exchange`, `dedup`, `new`, `~Refused` events, `for each` and `first`.
//
// It is breadth-first search over the step function (src/run/step.ts), the semantics that `viz run` and the runtime
// run, with two reductions, both exact:
//   - renaming. A program can only move, store and compare opaque values (keys among them) with == and !=, so two
//     states that differ by a one-to-one renaming of their opaque values have the same futures, up to that renaming.
//     Each state is stored in canonical form: its opaque values renamed #1, #2, … in the order a fixed traversal meets
//     them, and the same for the ids of the messages of `dedup` ports. The environment chooses among the values
//     present in the state and one value that is not ("fresh"). Conversations are not sorted: the canonical form is
//     partial, two symmetric states may differ in the order of their conversations, which costs states and never
//     exactness.
//   - one instance. A `per` component is checked as one instance, with key #1: by the per-instance cutoff theorem of
//     the design, it has a violation if and only if the system with any number of instances has one. The
//     differential test compares this with the reference explorer running 1, 2 and 3 concrete instances.
// A `for each k:` property is decided by a monitor that guesses its key: when a value of the key's type enters the
// state for the first time, the search tries both watching it from then on and not; one watched key at a time is
// enough, since a violation of "for every k" is a violation for one k.
//
// Integers are not renamed here: the environment chooses every value of an int field. The result has the shape of
// the 0.x checker's, and its counterexamples are `viz run` traces with `act`.
import { EventRef, EventSet } from "../lang/ast.js";
import { RService, RType, Value } from "../lang/typecheck.js";
import { Renderer } from "../run/render.js";
import { Action, Conv, Ded, Msg, Semantics, State, StepResult } from "../run/step.js";
import { run as runTrace } from "../run/run.js";
import { Zone } from "./dbm.js";
import { Atom, ClockOp, TraceStep, ZoneClock, alarmAllowed, elapse, normalize, solveTrace, splitDiagonal, timeConstants } from "./timed.js";
import { CheckOptions, CheckResult, DEFAULT_MAX_STATES, Step } from "./explore.js";
import { ComponentImpl } from "./impl.js";

type Kind = Extract<CheckResult, { result: "violation" }>["kind"];

/** A state in canonical form: opaque values and message ids renamed by first occurrence. `values` lists the
 *  original values in that order. */
function canonical(s: State): { key: string; values: string[] } {
  const vmap = new Map<string, string>();
  const imap = new Map<number, number>();
  const rv = (x: unknown): unknown => {
    if (typeof x !== "string" || !x.startsWith("#")) return x;
    let y = vmap.get(x);
    if (!y) { y = `#${vmap.size + 1}`; vmap.set(x, y); }
    return y;
  };
  const rid = (id: number) => {
    let y = imap.get(id);
    if (y === undefined) { y = imap.size + 1; imap.set(id, y); }
    return y;
  };
  const rm = (m: Msg | null): Msg | null => {
    if (!m) return null;
    const o: Msg = { m: m.m, a: m.a.map(rv) as Value[] };
    if (m.d) o.d = 1;
    if (m.id !== undefined) o.id = rid(m.id);
    return o;
  };
  const v: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(s.v)) v[k] = rv(x);
  const out: State = {
    v,
    mv: s.mv,
    ev: s.ev,
    ci: s.ci.map((q) => q.map((m) => rm(m)!)),
    co: s.co.map((q) => q.map((m) => rm(m)!)),
    last: s.last.map(rm),
    fb: s.fb,
    mon: s.mon.map((m) => (typeof m === "number" ? m : m.map(rv) as Value[])),
    goal: s.goal,
  };
  if (s.cv) {
    out.cv = s.cv.map((cs) => cs.map((c): Conv => ({
      k: rv(c.k) as Value, o: c.o, mv: c.mv, ev: c.ev, ci: c.ci.map((m) => rm(m)!), co: c.co.map((m) => rm(m)!), last: rm(c.last),
      ...(c.te !== undefined ? { te: c.te } : {}),
    })));
  }
  if (s.ik !== undefined) out.ik = rv(s.ik) as Value;
  if (s.now !== undefined) { out.now = s.now; out.tm = s.tm; out.tc = s.tc; }
  if (s.dd) out.dd = s.dd.map((r): Ded => ({ p: r.p, k: rv(r.k) as Value, id: rid(r.id), r: r.r.map((m) => rm(m)!) }));
  return { key: JSON.stringify(out), values: [...vmap.keys()] };
}

/** The values the environment may choose for a field of each type: every value of a bool, an enum or an int range;
 *  for an opaque type, the values present in the state (in canonical order) and `fresh`, the values absent from it:
 *  as many as one action can bring in, so that a message may carry two new values at once. */
function choices(present: string[], fresh: string[]): (t: RType) => Value[] {
  const opaque = [...present, ...fresh];
  return (t) => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_, i) => t.lo + i);
      case "opaque": return opaque;
      case "duration": return t.values;
      // an instant in a message is chosen at its arrival (F5): in flight it has no value yet
      case "time": return [null];
    }
  };
}

/** A duration in its largest whole unit: 86400000 is "1d", 1500 is "1500ms". */
export function dur(ms: number): string {
  for (const [u, k] of [["d", 86_400_000], ["h", 3_600_000], ["min", 60_000], ["s", 1000]] as const) if (ms !== 0 && ms % k === 0) return `${ms / k}${u}`;
  return `${ms}ms`;
}

const evName = (e: EventRef) => `${e.port}${e.key !== undefined ? `[${e.key}]` : ""}${e.dir}${e.msg}${e.binds ? `(${e.binds.map((b) => b ?? "_").join(", ")})` : ""}`;
const setName = (set: EventSet) => set.map(evName).join(" or ");

/** The text of a property, as the checker shows it. */
export function describeProperty(pr: RService["properties"][number]): string {
  const p = pr.p;
  const scope = (p.k === "never" || p.k === "at_most") && p.scope
    ? (p.scope.k === "per" ? `per ${setName(p.scope.s)}: ` : p.scope.k === "after_until" ? `after ${setName(p.scope.s)} until ${setName(p.scope.t)}: ` : `after ${setName(p.scope.s)} for ${dur(p.scope.d)}: `)
    : "";
  const within = (p.k === "respond" || p.k === "precedes" || p.k === "at_most") && p.within !== undefined ? ` within ${dur(p.within)}` : "";
  const fe = pr.forEach ? `for each ${pr.forEach.name}: ` : "";
  switch (p.k) {
    case "never": return `${fe}${scope}never ${setName(p.e)}`;
    case "at_most": return `${fe}${scope}at_most ${p.n} ${setName(p.e)}${within}`;
    case "precedes": return `${fe}${p.first ? "first " : ""}${setName(p.a)} precedes ${p.each ? "each " : ""}${setName(p.b)}${within}`;
    case "after_never": return `${fe}after ${setName(p.a)} never ${setName(p.b)}`;
    case "respond": return `${fe}after ${setName(p.a)} respond ${setName(p.b)}${within}`;
  }
}

/** A violation met while expanding a state: the step that shows it (none for a check on the state), or, with time,
 *  the bound of a timed property that time passes (`alarm`). */
interface Failure {
  kind: Kind; property?: string; detail: string;
  step: { a: Action; full: Action; ext: boolean[]; tests: boolean[]; r: StepResult } | null;
  alarm?: { h: number; b: number };
}

/** A successor: the state, the action and choices that make it, and with time its zone and clock operations. */
interface Succ { n: State; a: Action; ext: boolean[]; r: Extract<StepResult, { k: "ok" }>; zone?: Zone; ops?: ClockOp[]; atoms?: Atom[] }

export function exploreKeyed(service: RService, impl: ComponentImpl, opts: CheckOptions = {}): CheckResult {
  const maxStates = opts.maxStates ?? DEFAULT_MAX_STATES;
  const t0 = Date.now();
  const ms = (): { ms?: number } => (opts.timing ? { ms: Date.now() - t0 } : {});
  const decl = impl.declaration();
  const per = decl.per;
  const sem = new Semantics(service, impl, { ...(per ? { per: per.type } : {}), timers: decl.timers ?? [] });
  const view = new Renderer(sem, impl.variables());
  const ports = service.ports;
  const describe = (name: string) => describeProperty(service.properties.find((x) => x.name === name)!);
  const timed = sem.timed;
  const timeVars = impl.variables().filter((v) => v.type.k === "time").map((v) => v.name);
  const K = timed ? timeConstants(service, decl) : { shift: 0, M: 0, K: [] as number[] };

  /** The text of a violation of a step. */
  const detailOf = (a: Action, r: Extract<StepResult, { k: "violation" }>): string => {
    const recv = r.events.find((e) => e.dir === "?");
    switch (r.kind) {
      case "property": return `property '${r.property}' (${describe(r.property!)}) was violated`;
      case "missing_handler": return recv ? `the component received ${view.eventName(recv)}, which the protocol allows, and has no handler for it` : `the component has no handler for ${a.type}`;
      case "runtime_error": return `runtime error in handler ${recv ? `${recv.port}?${recv.msg}` : a.type === "timer" ? a.timer : a.port}${r.where ? ` (${r.where})` : ""}: ${r.message}`;
      case "send_outside_protocol": {
        const at = r.attempted!;
        return `the component sent ${view.eventName(at)}, which the protocol of '${at.port}' does not allow in its state`;
      }
      case "queue_full": {
        const at = r.attempted!;
        return `the component sent ${view.eventName(at)} with the outgoing queue of '${at.port}' full (queue ${service.portByName.get(at.port)!.contract.queue})`;
      }
      case "too_many_conversations": {
        const at = r.attempted!;
        const j = ports.findIndex((p) => p.name === at.port);
        return `the component opened a conversation on '${at.port}'${at.key !== undefined ? ` with key ${JSON.stringify(at.key)}` : ""} while ${sem.max(j)} were open, the port's max`;
      }
    }
    return r.kind;
  };

  /** The most opaque values one peer's action brings in: the opaque fields of a message, and its key. */
  const width = Math.max(1, ...service.ports.flatMap((p, i) => [...p.contract.messages.values()]
    .filter((m) => p.contract.msgDir.get(m.name) === Semantics.peerSendDir(p))
    .map((m) => m.fields.filter((f) => f.type.k === "opaque").length + (sem.kind[i] === "keyed" ? 1 : 0))));
  /** `width` values absent from a state whose values are #1 … #top */
  const fresh = (top: number) => Array.from({ length: width }, (_x, k) => `#${top + 1 + k}`);

  /** The successors of `s` (with zone `z`, with time) in a fixed order, through `sink`; or the first violation. Every
   *  combination of external results, of `for each` choices and of the sides of a guard on time is a separate
   *  successor. `ids` gives the handles of new clocks. */
  const expand = (s: State, z: Zone | null, values: (t: RType) => Value[], sink: (x: Succ) => void, ids?: () => number, stop?: () => boolean): Failure | null => {
    let ze: Zone | null = null;
    if (timed) {
      // with time, a state is checked on arrival, before time passes (as `viz run` does)
      const sc = stateFailure(s);
      if (sc) return sc;
      ze = elapse(sem, s, z!);
      for (const x of sem.alarms(s)) {
        if (alarmAllowed(ze, x.h, x.b)) {
          return { kind: "property", property: x.property, step: null, alarm: { h: x.h, b: x.b }, detail: `property '${x.property}' (${describe(x.property)}) was violated: the time passed without the response` };
        }
      }
    }
    for (const a of sem.enabled(s, values)) {
      const stack: { ext: boolean[]; watch: boolean[]; tests: boolean[] }[] = [{ ext: [], watch: [], tests: [] }];
      while (stack.length) {
        const { ext, watch, tests } = stack.pop()!;
        // the choices, without the trailing false ones (a choice not listed is false)
        let w = watch.length;
        while (w > 0 && !watch[w - 1]) w--;
        const act: Action = w ? { ...a, watch: watch.slice(0, w) } : a;
        let clk: ZoneClock | null = null;
        const clock = timed ? (_n: State) => (clk = new ZoneClock(ze!.copy(), tests, ids ?? (() => clk!.zone.freshId()))) : undefined;
        const r = sem.step(s, { ...a, watch }, ext, { fork: true, ...(clock ? { clock } : {}) });
        if (r.k === "need_external") { stack.push({ ext: [...ext, true], watch, tests }, { ext: [...ext, false], watch, tests }); continue; }
        if (r.k === "need_watch") { stack.push({ ext, watch: [...watch, true], tests }, { ext, watch: [...watch, false], tests }); continue; }
        if (r.k === "need_test") { stack.push({ ext, watch, tests: [...tests, true] }, { ext, watch, tests: [...tests, false] }); continue; }
        if (r.k === "disabled") continue;
        // `a`: the action for the trace (a choice not listed is false); `full`: with every choice, for a forked rerun
        if (r.k === "violation") return { kind: r.kind, property: r.property, detail: detailOf(act, r), step: { a: act, full: { ...a, watch }, ext, tests, r } };
        const c = clk as ZoneClock | null;
        if (!c) { sink({ n: r.state, a: act, ext, r }); continue; }
        // with comparisons of two stored instants (D2): one successor per piece of the zone, in a fixed order
        const hs = [...new Set(timeVars.map((v) => r.state.v[v] as number | null).filter((h): h is number => h !== null))];
        for (const p of splitDiagonal(c.zone, hs, opts.noSplit ? [] : K.K)) {
          sink({ n: r.state, a: act, ext, r, zone: p.zone, ops: c.log, atoms: p.atoms });
          if (stop?.()) break; // the state budget is spent: the result is inconclusive, the other pieces are not made
        }
      }
    }
    return timed ? null : stateFailure(s);
  };

  /** The checks on a state (obligation, deadlock). */
  const stateFailure = (s: State): Failure | null => {
    const c = sem.checkState(s);
    if (!c) return null;
    if (c.kind === "obligation") {
      const pr = service.properties.find((x) => x.name === c.property)!;
      const b = (pr.p as { b: EventSet }).b;
      return {
        kind: "obligation", property: c.property, step: null,
        detail: `property '${c.property}' (${describe(c.property)}) is still owed: with all clients quiet, nothing else can happen and the component has not done ${setName(b)}`,
      };
    }
    const owed = ports.flatMap((p, i) => {
      if (!p.provided) return [];
      const sts = sem.kind[i] === "plain" ? [s.mv[i]] : s.cv![i].filter((x) => x.o === 1).map((x) => x.mv);
      return sts.filter((st) => { const outs = [...p.contract.trans.get(st)!.keys()]; return outs.length && outs.every((k) => k[0] === "!"); })
        .map((st) => `'${p.name}' (state '${st}')`);
    });
    return { kind: "deadlock", step: null, detail: `nothing else can happen and the component still owes a response on ${owed.join(", ")}` };
  };

  /** The stored form of a successor: its key, and with time its canonical state and zone. */
  const keyOf = (n: State, zone?: Zone, atoms: Atom[] = []): { key: string; state: State; zone: Zone | null; discrete?: string } => {
    if (!timed) return { key: canonical(n).key, state: n, zone: null };
    const c = normalize(n, zone!, timeVars, K, true, atoms);
    const discrete = canonical(c.state).key;
    return { key: `${discrete}|${c.zone.encode()}`, state: c.state, zone: c.zone, discrete };
  };

  // ---- the search: breadth-first; states are numbered in the order they are found
  const start = sem.initial();
  if (start.k !== "ok") return { result: "violation", kind: "runtime_error", detail: "error creating the initial state", steps: [], states: 0, ...ms() };
  const init = start.state;
  const index = new Map<string, number>();
  const states: string[] = [];
  const bodies: State[] = [];
  const zones: (Zone | null)[] = [];
  const parent: number[] = [];
  const how: number[] = [];
  /** with time: the stored states of each discrete part, for inclusion (D3, decided for 0.1 on 2026-12-08): a zone
   *  inside a stored zone of the same discrete state adds nothing, since every successor of it is inside a
   *  successor of the stored one */
  const byDiscrete = new Map<string, number[]>();
  const add = (k: { key: string; state: State; zone: Zone | null; discrete?: string }, from: number, h: number) => {
    if (index.has(k.key)) return;
    if (k.discrete !== undefined) {
      opts.discrete?.add(k.discrete);
      const same = byDiscrete.get(k.discrete) ?? [];
      if (same.some((id) => k.zone!.within(zones[id]!))) return;
      same.push(states.length);
      byDiscrete.set(k.discrete, same);
    }
    index.set(k.key, states.length);
    states.push(k.key);
    // with time the search reads the stored body (in canonical form: opaque values renamed too, so that the
    // values present are #1 … #n and the fresh ones absent); without, it decodes the key
    bodies.push(timed ? (JSON.parse(k.discrete!) as State) : (null as unknown as State));
    zones.push(k.zone);
    parent.push(from);
    how.push(h);
  };
  add(keyOf(init, timed ? new Zone() : undefined), -1, 0);
  let transitions = 0;
  const goalReached = service.goals.map(() => false);

  /** The chain of states from the initial one to `id`. */
  const chainTo = (id: number) => {
    const chain: number[] = [];
    for (let k = id; k >= 0; k = parent[k]) chain.push(k);
    return chain.reverse();
  };

  /** The trace to state `id`, with real values: from the initial state, the successor that led to each state of the
   *  chain. A value the environment brings in is one the trace never used before. */
  const replay = (id: number): { state: State; steps: Step[]; top: number } => {
    const chain = chainTo(id);
    let cur = init;
    let top = 0;
    const saw = (s: State) => { for (const v of canonical(s).values) { const n = Number(v.slice(1)); if (Number.isInteger(n)) top = Math.max(top, n); } };
    saw(cur);
    const steps: Step[] = [view.step(cur, 0, "initial state")];
    for (let j = 1; j < chain.length; j++) {
      const want = how[chain[j]];
      let k = 0;
      let pick: Succ | null = null;
      const f = expand(cur, null, choices(canonical(cur).values, fresh(top)), (x) => { if (k++ === want) pick = x; });
      if (!pick && f) throw new Error(`internal error: the counterexample cannot be replayed at step ${j}`);
      const got = pick as Succ | null;
      if (!got || canonical(got.n).key !== states[chain[j]]) throw new Error(`internal error: the replayed state at step ${j} differs from the state found by the search`);
      steps.push(view.step(got.n, j, view.actionText(cur, got.a, got.r), got.a, view.eventNames(got.r), got.r.calls));
      cur = got.n;
      saw(cur);
    }
    return { state: cur, steps, top };
  };
  const violation = (id: number, f: Failure, count: number): CheckResult => {
    if (timed) return violationTimed(id, f, count);
    const { state, steps, top } = replay(id);
    const g = expand(state, null, choices(canonical(state).values, fresh(top)), () => {});
    if (!g || g.kind !== f.kind || g.property !== f.property) throw new Error("internal error: the replay does not reproduce the violation");
    if (g.step) {
      const { a, r } = g.step;
      if (r.k === "violation") steps.push(view.step(r.state, steps.length, view.actionText(state, a, r), a, view.eventNames(r), r.calls));
    }
    return { result: "violation", kind: g.kind, detail: g.detail, ...(g.property !== undefined ? { property: g.property } : {}), steps, states: count, ...ms() };
  };

  /** With time: the symbolic trace to state `id` and its violation, solved for concrete instants (timed.ts), then
   *  replayed by `viz run`, whose steps are the counterexample. */
  const violationTimed = (id: number, f: Failure, count: number): CheckResult => {
    const chain = chainTo(id);
    let next = 0;
    const ids = () => ++next;
    let cur = init, zone = new Zone();
    let top = 0;
    const saw = (s: State) => { for (const v of canonical(s).values) { const n = Number(v.slice(1)); if (Number.isInteger(n)) top = Math.max(top, n); } };
    saw(cur);
    const trace: { act: Action; ext: boolean[]; windows: number[] }[] = [];
    const tsteps: TraceStep[] = [];
    const windowsOf = (ops: ClockOp[]) => ops.filter((o): o is Extract<ClockOp, { k: "make" }> => o.k === "make" && !!o.w).map((o) => o.h);
    for (let j = 1; j < chain.length; j++) {
      const want = how[chain[j]];
      let k = 0;
      let pick: Succ | null = null;
      const inv = sem.invariants(cur).map((x) => ({ h: x.h, b: x.b }));
      const fl = expand(cur, zone, choices(canonical(cur).values, fresh(top)), (x) => { if (k++ === want) pick = x; }, ids);
      const got = pick as Succ | null;
      if (!got) throw new Error(`internal error: the counterexample cannot be replayed at step ${j}${fl ? ` (${fl.kind})` : ""}`);
      const c = normalize(got.n, got.zone!, timeVars, K, false, got.atoms);
      const kk = keyOf(got.n, got.zone, got.atoms);
      if (kk.key !== states[chain[j]]) throw new Error(`internal error: the replayed state at step ${j} differs from the state found by the search`);
      tsteps.push({ inv, ops: got.ops! });
      trace.push({ act: got.a, ext: got.ext, windows: windowsOf(got.ops!) });
      cur = c.state;
      zone = c.zone;
      saw(cur);
    }
    const inv = sem.invariants(cur).map((x) => ({ h: x.h, b: x.b }));
    const g = expand(cur, zone, choices(canonical(cur).values, fresh(top)), () => {}, ids);
    if (!g || g.kind !== f.kind || g.property !== f.property) throw new Error("internal error: the replay does not reproduce the violation");
    let last: { h: number; b: number; inv: { h: number; b: number }[] } | null = null;
    if (g.alarm) last = { ...g.alarm, inv };
    else if (g.step) {
      // the violating step needs its clock operations: run it again with a recording clock
      let clk: ZoneClock | null = null;
      const r = sem.step(cur, g.step.full, g.step.ext, { fork: true, clock: () => (clk = new ZoneClock(elapse(sem, cur, zone), g.step!.tests, ids)) });
      if (r.k !== "violation") throw new Error("internal error: the violating step does not violate again");
      const c = clk as ZoneClock | null;
      tsteps.push({ inv, ops: c ? c.log : [] });
      trace.push({ act: g.step.a, ext: g.step.ext, windows: c ? windowsOf(c.log) : [] });
    }
    const sol = solveTrace(tsteps, last);
    if (!sol) throw new Error("internal error: no concrete instants for the counterexample");
    const T = [0, ...sol.at];
    const ms2 = (ticks: number) => Number((ticks / sol.scale).toFixed(sol.digits));
    const acts: unknown[] = [];
    trace.forEach((x, j) => {
      const d = T[j + 1] - T[j];
      if (d > 0) acts.push({ act: { type: "advance", ms: ms2(d) } });
      const act: Action = x.windows.length ? { ...x.act, times: x.windows.map((h) => ms2(sol.clock.get(h)! - T[j + 1])) } as Action : x.act;
      acts.push({ act, externals: x.ext.map((result) => ({ result })) });
    });
    if (last) acts.push({ act: { type: "advance", ms: ms2(T[T.length - 1] - T[T.length - 2]) } });
    const r = runTrace(service, impl, { trace: acts, scale: sol.scale });
    const kindOk = r.result === "violation" && r.kind === g.kind && (r.property ?? undefined) === (g.property ?? undefined);
    if (!kindOk) throw new Error(`internal error: viz run does not reproduce the counterexample (${r.result === "violation" ? `${r.kind} ${r.property ?? ""}` : r.result === "error" ? r.message : r.reason}; the checker: ${g.kind} ${g.property ?? ""}) ${JSON.stringify(acts)}`);
    return { result: "violation", kind: g.kind, detail: g.detail, ...(g.property !== undefined ? { property: g.property } : {}), steps: r.steps, states: count, ...ms() };
  };

  for (let id = 0; id < states.length; id++) {
    const s = timed ? bodies[id] : (JSON.parse(states[id]) as State);
    service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) goalReached[i] = true; });
    const before = states.length;
    const present = canonical(s).values; // #1 … #n: the state is in canonical form
    let k = 0, over = false;
    const f = expand(s, zones[id], choices(present, fresh(present.length)), (x) => {
      transitions++;
      if (over) { k++; return; }
      add(keyOf(x.n, x.zone, x.atoms), id, k++);
      if (states.length > maxStates) over = true;
    }, undefined, () => over);
    if (f) return violation(id, f, before);
    if (over) {
      return {
        result: "inconclusive",
        reason: `state budget of ${maxStates} states exhausted before the search ended; this is a resource limit, not a verdict: ` +
          `raise it with --max-states <N> (command line) or the maxStates option (API)`,
        states: states.length,
        max_states: maxStates,
        ...ms(),
      };
    }
  }

  const missing = service.goals.filter((_, i) => !goalReached[i]);
  if (missing.length) {
    const g = missing[0];
    return {
      result: "violation",
      kind: "unreachable_goal",
      detail: `no trace reaches the goal '${g.name}' (reach ${g.seq.map((e) => `${e.port}${e.dir}${e.msg}`).join(", ")})`,
      steps: [],
      states: states.length,
      ...ms(),
    };
  }
  return {
    result: "proved",
    states: states.length,
    transitions,
    ...ms(),
    properties: service.properties.map((p) => `${p.name}: ${describeProperty(p)}`),
    goals: service.goals.map((g) => g.name),
  };
}
