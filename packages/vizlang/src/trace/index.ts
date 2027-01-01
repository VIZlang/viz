// The trace checker (docs/design/item2-proof.md, section 3): whether the trace that a runtime wrote is a run of the model.
// Of each instance, a run that explains every entry is searched (./check.ts) and played against the trace (./witness.ts);
// the trace is accepted when that is so for all of them, up to the first breach that each records. It is rejected at the
// first entry that no run explains. Where the search ends at its own limit, nothing is concluded.
import { Semantics, entryTimersOf } from "../run/step.js";
import { DslComponent, type ComponentImpl } from "../check/impl.js";
import type { RService, RComponent, Value } from "../lang/typecheck.js";
import type { Code } from "../codes/index.js";
import { Search, type Found } from "./check.js";
import { Player, Refused, type Played } from "./witness.js";
import { inModule, serviceToData } from "../gen/model.js";
import { readTrace, sha256, type Malformed, type ReadTrace, type TraceEntry, type TraceFile, type Unread } from "./form.js";

export { readTrace, type TraceFile } from "./form.js";
export type { RunStep } from "./witness.js";

/** What the checker may have open at once: configurations of one conversation, or ways to share the fault budgets */
export const DEFAULT_TRACE_LIMIT = 20_000;
/** the most instances of one kind that a report lists, and the most states that it shows of a rejection */
const LISTED = 10, SHOWN = 3;
/** how many times an instance is searched, each with another of the queues that may have been full where a step was refused */
const TRIES = 32;

/** What the conversations may have been in before an entry that no run explains */
export interface TraceState { conversation: string; /** the state of the conversation for its peer, and the messages on their way each way */ peer: string; to_component: string[]; from_component: string[]; faults_used?: Record<string, number> }
export interface TraceRejection {
  instance: string; entry: number; commit: string; kind: string;
  /** the step of the entry, from 1, where the entry has more than one */
  step?: number;
  code: Code; message: string; expected?: unknown; found?: unknown;
  /** the last states that explain the trace up to there, and how many more there are */
  states?: TraceState[]; more_states?: number;
  /** what the runtime noted at this entry */
  notes?: string[];
}
/** An instance of which only the first entries are checked: what comes after is outside the assumptions of the proof, or outside the run */
export interface TraceStop { instance: string; entry: number; why: "breach" | "dead_letter" | "late_response"; texts: string[]; /** the entries from there on, which are not checked */ unchecked: number }
export interface TraceOpen { instance: string; entry: number; code: Code; message: string }
export interface TraceReport {
  format: "viz-trace-check/1";
  result: "accepted" | "rejected" | "malformed" | "inconclusive";
  files: number; instances: number; entries: number;
  /** how many instances have a run that explains them, up to where each is checked */
  accepted: number;
  malformed?: { rule: string; file?: string; line?: number; instance?: string; entry?: number; message: string };
  rejected?: TraceRejection[]; more_rejected?: number;
  inconclusive?: TraceOpen[]; more_inconclusive?: number;
  stopped?: TraceStop[]; more_stopped?: number;
  /** the files whose last line a crash cut: it was not read */
  cut?: string[];
  /** the files with no entries, since a crash came before their header was written */
  empty?: string[];
}
/** What was found of one instance */
export type Checked =
  | { k: "accepted"; run: Played; stop?: TraceStop }
  | { k: "rejected"; why: TraceRejection }
  | { k: "inconclusive"; why: TraceOpen };

export interface TraceOptions {
  limit?: number;
  /** called with each instance as it is checked */
  each?(instance: string, r: Checked): void;
}

