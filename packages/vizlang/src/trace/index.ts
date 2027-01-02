// The trace checker (docs/design/item2-proof.md, section 3): whether the trace that a runtime wrote is a run of the model.
// Of each instance, a run that explains every entry is searched (./check.ts) and played against the trace (./witness.ts);
// the trace is accepted when that is so for all of them, from the first entry to the last. It is rejected at the
// first entry that no run explains. Where an entry records a breach of the assumptions, or the run ends at a violation, the
// entries before it are explained and no more is said (`stopped`). Where the search ends at its own limit, nothing is concluded.
import { Semantics, entryTimersOf } from "../run/step.js";
import { DslComponent, type ComponentImpl } from "../check/impl.js";
import type { RService, RComponent, Value } from "../lang/typecheck.js";
import type { Code } from "../codes/index.js";
import { Search, type Found } from "./check.js";
import { Player, Refused, type Played } from "./witness.js";
import { unlike, type Unlike } from "./says.js";
import { inModule, serviceToData } from "../gen/model.js";
import { readTrace, sha256, type Malformed, type ReadTrace, type TraceEntry, type TraceFile, type Unread } from "./form.js";

export { readTrace, type TraceFile } from "./form.js";
export type { RunStep } from "./witness.js";

/** What the checker may have open at once: configurations of one conversation, or ways to share the fault budgets */
export const DEFAULT_TRACE_LIMIT = 20_000;
/** the most instances of one kind that a report lists, and the most states that it shows of a rejection */
const LISTED = 10, SHOWN = 3;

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
/** An instance of which only the first entries are explained: from `entry` on the trace is outside the assumptions of the proof, or the run of the model has ended, at a violation.
 *  So it is also where `entry` is the last one. A step with a breach is compared with none, and a late answer ends the run before the step. A dead letter that breaks a property is compared, and its event and its state are the model's;
 *  but the run has no state after it that the rest of the entry, as what it takes off its queues, could be asked of */
export interface TraceStop { instance: string; entry: number; code: "trace.partly_checked"; why: "breach" | "dead_letter" | "late_response"; texts: string[]; /** the entries from that one on: none of them is explained as a whole */ unchecked: number }
/** What is not concluded, and why; without `instance`, of the whole trace */
export interface TraceOpen { instance?: string; entry?: number; code: Code; message: string }
export interface TraceReport {
  format: "viz-trace-check/1";
  result: "accepted" | "rejected" | "malformed" | "inconclusive";
  files: number; instances: number; entries: number;
  /** how many instances have a run that explains each of their entries */
  accepted: number;
  /** how many entries the instances in `stopped` have from there on; not there where none stopped */
  unchecked?: number;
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
  | { k: "accepted"; run: Played }
  /** `run` is of the entries before the one in `stop`, and of its dead letter */
  | { k: "stopped"; run: Played; stop: TraceStop }
  | { k: "rejected"; why: TraceRejection }
  | { k: "inconclusive"; why: TraceOpen };

/** Whether a store hands over each message to the port alone: those of a broker that may give one again (2.4, W6) */
export const alone = ({ broker }: RService) => (port: string): boolean => !!broker && Object.hasOwn(broker, port) && !!broker[port].redeliver;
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
  // (an assumption that broke before anything was done leaves nothing that the proof is about)
  if (!entries.length) return open(1, "trace.nothing_checked", "the instance has no entry: nothing was checked");
  if (entries[0].breach?.length) return open(1, "trace.nothing_checked", `the first entry of the instance records a breach of the assumptions of the proof, which is about what comes before one: nothing was checked. The breach: ${entries[0].breach.flatMap((b) => b.breach).join("; ")}`);
  const search = (entries: TraceEntry[], key: Value): Checked => {
    // the trace to come says where to look first; what that does not find is searched for without it, and where an opening may find less room later, without putting one off
    let r: Checked | undefined, early = false;
    for (const way of [{ guided: true }, { guided: false }, { guided: false, early: true as const }]) {
      if ("early" in way && !early) break;
      const on = (es: TraceEntry[]): { s: Search; f: Found } => { const s = new Search(make, es, { limit, ...way }); early = s.early; return { s, f: s.run(key) }; };
      // (that no run is of the entries up to one, those after it do not change: they are looked at only where there is one)
      const first = "early" in way && r?.k === "rejected" ? on(entries.slice(0, r.why.entry)) : null, { s, f } = first && first.f.k !== "explained" ? first : on(entries);
      if (f.k === "limit") { r = open(f.e + 1, "limit.trace_states", f.moves ? `the run of the trace up to this entry has more than ${limit} moves back of a timeline beyond one for each reading: give a larger limit` : `more than ${limit} configurations of one conversation, or ways to share the faults, explain the trace up to this entry: give a larger limit`); continue; }
      if (f.k === "rejected") { r = { k: "rejected", why: rejection(s, x, entries, f) }; continue; }
      try { const run = new Player({ service, component, impl }, entries, per, key).play(f, (port, k) => s.at(port, k)), stop = stopOf(x, entries, f); return stop ? { k: "stopped", run, stop } : { k: "accepted", run }; } catch (e) {
        if (!(e instanceof Refused)) throw e;
        r = open(Math.min(f.n + 1, entries.length), "trace.replay", `a run was found, and played again it is not one that the trace is of: ${e.message}. Please report it with the trace`);
      }
    }
    return r!;
  };
  const breach = entries.findIndex((e) => e.breach?.length);
  let first: Checked | undefined;
  for (const key of per ? keysOf(entries) : [null]) {
    const no = unlike(make(() => null), component, entries, breach < 0 ? entries.length : breach, key), r = no ? before(no, entries, (es) => search(es, key)) : search(entries, key);
    if (r.k !== "rejected") return r;
    first ??= r;
  }
  return first!;
}
/** An entry says something else than the rest of the trace, so no run explains it: what comes before it is searched, for an entry that none explains either, or for the end of the run.
 *  (The words of an entry are compared as a whole: those of a step that comes after the run's end in the same entry too) */
