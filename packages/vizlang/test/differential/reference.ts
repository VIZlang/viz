// Reference explorer for the differential test. Deliberately simple and separate from src/check/explore.ts: it is
// breadth-first search over the step function (src/run/step.ts, the rules of docs/spec.md "Semantics"), with
// JSON-string states and one Set for the visited set. Against the prototype's explorer it has two changes:
//   - domains: every value of an int range, and N concrete values for each opaque type, where N is the number of
//     opaque slots of that type a state can hold plus the largest number of fields of that type in one message;
//     no renaming of opaque values and no symmetry reduction;
//   - instead of stopping at the first violation, it finishes the breadth-first level where the first violation was
//     found and returns every (kind, property) found in that level, with the level.
// It shares only the parser, the typechecker, the handler interpreter and the step function with the checker, and with the step
// function the list of the actions of a state, but for the messages taken out of order (takes.ts). It builds no trace.
import { Dir } from "../../src/lang/ast.js";
import { parse } from "../../src/lang/parser.js";
import { RComponent, RService, RType, Value, buildModel } from "../../src/lang/typecheck.js";
import { DslComponent } from "../../src/check/impl.js";
import { Semantics, State } from "../../src/run/step.js";
import { everyTake } from "./takes.js";

export type RefResult =
  | { result: "proved"; states: number }
  | { result: "violation"; kind: string; failures: { kind: string; property?: string }[]; level: number; states: number }
  | { result: "unreachable_goal"; states: number }
  | { result: "inconclusive"; states: number }
  | { result: "error"; message: string };

export function canon(x: unknown): string {
  if (x === null || typeof x !== "object") return x === undefined ? "null" : JSON.stringify(x);
  if (Array.isArray(x)) return "[" + x.map(canon).join(",") + "]";
  const keys = Object.keys(x as object).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canon((x as Record<string, unknown>)[k])).join(",") + "}";
}

/** N for each opaque type: slots of that type in a state (variables, each queue at its largest, the client's last
 *  message, the property monitors) plus the most fields of that type in one message. */
export function opaqueValues(service: RService, vars: { type: RType }[], bindTypes: RType[]): Map<string, number> {
  const count = (types: RType[], name: string) => types.filter((t) => t.k === "opaque" && t.name === name).length;
  const names = new Set<string>();
  const allMsgs = service.ports.flatMap((p) => [...p.contract.messages.values()]);
  for (const m of allMsgs) for (const f of m.fields) if (f.type.k === "opaque") names.add(f.type.name);
  const out = new Map<string, number>();
  for (const name of names) {
    let slots = count(vars.map((v) => v.type), name) + count(bindTypes, name);
    for (const p of service.ports) {
      const most = (dir: Dir) => Math.max(0, ...[...p.contract.messages.values()]
        .filter((m) => p.contract.msgDir.get(m.name) === dir).map((m) => count(m.fields.map((f) => f.type), name)));
      const toComp = most(p.provided ? "?" : "!"), fromComp = most(p.provided ? "!" : "?");
      const room = p.contract.queue + service.faults.dup;
      slots += room * toComp + room * fromComp + (p.provided ? toComp : 0);
    }
    const widest = Math.max(0, ...allMsgs.map((m) => count(m.fields.map((f) => f.type), name)));
    out.set(name, slots + widest);
  }
  return out;
}

