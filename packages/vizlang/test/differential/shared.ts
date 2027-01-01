// The system of several instances in which everything that can be shared is shared (docs/design/cutoff-proof.md, section 2:
// the tight system T_n), and the programs for it.
//
// `referenceShared` is a breadth-first search over the states of `n` instances. Each instance is stepped by the step function.
// What they share is here, and not in the step function: the fault budgets; one clock, as the region of all their instants
// (regions.ts), so that time passes for all or for none, and no further than any of them lets it; the clocks of dates; the
// counter of each timeline with its moves back; and one function behind each `pure` external, whose answers to one
// instance hold for the others. Of a `proved`, the theorem says that no run of it has a violation; of a violation, that one has it
// with the other instances idle: an idle instance that stopped time, say, would make them differ.
//
// `broken` adds something that the theorem says is not shared. Each must make the verdicts differ on some program, or this
// search would not see it if the language, or the theorem, were wrong.
//
// `perOf` writes a program of one of the other generators as a `per` component: the conversation of its client is that of the
// instance's key. So every form that those generators have is compared with two and three instances.
import { parse } from "../../src/lang/parser.js";
import { RComponent, RService, RType, Value, buildModel } from "../../src/lang/typecheck.js";
import { DslComponent } from "../../src/check/impl.js";
import { Action, Conv, Memo, Semantics, State, entryTimersOf } from "../../src/run/step.js";
import { handlesOf, renameHandles, timeConstants, timeSlots } from "../../src/check/timed.js";
import { Region, RegionClock } from "./regions.js";
import { RefResult, RefUnit, gcd, gridOf, keyedPool, refUnits, timeLiterals } from "./reference.js";
import { everyTake } from "./takes.js";

/** What a broken system shares besides: `max`, over the conversations of all the instances; `queue`, over the messages that all of them sent on a port;
 *  time, which an instance with nothing due holds back (`idle`); or a part of the state (`PARTS`) */
export type Broken = "max" | "queue" | "idle" | keyof typeof PARTS;
/** the conversations of the ports that `on` takes, each as `f` makes it from that of the instance that stepped, where that has the key (`same`), or has any */
const conversations = (sem: Semantics, x: State, its: State, on: (i: number) => boolean, same: boolean, f: (c: Conv, of: Conv) => Conv): Partial<State> =>
  ({ cv: x.cv?.map((cs, i) => (!on(i) ? cs : cs.map((c) => { const of = its.cv![i].find((y) => !same || y.k === c.k); return of ? f(c, of) : c; }))) });
/** Each part of the state that the theorem calls an instance's own: what another instance, `x`, has of it once one stepped to `its`. Not here: `uk`, the keys
 *  used once. `key fresh` is for a `provides` port, where the key is the instance's own. Sharing that only takes runs away, and none of those where the others are
 *  idle, so no verdict can show it */
const PARTS = {
  variables: (x: State, its: State) => ({ v: its.v }),
  monitors: (x: State, its: State) => ({ mon: its.mon, tc: its.tc }),
  goals: (x: State, its: State) => ({ goal: its.goal }),
  timers: (x: State, its: State) => ({ tm: its.tm, ...(its.dk ? { dk: { ...x.dk!, ta: its.dk.ta } } : {}) }),
  /** one table of records for the client of every instance, by the message's id alone */
  records: (x: State, its: State) => ({ dd: its.dd?.map((r) => (r.k === its.ik ? { ...r, k: x.ik! } : r)) }),
  /** one session with the peer of a `requires` port that has no key (H3) */
  sessions: (x: State, its: State, sem: Semantics) => {
    const of = <T>(a: T[], b: T[]) => a.map((y, i) => (sem.ports[i].provided || sem.kind[i] !== "plain" ? y : b[i]));
    return { mv: of(x.mv, its.mv), ev: of(x.ev, its.ev), ci: of(x.ci, its.ci), co: of(x.co, its.co), last: of(x.last, its.last) };
  },
  /** one conversation with the peer of a `requires` port for each key, whichever instance uses it (H3) */
  conversations: (x: State, its: State, sem: Semantics) => ({ cv: x.cv?.map((cs, i) => (sem.ports[i].provided ? cs : its.cv![i])) }),
  /** one instant for the timeouts of a port */
  timeouts: (x: State, its: State, sem: Semantics) => conversations(sem, x, its, () => true, false, (c, of) => (typeof c.te === "number" && typeof of.te === "number" ? { ...c, te: of.te } : c)),
  /** one count of the broker's sends for a port */
  sends: (x: State, its: State, sem: Semantics) => conversations(sem, x, its, () => true, false, (c, of) => (c.nk !== undefined && of.nk !== undefined ? { ...c, nk: of.nk } : c)),
} satisfies Record<string, (x: State, its: State, sem: Semantics) => Partial<State>>;
export const BROKEN: readonly Broken[] = ["max", "queue", "idle", ...Object.keys(PARTS) as (keyof typeof PARTS)[]];
export interface SharedOptions { instances: number; maxStates: number; target?: { kind: string; property?: string }; broken?: Broken }
/** `bounded`: a timeline's counter was held at its highest value of the search (`TOP`): what was found is there, and what was not found may be past it */
export type SharedResult = RefResult & { bounded?: boolean };
/** how far the counter of a timeline moves, and by what */
const TOP = 7, FORWARD = [1, 2];