/** Checks one instance: `entries` are those of its trace, in order. */
export function checkInstance(service: RService, component: RComponent, x: string, entries: TraceEntry[], o: TraceOptions = {}): Checked {
  const impl: ComponentImpl = new DslComponent(component, service), limit = o.limit ?? DEFAULT_TRACE_LIMIT;
  const clocks = component.clocks?.length ? component.clocks : undefined, per = component.per?.type;
  const make = (fresh: (type: string, n: number) => Value, quiet?: true) => new Semantics(quiet ? { ...service, properties: [], goals: [] } : service, impl, {
    ...(per ? { per } : {}), timers: component.timers, entryTimers: entryTimersOf(impl.variables()), ...(clocks ? { clocks, epoch: true } : {}), fresh, keepRecords: true,
  });
  const open = (entry: number, code: Code, message: string): Checked => ({ k: "inconclusive", why: { instance: x, entry, code, message } });
  let first: Checked | undefined;
  for (const key of per ? keysOf(entries) : [null]) {
    // the trace to come says where to look first; what that does not find is searched for without it
    let r: Checked | undefined;
    for (const guided of [true, false]) {
      let s = new Search(make, entries, { limit, guided }), f = s.run(key), last: Search | undefined = s, tries = 1;
      // where more than one full queue explains a refusal, each of them is followed until one explains the rest. Where none does, the trace is rejected at the last entry that one came to
      for (let queues = next(s); f.k === "rejected" && queues; queues = next(last)) {
        if (++tries > TRIES) { f = { k: "limit", e: f.e }; break; }
        last = new Search(make, entries, { limit, guided, queues });
        const g = last.run(key);
        if (g.k !== "rejected" || g.e > f.e) { s = last; f = g; }
      }
      if (f.k === "limit") { r = open(f.e + 1, "limit.trace_states", tries > TRIES ? `steps were refused because a queue was full, the entries do not say which, and more than ${TRIES} ways to choose them were tried` : `more than ${limit} configurations of one conversation, or ways to share the faults, explain the trace up to this entry: give a larger limit`); continue; }
      if (f.k === "rejected") { r = { k: "rejected", why: rejection(s, x, entries, f) }; continue; }
      try { return { k: "accepted", run: new Player({ service, component, impl }, entries, per, key).play(f, (port, k) => s.at(port, k)), ...stopOf(x, entries, f) }; } catch (e) {
        if (!(e instanceof Refused)) throw e;
        r = open(Math.min(f.n + 1, entries.length), "trace.replay", `a run was found, and played again it is not one that the trace is of: ${e.message}. Please report it with the trace`);
      }
    }
    if (r!.k === "inconclusive") return r!;
    first ??= r;
  }
  return first!;
}
/** The next choice of the full queues to follow after that of `s`, or none: in the order of a count, whose last place moves first */
function next(s: Search): number[] | undefined {
  const now = s.queues.map((_n, k) => s.o.queues?.[k] ?? 0);
  for (let k = now.length - 1; k >= 0; k--) if (now[k] + 1 < s.queues[k]) return [...now.slice(0, k), now[k] + 1];
  return undefined;
}
/** What the key of the instance may be: that of its first state, or, where every step was refused, one that a message names or another */
function keysOf(entries: TraceEntry[]): Value[] {
  for (const e of entries) for (const s of e.steps ?? []) if (s.after && "ik" in s.after) return [s.after.ik as Value];
  const named = new Set<Value>();
  for (const e of entries) for (const s of e.refusal?.steps ?? []) for (const v of s.message?.values ?? []) if (typeof v === "string" && v[0] === "#") named.add(v);
  return [...named, "#"];
}
function stopOf(x: string, entries: TraceEntry[], f: Found & { k: "explained" }): { stop?: TraceStop } {
  return f.end ? { stop: { instance: x, entry: f.end.e + 1, why: f.end.why, texts: f.end.texts, unchecked: entries.length - f.end.e } } : {};
}
function rejection(s: Search, x: string, entries: TraceEntry[], f: Found & { k: "rejected" }): TraceRejection {
  const e = entries[f.e], n = (e.steps?.length ?? 0) + (e.refusal?.steps.length ?? 0), all = f.last.flatMap(({ at, states }) => states.map((y) => s.shown(at, y)));
  return {
    instance: x, entry: f.e + 1, commit: e.c, kind: e.kind, ...(n > 1 && f.s < n ? { step: f.s + 1 } : {}), code: f.why.code, message: f.why.text,
    ...(f.why.expected !== undefined ? { expected: f.why.expected } : {}), ...(f.why.found !== undefined ? { found: f.why.found } : {}),
    ...(all.length ? { states: all.slice(0, SHOWN), ...(all.length > SHOWN ? { more_states: all.length - SHOWN } : {}) } : {}),
    ...(e.notes?.length ? { notes: e.notes } : {}),
  };
}
const list = <K extends string, T>(name: K, xs: T[]): Record<string, unknown> => (xs.length ? { [name]: xs.slice(0, LISTED), ...(xs.length > LISTED ? { [`more_${name}`]: xs.length - LISTED } : {}) } : {});