export function referenceCheck(serviceSrc: string, componentSrc: string, maxStates = 2_000_000): RefResult {
  let service: RService, sem: Semantics, vars: { name: string; type: RType }[];
  try {
    const model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
    service = model.service;
    sem = new Semantics(model.service, new DslComponent(model.component!, model.service));
    vars = model.component!.vars;
  } catch (e) {
    return { result: "error", message: (e as Error).message };
  }
  const opaqueN = opaqueValues(service, vars, sem.bindTypes());
  const domain = (t: RType): Value[] => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_, i) => t.lo + i);
      case "opaque": return Array.from({ length: opaqueN.get(t.name) ?? 1 }, (_, i) => `#${i + 1}`);
      case "duration": return t.values;
      case "time": return [null];
      // a timeline field (F6b) takes its value in its window when the message arrives
      case "timeline": return [null];
      case "date": return Array.from({ length: t.n }, (_, i) => i); // every unit (F5b)
      case "ordered": throw new Error("the reference explorer takes no ordered values (F6: test/ordered.ts has its own)");
      case "map": case "set": return []; // a variable only: no message carries one
    }
  };

  const start = sem.initial();
  if (start.k !== "ok") return { result: "violation", kind: "runtime_error", failures: [{ kind: "runtime_error" }], level: 0, states: 0 };
  const init = start.state;
  // clocks of dates (F5b) without `time`: this explorer's own list of what happens to them, and the state a step of the
  // component is taken in shows the units of the list, with every end ahead
  const clock = service.time || !sem.dclocks.length ? null : refEvents(sem.dclocks as DateType[]);
  const placed = (s: State, p: number): State => ({ ...s, now: 0, dk: { t: clock!.units[p], h: sem.dclocks.map(() => 1), ta: [] }, pos: p } as State);

  const seen = new Set<string>();
  let level: State[] = [init];
  seen.add(canon(init));
  const goalReached = service.goals.map(() => false);
  const failures: { kind: string; property?: string }[] = [];

  for (let depth = 0; level.length; depth++) {
    const next: State[] = [];
    for (const s of level) {
      if (seen.size > maxStates) return { result: "inconclusive", states: seen.size };
      service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) goalReached[i] = true; });
      const succ: State[] = [];
      const fail = (kind: string, property?: string) => { failures.push(property === undefined ? { kind } : { kind, property }); };
      const p = (s as { pos?: number }).pos;
      // a run starts between two boundaries; a boundary is one step, and another step comes before the next one is due
      if (clock && p === undefined) clock.starts.forEach((yes, q) => { if (yes) succ.push(placed(s, q)); });
      else if (clock && p! + 1 < clock.units.length) succ.push(placed(s, p! + 1));
      const actions = clock ? (p !== undefined && clock.starts[p] ? everyTake(sem, s, sem.enabled(s, domain)).filter((a) => a.type !== "tick") : []) : everyTake(sem, s, sem.enabled(s, domain));
      let failed = false;
      expand: for (const a of actions) {
        // every combination of external results is a separate successor (rule 5.3)
        const stack: boolean[][] = [[]];
        while (stack.length) {
          const externals = stack.pop()!;
          const r = sem.step(s, a, externals);
          if (r.k === "need_external") { stack.push([...externals, true], [...externals, false]); continue; }
          if (r.k === "cut") throw new Error("internal error: a run with more than 12 external results, which this reference explorer does not model (D6)");
          if (r.k === "need_watch") continue; // only with fork, which a 0.x program does not need
          if (r.k === "need_order") throw new Error("reference: a 'for' order choice in a 0.x program");
          if (r.k === "violation") { fail(r.kind, r.property); failed = true; break expand; }
          if (r.k !== "ok") throw new Error(`reference: a step gave ${r.k}, which needs time`);
          succ.push(r.state);
        }
      }
      if (failed) continue;
      const c = sem.checkState(s);
      if (c) { fail(c.kind, c.kind === "obligation" ? c.property : undefined); continue; }
      if (failures.length) continue; // the level of the first violation: finish it, add nothing new
      for (const x of succ) {
        const k = canon(x);
        if (seen.has(k)) continue;
        seen.add(k);
        next.push(x);
      }
    }
    if (failures.length) return { result: "violation", kind: failures[0].kind, failures, level: depth, states: seen.size };
    level = next;
  }
  if (service.goals.some((_, i) => !goalReached[i])) return { result: "unreachable_goal", states: seen.size };
  return { result: "proved", states: seen.size };
}

// ---------------------------------------------------------------- the 0.1 forms of F1 and F2