export function referenceShared(serviceSrc: string, componentSrc: string, opts: SharedOptions): SharedResult {
  const { instances: n, maxStates, broken } = opts;
  let service: RService, c: RComponent, sem: Semantics;
  let K: { shift: number; M: number; K: number[] }, units: RefUnit[][] = [], q = 1;
  try {
    const model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
    service = model.service; c = model.component!;
    if (!c.per) throw new Error("the system of several instances takes a 'per' component");
    const base = { per: c.per.type, timers: c.timers, entryTimers: entryTimersOf(c.vars), keepMemo: true };
    const line = new Semantics(service, new DslComponent(c, service), base).lines[0];
    sem = new Semantics(service, new DslComponent(c, service), { ...base, ...(line ? { moves: { forward: FORWARD, back: Array.from({ length: line.R }, (_x, i) => i + 1) } } : {}) });
    K = timeConstants(service, c);
    if (c.clocks?.length) { // as in referenceTimed: in units of the greatest common divisor of the constants
      const lits = timeLiterals(service, c), step = c.clocks.map(gridOf).reduce(gcd);
      units = c.clocks.map((d) => refUnits(d, step));
      q = [...lits, ...K.K, step].reduce(gcd);
      const big = Math.max(...lits.map(Math.abs), ...units.flat().map((x) => x.to - x.from)) / q;
      K = { shift: big, M: (K.K.length ? 4 : 3) * big + (service.time?.lag ?? 0) / q, K: K.K.map((k) => k / q) };
    }
  } catch (e) { return { result: "error", message: (e as Error).message }; }
  const slots = timeSlots(c.vars), pool = keyedPool(service, c.vars, sem.bindTypes(), sem), perName = (c.per!.type as { name: string }).name;
  // each opaque type its own names, those of the instances' keys first
  const offset = new Map<string, number>();
  let next = 0;
  for (const name of [perName, ...[...pool.keys()].filter((x) => x !== perName)]) { offset.set(name, next); next += Math.max(pool.get(name) ?? 1, name === perName ? n + 1 : 0); }
  const domain = (t: RType): Value[] => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": case "duration": return t.values;
      case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_, i) => t.lo + i);
      case "date": return Array.from({ length: t.n }, (_, i) => i);
      case "opaque": return Array.from({ length: pool.get(t.name) ?? 1 }, (_, i) => `#${offset.get(t.name)! + i + 1}`);
      case "time": case "timeline": return [null];
      case "map": case "set": return [];
      case "ordered": throw new Error("no ordered values here (test/ordered.ts)");
    }
  };
  // -- the whole system: the instances, the region of all their instants, and the answers of the pure externals
  interface Whole { xs: State[]; reg: Region; px: Memo[] }
  const pure = new Map((service.pure ?? []).map((name) => [name, service.externals.get(name)!.map((t) => t.k === "opaque")]));
  const norm = (w: Whole): Whole & { key: string } => {
    const live = w.xs.map((s) => handlesOf(s, slots)), map = new Map(live.flat().map((h, i) => [h, i + 1])), df = new Map<string, number>();
    for (const [k, v] of w.reg.df) { const [a, b] = k.split("|").map(Number); if (map.has(a) && map.has(b)) df.set(`${map.get(a)}|${map.get(b)}`, v); }
    const reg = new Region(new Map([...map].map(([h, to]) => [to, { ...w.reg.cl.get(h)! }])), df).compact();
    const xs = w.xs.map((s) => ({ ...renameHandles(s, slots, map), ...(s.px ? { px: [] } : {}) }));
    // an answer about a value that is nowhere any more is asked for by nobody: no instance has the value, and the peers send another in its place
    const text = JSON.stringify(xs), px = w.px.filter((m) => pure.get(m.n)!.every((op, i) => !op || m.a[i] === null || text.includes(`"${m.a[i] as string}"`)));
    px.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    return { xs, reg, px, key: `${text}|${JSON.stringify(px)}|${reg.encode([...map.values()], K.K)}` };
  };
  const xs0: State[] = [];
  for (let j = 0; j < n; j++) {
    const st = sem.initial({ key: `#${j + 1}` });
    if (st.k !== "ok") return { result: "violation", kind: "runtime_error", failures: [{ kind: "runtime_error" }], level: 0, states: 0 };
    xs0.push(st.state);
  }
  const first = norm({ xs: xs0, reg: new Region(), px: [] });
  const holds = (reg: Region, h: number, op: string, b: number) => reg.holds(h, op, b / q + K.shift, K.M);
  const top = (reg: Region) => Math.max(0, ...reg.cl.keys());
  const put = (reg: Region, I: number, open = false): number => { const h = top(reg) + 1; reg.cl.set(h, { I, c: open ? 1 : 0 }); return h; };
  /** a run starts at one instant, in a unit of every clock: the same for every instance */
  const starts = (w: Whole): Whole[] => {
    const from = Math.max(...units.map((us) => us[0].from)), to = Math.min(...units.map((us) => us[us.length - 1].to)), out: Whole[] = [];
    for (let at = from; at < to; at += q) for (const open of [false, true]) {
      const now = units.map((us) => us.find((x) => x.from <= at && at < x.to)!), reg = w.reg.copy();
      out.push({ ...w, reg, xs: w.xs.map((s) => { const x = structuredClone(s); x.dk!.t = now.map((u) => u.unit); x.dk!.h = now.map((u) => put(reg, K.shift - (u.to - at) / q, open)); return x; }) });
    }
    return out;
  };
  /** the first clock of dates of instance j whose unit ends now goes to its next one; none once a range ended */
  const boundary = (w: Whole, j: number): Whole[] => {
    const s = w.xs[j], at = (i: number) => units[i].findIndex((x) => x.unit === s.dk!.t[i]), due = units.map((_u, i) => i).filter((i) => holds(w.reg, s.dk!.h[i]!, ">=", 0));
    if (!due.length || due.some((i) => at(i) === units[i].length - 1)) return [];
    const i = due[0], x = units[i][at(i) + 1], reg = w.reg.copy(), s2 = structuredClone(s);
    s2.dk!.t[i] = x.unit;
    s2.dk!.h[i] = put(reg, K.shift - (x.to - x.from) / q);
    const now = put(reg, K.shift);
    s2.dk!.ta.forEach((t, k) => { if (t && t.c === i && t.d <= x.unit) { s2.tm![k] = now; s2.dk!.ta[k] = null; } });
    return [{ ...w, reg, xs: w.xs.map((y, k) => (k === j ? s2 : y)) }];
  };
  const ended = (s: State, reg: Region) => !!s.dk && units.some((us, i) => us[us.length - 1].unit === s.dk!.t[i] && holds(reg, s.dk!.h[i]!, ">=", 0));
  const seen = new Set<string>([first.key]), goalReached = service.goals.map(() => false), failures: { kind: string; property?: string }[] = [];
  let level: (Whole & { key: string })[] = [first], bounded = false, cut = false;
  for (let depth = 0; level.length; depth++) {
    const nextLevel: typeof level = [];
    for (const w of level) {
      if (seen.size > maxStates) return { result: "inconclusive", states: seen.size };
      const { xs, reg, px } = w, before = failures.length;
      let dead = false;
      const fail = (kind: string, property?: string) => {
        const t = opts.target;
        if (t && (t.kind !== kind || t.property !== property)) { dead = true; return; }
        failures.push(property === undefined ? { kind } : { kind, property });
      };
      for (const s of xs) {
        service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) goalReached[i] = true; });
        const r = sem.checkState(s);
        if (r) { fail(r.kind, r.kind === "obligation" ? r.property : undefined); break; }
        for (const a of sem.alarms(s)) if (holds(reg, a.h, ">", a.b)) fail("property", a.property);
      }
      if (failures.length > before || dead) continue;
      const succ: Whole[] = [], begun = !xs[0].dk || xs[0].dk.t[0] >= 0;
      if (!begun) succ.push(...starts(w));
      else {
        // time passes for all the instances, as far as each of them lets it
        const d = reg.delay(K.M, K.K), held = broken === "idle" && n > 1 && xs.some((s) => !sem.invariants(s).length);
        const stops = d ? xs.map((s) => sem.invariants(s).filter((x) => !holds(d, x.h, "<=", x.b))) : [];
        if (d && !held && stops.every((x) => !x.length)) succ.push({ xs, reg: d, px });
        // the counter of a timeline is one: every instance sees its move
        for (const a of sem.lines.length ? sem.enabled(xs[0], domain).filter((x) => x.type === "move") : []) {
          if (xs[0].tl!.h[sem.lines.findIndex((l) => l.name === a.line)] + a.delta > TOP) { bounded = true; continue; }
          const moved = xs.map((s) => sem.step(s, a, []));
          if (moved.every((r) => r.k === "ok")) succ.push({ xs: moved.map((r) => (r as { state: State }).state), reg, px });
        }
        for (let j = 0; j < n && failures.length === before; j++) {
          const s = xs[j].px ? { ...xs[j], px } : xs[j], had = succ.length;
          if (s.dk) succ.push(...boundary(w, j));
          const acts = everyTake(sem, s, sem.enabled(s, domain).filter((x) => x.type !== "tick" && x.type !== "move" && x.type !== "advance"));
          for (const a0 of acts) for (const a of sem.lines.length ? inWindows(sem, s, a0) : [a0]) {
            const stack: { ext: boolean[]; watch: boolean[]; tests: boolean[]; order: number[] }[] = [{ ext: [], watch: [], tests: [], order: [] }];
            while (stack.length) {
              const { ext, watch, tests, order } = stack.pop()!;
              let clk: RegionClock | null = null, t = top(reg);
              const r = sem.step(s, { ...a, watch, order }, ext, { fork: true, everyOrder: true, clock: () => (clk = new RegionClock(reg.copy(), tests, () => ++t, K.shift, K.M, K.K, q)) });
              if (r.k === "need_external") { stack.push({ ext: [...ext, true], watch, tests, order }, { ext: [...ext, false], watch, tests, order }); continue; }
              if (r.k === "need_watch") { stack.push({ ext, watch: [...watch, true], tests, order }, { ext, watch: [...watch, false], tests, order }); continue; }
              if (r.k === "need_test") { stack.push({ ext, watch, tests: [...tests, true], order }, { ext, watch, tests: [...tests, false], order }); continue; }
              if (r.k === "need_order") { for (let i = r.n - 1; i >= 0; i--) stack.push({ ext, watch, tests, order: [...order, i] }); continue; }
              if (r.k === "cut") { cut = true; continue; } // (more external results in one run than are listed: what the rest of the level has is still told)
              if (r.k === "disabled") continue;
              if (r.k === "violation") { fail(r.kind, r.property); continue; }
              const then = (clk as RegionClock | null)?.reg ?? reg, its = r.state;
              if (broken === "max" || broken === "queue") {
                const over = sem.ports.findIndex((p, i) => !p.provided && (broken === "max" ? p.max !== undefined && sum(xs, j, its, (x) => x.cv?.[i]?.filter((y) => y.o === 1).length ?? 0) > p.max
                  : sum(xs, j, its, (x) => Math.max(x.co[i]?.length ?? 0, ...(x.cv?.[i] ?? []).map((y) => y.co.length))) > p.contract.queue));
                if (over >= 0) { fail(broken === "max" ? "too_many_conversations" : "queue_full"); continue; }
              }
              succ.push({ reg: then, px: its.px ? [...its.px] : px, xs: xs.map((x, k) => (k === j ? its : { ...x, fb: its.fb, ...(broken && broken in PARTS ? PARTS[broken as keyof typeof PARTS](x, its, sem) : {}) })) });
            }
          }
          // Lemma 7: the instance that holds time back can take a step of its own, but at the end of a range of dates, where time ends for all
          if (stops[j]?.length && succ.length === had && failures.length === before && !dead && !cut && !ended(s, reg)) throw new Error(`instance ${j + 1} stops time for good: ${stops[j]!.map((x) => x.what).join(", ")} in ${JSON.stringify(s)}`);
        }
      }
      // (the level of the first violation: finish it, add nothing new. So no budget ends the search with a violation found and not told)
      if (failures.length) continue;
      for (const x of succ) { const nx = norm(x); if (!seen.has(nx.key)) { seen.add(nx.key); nextLevel.push(nx); } }
    }
    if (failures.length) return { result: "violation", kind: failures[0].kind, failures, level: depth, states: seen.size, ...(bounded ? { bounded } : {}) };
    if (cut) return { result: "inconclusive", states: seen.size };
    level = nextLevel;
  }
  if (service.goals.some((_, i) => !goalReached[i])) return { result: "unreachable_goal", states: seen.size, ...(bounded ? { bounded } : {}) };
  return { result: "proved", states: seen.size, ...(bounded ? { bounded } : {}) };
}
const sum = (xs: State[], j: number, its: State, of: (s: State) => number) => xs.reduce((m, x, k) => m + of(k === j ? its : x), 0);