/** Checks a trace that was read: each instance on its own (the model's runs are of one instance). */
export function checkRead(service: RService, component: RComponent, t: ReadTrace, files: number, o: TraceOptions = {}): TraceReport {
  const rejected: TraceRejection[] = [], open: TraceOpen[] = [], stopped: TraceStop[] = [];
  let entries = 0, accepted = 0;
  for (const [x, es] of t.instances) {
    entries += es.length;
    const no = t.unread.get(x);
    // (what this version cannot read may come after an entry that no run explains)
    const r: Checked = no && no.v === 1 ? unreadable(no) : checkInstance(service, component, x, no ? es.slice(0, no.v - 1) : es, o), c = no && r.k === "accepted" && !r.stop ? unreadable(no) : r;
    o.each?.(x, c);
    if (c.k === "rejected") rejected.push(c.why);
    else if (c.k === "inconclusive") open.push(c.why);
    else { accepted++; if (c.stop) stopped.push({ ...c.stop, unchecked: es.length - c.stop.entry + 1 }); }
  }
  return {
    format: "viz-trace-check/1", result: rejected.length ? "rejected" : open.length ? "inconclusive" : "accepted", files, instances: t.instances.size, entries, accepted,
    ...list("rejected", rejected), ...list("inconclusive", open), ...list("stopped", stopped), ...(t.cut.length ? { cut: t.cut } : {}), ...(t.empty.length ? { empty: t.empty } : {}),
  } as TraceReport;
}
const unreadable = (u: Unread): Checked => ({ k: "inconclusive", why: { instance: u.x, entry: u.v, code: u.code, message: u.why } });
export const malformedReport = (m: Malformed, files: number): TraceReport => ({
  format: "viz-trace-check/1", result: "malformed", files, instances: 0, entries: 0, accepted: 0,
  malformed: { rule: m.rule, ...(m.file !== undefined ? { file: m.file } : {}), ...(m.line !== undefined ? { line: m.line } : {}), ...(m.x !== undefined ? { instance: m.x } : {}), ...(m.v !== undefined ? { entry: m.v } : {}), message: m.why },
});

/** Whether the header of the trace names another program than this, in words, or null: it has the hashes of the module that the runtime ran, as data (2.3) */
export function otherProgram(service: RService, component: RComponent, { header }: ReadTrace): string | null {
  if (!header) return null;
  const asData = (v: unknown): unknown => JSON.parse(JSON.stringify(v)), facts = { ...service, portByName: undefined as unknown as RService["portByName"] };
  const { name, vars, per, timers, clocks, lines } = component, list = <T>(k: string, xs: readonly T[] | undefined): Record<string, unknown> => (xs?.length ? { [k]: xs } : {});
  const mine = {
    name, variables: inModule(vars.map((v) => ({ name: v.name, type: v.type }))), ...(vars.some((v) => v.type.k === "map" || v.type.k === "set") ? { collections: "map" } : {}), ...(per ? { per: inModule(per) } : {}),
    ...list("timers", timers), ...list("clocks", clocks && inModule(clocks)), ...list("lines", lines?.map((l) => ({ name: l.name, R: l.R, N: l.N }))), ...(component.reads?.size ? { reads: {} } : {}),
  };
  const what = header.service !== sha256(asData(serviceToData(facts))) ? "service" : header.component !== sha256(asData(mine)) ? "component" : null;
  return what && `the trace was written by a runtime with another ${what} than this: give the files that its module was made from`;
}

/** Reads the files of a trace and checks it. */
export function checkTrace(service: RService, component: RComponent, files: TraceFile[], o: TraceOptions = {}): TraceReport {
  const t = readTrace(files);
  return t.k === "malformed" ? malformedReport(t, files.length) : checkRead(service, component, t, files.length, o);
}