/** How many values of each opaque type a state of one instance can hold at once, plus the most a peer's message
 *  brings in at once: the pool of concrete values the environment chooses from, so that values new to the instance
 *  are always among them. Places: the variables, the monitors (values bound, the watched key of a `for each`), the
 *  instance key, and per port the messages in flight both ways (the queue plus the copies the budget allows) and the
 *  client's last message; on a keyed port, those of each conversation it may have, and each conversation's key; the
 *  replies a `dedup` record keeps. A read a property names (item 9) brings in its arguments. */
export function keyedPool(service: RService, vars: { type: RType }[], bindTypes: RType[], sem: Semantics): Map<string, number> {
  const count = (types: RType[], name: string) => types.filter((t) => t.k === "opaque" && t.name === name).length;
  const keyName = (p: RService["ports"][number]) => (p.contract.key?.type as { name?: string } | undefined)?.name;
  const names = new Set<string>();
  for (const p of service.ports) {
    for (const m of p.contract.messages.values()) for (const f of m.fields) if (f.type.k === "opaque") names.add(f.type.name);
    const k = keyName(p);
    if (k) names.add(k);
    // item 9: a read's parameters (a sender is a field of its messages)
    for (const rd of p.contract.reads ?? []) for (const x of rd.params) if (x.type.k === "opaque") names.add(x.type.name);
  }
  for (const v of vars) if (v.type.k === "opaque") names.add(v.type.name);
  // a map or a set (F3): each of its `max` entries holds its key and its fields
  const inColls = (name: string) => vars.reduce((n, v) => n + (v.type.k === "map" || v.type.k === "set"
    ? v.type.max * (count([v.type.key], name) + (v.type.k === "map" ? count(v.type.fields.map((f) => f.type), name) : 0)) : 0), 0);
  for (const v of vars) {
    if (v.type.k === "map" || v.type.k === "set") for (const t of [v.type.key, ...(v.type.k === "map" ? v.type.fields.map((f) => f.type) : [])]) if (t.k === "opaque") names.add(t.name);
  }
  if (sem.opts.per?.k === "opaque") names.add(sem.opts.per.name);
  const out = new Map<string, number>();
  for (const name of names) {
    let slots = count(vars.map((v) => v.type), name) + count(bindTypes, name) + inColls(name);
    if (sem.opts.per?.k === "opaque" && sem.opts.per.name === name) slots++;
    let widest = 0;
    service.ports.forEach((p, i) => {
      const most = (dir: string) => Math.max(0, ...[...p.contract.messages.values()]
        .filter((m) => p.contract.msgDir.get(m.name) === dir).map((m) => count(m.fields.map((f) => f.type), name)));
      const toComp = most(p.provided ? "?" : "!"), fromComp = most(p.provided ? "!" : "?");
      const room = p.contract.queue + service.faults.dup;
      const opens = sem.kind[i] === "keyed" && keyName(p) === name ? 1 : 0;
      const conv = room * toComp + room * fromComp + (p.provided ? toComp : 0) + opens + (p.dedup ? (room + 1) * p.contract.queue * fromComp : 0);
      slots += (sem.kind[i] === "plain" ? 1 : sem.cap(i)) * conv;
      widest = Math.max(widest, toComp + opens, ...sem.readNames[i].map((rd) => count(sem.readSent(p, rd).map((x) => x.type), name)));
    });
    out.set(name, slots + widest);
  }
  return out;
}

/** The reference for a program with the 0.1 forms: breadth-first search over the step function, without renaming,
 *  with a concrete pool of opaque values per type (keyedPool; each type its own names) and, for a `per` component,
 *  `instances` concrete instances with keys #1, #2, … that share nothing but the fault budget. A violation of any
 *  instance is a violation; a goal is reached when an instance reaches it. Every choice of the `for each` monitors
 *  is tried, as the externals are. With one opaque type, the pool's values and `new`'s never mean two types.
 *  `everNew`: `new` gives a name that the run never had, as the runtime's does, and not one by the rule of the step function, which
 *  the checker has too. There the values of each state are renamed by their first appearance, so that the search ends, and a peer sends each
 *  value of the state or one of three new ones. */