function before({ e, s, why }: Unlike, entries: TraceEntry[], search: (entries: TraceEntry[]) => Checked): Checked {
  const x = entries[e], r = e ? search(entries.slice(0, e)) : null;
  if (r && r.k !== "accepted") return r;
  const n = (x.steps?.length ?? 0) + (x.refusal?.steps.length ?? 0), { code, text, expected, found } = why;
  return { k: "rejected", why: { instance: x.x, entry: e + 1, commit: x.c, kind: x.kind, ...(n > 1 ? { step: s + 1 } : {}), code, message: text, ...(expected !== undefined ? { expected } : {}), ...(found !== undefined ? { found } : {}), ...(x.notes?.length ? { notes: x.notes } : {}) } };
}
/** What the key of the instance may be: that of its first state, or, where every step was refused, one that a message names or another */
function keysOf(entries: TraceEntry[]): Value[] {
  for (const e of entries) for (const s of e.steps ?? []) if (s.after && "ik" in s.after) return [s.after.ik as Value];
  const named = new Set<Value>();
  for (const e of entries) for (const s of e.refusal?.steps ?? []) for (const v of s.message?.values ?? []) if (typeof v === "string" && v[0] === "#") named.add(v);
  return [...named, "#"];
}
function stopOf(x: string, entries: TraceEntry[], { end }: Found & { k: "explained" }): TraceStop | null {
  return end ? { instance: x, entry: end.e + 1, code: "trace.partly_checked", why: end.why, texts: end.texts, unchecked: entries.length - end.e } : null;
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
  let entries = 0, accepted = 0, unchecked = 0;
  if (!t.instances.size) open.push({ code: "trace.nothing_checked", message: "the trace has no entry: nothing was checked" });
  for (const [x, es] of t.instances) {
    const no = t.unread.get(x), all = es.length + (no?.rest ?? 0);
    entries += all;
    // (what this version cannot read may come after an entry that no run explains)
    const r: Checked = no && !es.length ? unreadable(no) : checkInstance(service, component, x, es, o), c = no && r.k === "accepted" ? unreadable(no) : r;
    o.each?.(x, c);
    if (c.k === "rejected") rejected.push(c.why);
    else if (c.k === "inconclusive") open.push(c.why);
    else if (c.k === "stopped") { const n = all - c.stop.entry + 1; unchecked += n; stopped.push({ ...c.stop, unchecked: n }); }
    else accepted++;
  }
  return {
    format: "viz-trace-check/1", result: rejected.length ? "rejected" : open.length || stopped.length ? "inconclusive" : "accepted", files, instances: t.instances.size, entries, accepted, ...(unchecked ? { unchecked } : {}),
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
  const t = readTrace(files, alone(service));
  return t.k === "malformed" ? malformedReport(t, files.length) : checkRead(service, component, t, files.length, o);
}