/** a delivery with each place that the timeline values of its message may have in their windows */
function inWindows(sem: Semantics, s: State, a: Action): Action[] {
  if (a.type !== "deliver" || a.late) return [a];
  const i = sem.ports.findIndex((p) => p.name === a.port), ci = sem.kind[i] === "plain" ? s.ci[i] : s.cv![i][sem.convIndex(s, i, sem.kind[i] === "inst" ? s.ik : a.key)]?.ci, m = ci?.[a.index ?? 0];
  const ws = m ? sem.ports[i].contract.messages.get(m.m)!.fields.flatMap((f) => (f.type.k === "timeline" ? [f.type.win!] : [])) : [];
  return ws.length ? ws.reduce<number[][]>((cs, w) => cs.flatMap((x) => Array.from({ length: w.hi - w.lo + 1 }, (_x, o) => [...x, w.lo + o])), [[]]).map((lines) => ({ ...a, lines }) as Action) : [a];
}

/** The program as a `per` component whose one `provides` port is keyed by the instance's key: a plain port gets a key, and
 *  the key of a keyed one becomes the instance's. Null for a program that is `per` already, or has another shape (two ports that it provides, a contract used twice). */
export function perOf(p: { service: string; component: string }): { service: string; component: string } | null {
  if (/component\s+\w+\s+for\s+\w+\s+per\b/.test(p.component)) return null;
  const ports = [...p.service.matchAll(/provides\s+(\w+)\s*:\s*(\w+)([^\n]*)/g)];
  if (ports.length !== 1) return null;
  const [, port, contract] = ports[0];
  if (new RegExp(`requires\\s+\\w+\\s*:\\s*${contract}\\b`).test(p.service)) return null;
  const open = new RegExp(`(contract\\s+${contract}\\s*\\{)([^}]*)`), its = open.exec(p.service)?.[2] ?? "", had = /\bkey\s+(?:fresh\s+)?(\w+)\s*:\s*(\w+)/.exec(its);
  if (!had) {
    return {
      service: `type InstK = opaque\n${p.service.replace(open, "$1\n  key inst: InstK$2")}`,
      component: p.component.replace(/(component\s+\w+\s+for\s+\w+)/, "$1 per inst: InstK"),
    };
  }
  // (an opening is refused only past a `max`, which the port of the instance's own key does not have)
  if (new RegExp(`\\b${port}(\\[\\w+\\])?~Refused\\b`).test(p.service + p.component)) return null;
  const names = new Set([...p.component.matchAll(new RegExp(`on\\s+${port}\\[(\\w+)\\]\\?`, "g"))].map((m) => m[1]));
  if (names.size !== 1 || new RegExp(`\\b${port}\\[(?!${[...names][0]}\\])`).test(p.component)) return null;
  const name = [...names][0]!;
  return {
    service: p.service.replace(new RegExp(`(provides\\s+${port}\\s*:\\s*${contract})\\s+max\\s+\\d+`), "$1").replace(new RegExp(`for each (\\w+): (?=[^\\n]*\\b${port}\\[\\1\\])`, "g"), "").replace(new RegExp(`\\b${port}\\[\\w+\\]`, "g"), port),
    component: p.component.replace(/(component\s+\w+\s+for\s+\w+)/, `$1 per ${name}: ${had[2]}`).replace(new RegExp(`\\b${port}\\[${name}\\]`, "g"), port),
  };
}