export function referenceKeyed(serviceSrc: string, componentSrc: string, opts: { instances?: number; maxStates?: number; neverReuse?: number; everNew?: boolean } = {}): RefResult {
  const maxStates = opts.maxStates ?? 2_000_000;
  let service: RService, sem: Semantics, vars: { name: string; type: RType }[], made = 0;
  try {
    const model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
    service = model.service;
    const per = model.component!.per;
    sem = new Semantics(model.service, new DslComponent(model.component!, model.service), { ...(per ? { per: per.type } : {}), ...(opts.neverReuse !== undefined ? { keepMemo: true } : {}), ...(opts.everNew ? { fresh: () => `#new${++made}` } : {}) });
    if (opts.neverReuse !== undefined && per) throw new Error("the reference with values that never repeat takes no 'per' component");
    vars = model.component!.vars;
  } catch (e) {
    return { result: "error", message: (e as Error).message };
  }
  const n = sem.opts.per ? Math.max(1, opts.instances ?? 1) : 1;
  const pool = keyedPool(service, vars, sem.bindTypes(), sem);
  // each opaque type its own names; the per type first, so that the instance keys #1 … #n are its values
  const offset = new Map<string, number>();
  let next = 0;
  const perName = sem.opts.per?.k === "opaque" ? sem.opts.per.name : null;
  for (const name of [...(perName ? [perName] : []), ...[...pool.keys()].filter((x) => x !== perName)]) {
    offset.set(name, next);
    next += Math.max(pool.get(name)!, name === perName ? n + 1 : 0);
  }
  const domain = (t: RType): Value[] => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_, i) => t.lo + i);
      case "opaque": return Array.from({ length: pool.get(t.name) ?? 1 }, (_, i) => `#${(offset.get(t.name) ?? 0) + i + 1}`);
      case "duration": return t.values;
      case "time": return [null];
      // a timeline field (F6b) takes its value in its window when the message arrives
      case "timeline": return [null];
      case "date": return Array.from({ length: t.n }, (_, i) => i); // every unit (F5b)
      case "ordered": throw new Error("the reference explorer takes no ordered values (F6: test/ordered.ts has its own)");
      case "map": case "set": return []; // a variable only: no message carries one
    }
  };

  // F7 (`neverReuse`: a depth): an opaque field takes a value of its type in the state, or one of two new values named
  // after the depth, so that a value that left the state never comes back on the same path; the memo of the pure
  // externals is never dropped, and the search stops after that many levels
  const valuesIn = (x: unknown, prefix: string, out = new Set<string>()): string[] => {
    if (typeof x === "string") { if (x.startsWith(prefix)) out.add(x); }
    else if (Array.isArray(x)) x.forEach((y) => valuesIn(y, prefix, out));
    else if (x && typeof x === "object") Object.values(x).forEach((y) => valuesIn(y, prefix, out));
    return [...out];
  };
  const domainAt = (s: State, depth: number) => opts.neverReuse === undefined && !opts.everNew ? domain : (t: RType): Value[] => {
    if (t.k !== "opaque") return domain(t);
    if (opts.everNew) { const all = valuesIn(s, "#"); return [...all, ...[1, 2, 3].map((k) => `#${all.length + k}`)]; }
    const prefix = `#${t.name}:`;
    return [...valuesIn(s, prefix).sort(), `${prefix}${depth}a`, `${prefix}${depth}b`];
  };

  const xs0: State[] = [];
  for (let j = 0; j < n; j++) {
    const st = sem.initial({ key: `#${j + 1}` });
    if (st.k !== "ok") return { result: "violation", kind: "runtime_error", failures: [{ kind: "runtime_error" }], level: 0, states: 0 };
    xs0.push(st.state);
  }
  const renamed = (xs: State[]): State[] => {
    const names = new Map<string, string>();
    return JSON.parse(JSON.stringify(xs).replace(/"#[^"]*"/g, (x) => { if (!names.has(x)) names.set(x, `"#${names.size + 1}"`); return names.get(x)!; })) as State[];
  };
  // the step function builds every state with its keys in one order, so JSON is a canonical text
  const seen = new Set<string>([JSON.stringify(xs0)]);
  let level: State[][] = [xs0];
  const goalReached = service.goals.map(() => false);
  const failures: { kind: string; property?: string }[] = [];
  for (let depth = 0; level.length; depth++) {
    if (opts.neverReuse !== undefined && depth > opts.neverReuse) return { result: "proved", states: seen.size };
    const nextLevel: State[][] = [];
    for (const xs of level) {
      if (seen.size > maxStates) return { result: "inconclusive", states: seen.size };
      for (const s of xs) service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) goalReached[i] = true; });
      const succ: State[][] = [];
      let failed = false;
      const fail = (kind: string, property?: string) => { failures.push(property === undefined ? { kind } : { kind, property }); failed = true; };
      inst: for (let j = 0; j < n; j++) {
        const s = xs[j];
        for (const a of everyTake(sem, s, sem.enabled(s, domainAt(s, depth)))) {
          const stack: { ext: boolean[]; watch: boolean[]; order: number[] }[] = [{ ext: [], watch: [], order: [] }];
          while (stack.length) {
            const { ext, watch, order } = stack.pop()!;
            const r = sem.step(s, { ...a, watch, order }, ext, { fork: true, everyOrder: true });
            if (r.k === "need_external") { stack.push({ ext: [...ext, true], watch, order }, { ext: [...ext, false], watch, order }); continue; }
            if (r.k === "cut") throw new Error("internal error: a run with more than 12 external results, which this reference explorer does not model (D6)");
            if (r.k === "need_watch") { stack.push({ ext, watch: [...watch, true], order }, { ext, watch: [...watch, false], order }); continue; }
            if (r.k === "need_order") { for (let i = r.n - 1; i >= 0; i--) stack.push({ ext, watch, order: [...order, i] }); continue; }
            if (r.k === "violation") { fail(r.kind, r.property); break inst; }
            if (r.k !== "ok") throw new Error(`reference: a step gave ${r.k}, which needs time`);
            // the instances share the fault budget
            succ.push(xs.map((x, y) => (y === j ? r.state : { ...x, fb: r.state.fb })));
          }
        }
      }
      if (failed) continue;
      for (const s of xs) {
        const c = sem.checkState(s);
        if (c) { fail(c.kind, c.kind === "obligation" ? c.property : undefined); break; }
      }
      if (failed || failures.length) continue;
      for (const y of succ) {
        const x = opts.everNew ? renamed(y) : y, k = JSON.stringify(x);
        if (seen.has(k)) continue;
        seen.add(k);
        nextLevel.push(x);
      }
    }
    if (failures.length) return { result: "violation", kind: failures[0].kind, failures, level: depth, states: seen.size };
    level = nextLevel;
  }
  if (service.goals.some((_, i) => !goalReached[i])) return { result: "unreachable_goal", states: seen.size };
  return { result: "proved", states: seen.size };
}

// ---------------------------------------------------------------- the clocks of dates (item 4, gate G5)
// The definition of docs/design/item4-proof.md, section 3, walked instant by instant on a grid, with nothing of the
// code under test (lang/dates.ts: f, M, the search over the peaks, `Clocks`, the lengths): the unit of an instant is the
// greatest one whose label the wall clock has shown, or passed, by then. It takes from the program its labels (the first
// one, the unit, their number) and from the zone its transitions and offsets, which gate G1 compares with the release's
// own listing.

export type DateType = Extract<RType, { k: "date" }>;
/** A unit that has instants, from `from` up to, not including, `to` (ms since 1970-01-01 UTC) */
export interface RefUnit { unit: number; from: number; to: number }

export const gcd = (a: number, b: number): number => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };
/** the transitions and offsets of a date type's clock; a fixed offset has no transition */
const zoneOf = (d: DateType) => (d.zone ? { u: d.zone.table.u, o: d.zone.table.o } : { u: [], o: [d.off! * 60_000] });
/** the first and last stretch whose offsets the units of `d` can meet: every instant that shows a wall time from A up to
 *  the end of the last unit is inside [A - the greatest offset, end - the least one] */
function stretches(d: DateType): { from: number; first: number; last: number } {
  const { u, o } = zoneOf(d);
  const from = d.a - Math.max(...o), to = d.a + d.n * d.g - Math.min(...o);
  let first = 0, last = 0;
  u.forEach((t, k) => { if (t <= from) first = k + 1; if (t <= to) last = k + 1; });
  return { from, first, last };
}
/** A step of the grid on which every label, transition and offset of `d` falls: the unit changes at none between */
export function gridOf(d: DateType): number {
  const { u, o } = zoneOf(d), { first, last } = stretches(d);
  let g = d.g;
  for (let k = first; k <= last; k++) { g = gcd(g, d.a - o[k]); if (k > first) g = gcd(g, u[k - 1]); }
  return g;
}
/** The units of `d` that have instants, in order, by walking the grid of `step` ms from before the first label */
export function refUnits(d: DateType, step: number): RefUnit[] {
  const { u, o } = zoneOf(d);
  const out: RefUnit[] = [];
  // before this instant no wall time has reached A
  let t = Math.floor(stretches(d).from / step) * step, k = 0, shown = -1;
  for (;; t += step) {
    while (k < u.length && u[k] <= t) k++;
    // the highest label shown or passed so far: it never comes back down
    const unit = Math.floor((t + o[k] - d.a) / d.g);
    if (unit <= shown) continue;
    if (shown >= 0) out[out.length - 1].to = t;
    if (unit >= d.n) return out;
    shown = unit;
    out.push({ unit, from: t, to: NaN });
  }
}

/** What happens to clocks of dates while a run passes the instants where all their ranges overlap: one step for each unit
 *  that begins after the first of these instants, in time and then in the order of the clocks. The units of every clock
 *  after each number of steps, and whether a run may start, and time pass, there. */
export function refEvents(clocks: DateType[]): { units: number[][]; starts: boolean[] } {
  const step = clocks.map(gridOf).reduce(gcd), all = clocks.map((d) => refUnits(d, step));
  const from = Math.max(...all.map((us) => us[0].from)), to = Math.min(...all.map((us) => us[us.length - 1].to));
  const steps: { at: number; c: number; unit: number }[] = [];
  for (let at = from + step; at < to; at += step) all.forEach((us, c) => { const u = us.find((x) => x.from === at); if (u) steps.push({ at, c, unit: u.unit }); });
  const units = [all.map((us) => us.find((x) => x.from <= from && from < x.to)!.unit)];
  for (const s of steps) units.push(units[units.length - 1].map((u, c) => (c === s.c ? s.unit : u)));
  return { units, starts: units.map((_x, p) => p === 0 || p === steps.length || steps[p - 1].at < steps[p].at) };
}

/** Every constant of time of a program, in ms: durations, windows, timeouts, bounds and the lag, but not the units of its
 *  dates */
export function timeLiterals(service: RService, component: RComponent): number[] {
  const out: number[] = [service.time?.lag ?? 0];
  const type = (t: RType): void => {
    if (t.k === "time" && t.hi !== undefined) out.push(t.lo!, t.hi);
    if (t.k === "duration") out.push(...t.values);
    if (t.k === "map") t.fields.forEach((f) => type(f.type));
  };
  for (const p of service.ports) {
    for (const m of p.contract.messages.values()) m.fields.forEach((f) => type(f.type));
    for (const l of p.contract.timeouts?.values() ?? []) l.forEach((x) => out.push(x.d));
  }
  for (const { p } of service.properties) {
    if ("within" in p && p.within !== undefined) out.push(p.within);
    if ("scope" in p && p.scope?.k === "for") out.push(p.scope.d);
  }
  component.vars.forEach((v) => type(v.type));
  const walk = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    const o = x as { k?: unknown; v?: unknown };
    if (o.k === "dur" && typeof o.v === "number") out.push(o.v);
    Object.values(x).forEach(walk);
  };
  component.handlers.forEach((h) => walk(h.body));
  return out;
}
