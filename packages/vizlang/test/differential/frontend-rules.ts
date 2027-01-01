// The rules of requests, reads and senders (item 9, docs/design/item9-proof.md, sections 2.2 and 2.4), written from
// the design and not from the step function. The two searches that run-timed.ts --frontend compares share that function,
// so a wrong rule in it is the same in both: the reference gives each action it lists and each step it takes to these
// rules (`rulesOf`). What they hold is the table of G9-1 in the design (`CELLS`; `BACKEND_CELLS`), and each cell of it is counted when a
// step or a state needs it. And the form in which the discrete states of the two are compared (`comparable`).
//
// Each rule is of one step: from the state before, whose monitors and conversations an earlier step was held to, and the
// action, it says whether the step is possible, its events, whether a request is refused, and what the whole state after
// must be: what no rule computes is listed by the kind of step that may change it (`CHANGES`), and is as it was in every
// other. So a wrong monitor, or an event with a wrong sender, is seen in the step that makes it, not when a verdict needs it.
// What a handler computes is the interpreter's, which the reference records (`recorded` in regions.ts): the handler that
// must run did, once, with the values of the message and of the state, and the step is what it returned. The first state,
// and in each state the checks on it and the bounds of time, are computed here too.
import type { RComponent, RService, RType, Value } from "../../src/lang/typecheck.js";
import type { Action, Conv, Ded, Event, Msg, State, StepResult } from "../../src/run/step.js";
import type { ComponentImpl, Send } from "../../src/check/impl.js";
import type { Inspect, Ran, Taken } from "./regions.js";
import { canon } from "./reference.js";

type Port = RService["ports"][number];
const requestPort = (p: Port) => p.provided && !!p.contract.requests;

// ---------------------------------------------------------------- the properties, read from the program's text
/** An event as a property writes it: the names it binds, and its sender, a value of the enum or a name */
interface Ref { port: string; key?: string; dir: string; msg: string; binds: string[]; from?: string }
/** The forms of a property, each with the events in it */
type Form =
  | { k: "never"; e: Ref } | { k: "at_most"; n: number; e: Ref } | { k: "at_most within"; n: number; e: Ref; d: number }
  | { k: "precedes" | "precedes each" | "first precedes each" | "precedes each within"; a: Ref; b: Ref; d?: number }
  | { k: "after never"; a: Ref; b: Ref } | { k: "respond" | "respond within"; a: Ref; b: Ref; or?: Ref[]; d?: number }
  | { k: "per at_most"; s: Ref; n: number; e: Ref } | { k: "after until"; s: Ref; t: Ref; e: Ref; n?: number } | { k: "after for"; s: Ref; d: number; e: Ref; n?: number }
  | { k: "always"; op: string; e: Ref; x?: string; bound?: number; cmp: string; max: number } | { k: "only if"; b: Ref; c: Ref };
interface Prop { name: string; each: boolean; form: Form; i: number; key: string | null; row: string | null }

const ref = (text: string): Ref => {
  const m = /^(\w+)(?:\[(\w+)\])?([?!@~])(\w+)(?:\(([^)]*)\))?(?: from (\w+))?$/.exec(text);
  if (!m) throw new Error(`frontend-rules: an event it does not read: ${text}`);
  return { port: m[1], ...(m[2] ? { key: m[2] } : {}), dir: m[3], msg: m[4], binds: m[5] ? m[5].split(",").map((x) => x.trim()) : [], ...(m[6] ? { from: m[6] } : {}) };
};
const E = String.raw`(\w+(?:\[\w+\])?[?!@~]\w+(?:\([^)]*\))?(?: from \w+)?)`;
const FORMS: [string, (m: string[]) => Form][] = [
  [`never ${E}`, (m) => ({ k: "never", e: ref(m[1]) })],
  [`at_most (\\d+) ${E}`, (m) => ({ k: "at_most", n: +m[1], e: ref(m[2]) })],
  [`at_most (\\d+) ${E} within (\\d+)ms`, (m) => ({ k: "at_most within", n: +m[1], e: ref(m[2]), d: +m[3] })],
  [`${E} precedes ${E}`, (m) => ({ k: "precedes", a: ref(m[1]), b: ref(m[2]) })],
  [`${E} precedes each ${E}`, (m) => ({ k: "precedes each", a: ref(m[1]), b: ref(m[2]) })],
  [`${E} precedes each ${E} within (\\d+)ms`, (m) => ({ k: "precedes each within", a: ref(m[1]), b: ref(m[2]), d: +m[3] })],
  [`first ${E} precedes each ${E}`, (m) => ({ k: "first precedes each", a: ref(m[1]), b: ref(m[2]) })],
  [`after ${E} never ${E}`, (m) => ({ k: "after never", a: ref(m[1]), b: ref(m[2]) })],
  [`after ${E} respond ${E}`, (m) => ({ k: "respond", a: ref(m[1]), b: ref(m[2]) })],
  [`after ${E} respond ${E} within (\\d+)ms`, (m) => ({ k: "respond within", a: ref(m[1]), b: ref(m[2]), d: +m[3] })],
  [`per ${E}: at_most (\\d+) ${E}`, (m) => ({ k: "per at_most", s: ref(m[1]), n: +m[2], e: ref(m[3]) })],
  [`after ${E} until ${E}: never ${E}`, (m) => ({ k: "after until", s: ref(m[1]), t: ref(m[2]), e: ref(m[3]) })],
  [`after ${E} for (\\d+)ms: never ${E}`, (m) => ({ k: "after for", s: ref(m[1]), d: +m[2], e: ref(m[3]) })],
  [`after ${E} until ${E}: at_most (\\d+) ${E}`, (m) => ({ k: "after until", s: ref(m[1]), t: ref(m[2]), n: +m[3], e: ref(m[4]) })],
  [`after ${E} for (\\d+)ms: at_most (\\d+) ${E}`, (m) => ({ k: "after for", s: ref(m[1]), d: +m[2], n: +m[3], e: ref(m[4]) })],
  [`always (\\w+)\\(${E}(?:: (\\w+))?\\)(?: bound (\\d+))? (<=|==) (\\d+)`, (m) => ({ k: "always", op: m[1], e: ref(m[2]), ...(m[3] ? { x: m[3] } : {}), ...(m[4] ? { bound: +m[4] } : {}), cmp: m[5], max: +m[6] })],
  [`${E} only if ${E}`, (m) => ({ k: "only if", b: ref(m[1]), c: ref(m[2]) })],
];
const RULES = FORMS.map(([re, make]) => [new RegExp(`^${re}$`), make] as const);
function formOf(text: string): Form {
  for (const [re, make] of RULES) { const m = re.exec(text); if (m) return make(m as unknown as string[]); }
  throw new Error(`frontend-rules: a property it does not read: ${text}`);
}
const refsOf = (f: Form): Ref[] => Object.values(f).flat().filter((x): x is Ref => typeof x === "object");
/** a sender written as a value of the enum; any other name binds */
const isValue = (name: string) => /^[A-Z]/.test(name);

/** What a program's text says: who may send each event, the properties (with the one each request clause makes, by the
 *  conversation unless the component is 'per' a key), and the goals */
function textOf(service: string, s: RService, per: boolean) {
  const allow = new Map<string, string[] | "any">();
  for (const [, ev, by] of (/allow \{(.*)\}/.exec(service)?.[1] ?? "").matchAll(/(\w+[?@]\w+) by (\w+(?: or \w+)*)/g)) allow.set(ev, by === "any" ? "any" : by.split(" or "));
  const props = [...service.matchAll(/^ *property (\w+): (for each \w+: )?(.*)$/gm)].map(([, name, each, body]): Prop => {
    const form = formOf(body), k = s.ports.find((p) => p.name === refsOf(form)[0].port)?.contract.key?.type as RType | undefined;
    const from = refsOf(form).filter((x) => x.from !== undefined), row = from.length ? `SN3 ${form.k}${from.some((x) => !isValue(x.from!)) ? " =" : ""}` : null;
    return { name, each: !!each, form, row, i: s.properties.findIndex((p) => p.name === name), key: each && k?.k === "opaque" ? k.name : null };
  });
  const goals = [...service.matchAll(/^ *goal \w+: reach (.*)$/gm)].map(([, e]) => ref(e));
  /** the ports whose contract has 'key fresh' (RR-K) */
  const once = new Set<string>();
  for (const p of s.ports.filter(requestPort)) {
    const body = new RegExp(`^contract ${p.contract.name} \\{$([\\s\\S]*?)^\\}`, "m").exec(service)?.[1] ?? "";
    if (/^ *key fresh \w+ *:/m.test(body)) once.add(p.name);
    const each = !!p.contract.key && !per, k = p.contract.key?.type as RType | undefined;
    for (const [, asked, replies, d, other] of body.matchAll(/^ *request (\w+) -> ([\w, ]+) within (\d+)ms else (\w+)$/gm)) {
      const ev = (dir: string, msg: string): Ref => ({ port: p.name, ...(each ? { key: "k" } : {}), dir, msg, binds: [] });
      const [b, ...or] = [...replies.split(",").map((x) => x.trim()), other].map((m) => ev("!", m)), name = `${p.name}.${asked}.answered`;
      props.push({ name, each, row: null, form: { k: "respond within", a: ev("?", asked), b, or, d: +d }, i: s.properties.findIndex((x) => x.name === name), key: each && k?.k === "opaque" ? k.name : null });
    }
  }
  props.sort((x, y) => x.i - y.i);
  // one that the patterns above do not meet is an error: each is at the start of its line
  const read = new Set(props.map((p) => p.name)), missed = s.properties.find((p) => !read.has(p.name));
  if (missed || goals.length !== s.goals.length) throw new Error(`frontend-rules: ${missed ? `the property ${missed.name}` : "a goal"} is not at the start of a line, and is not read`);
  const reads = new Set([...props.flatMap((p) => refsOf(p.form)), ...goals].filter((r) => r.dir === "@").map((r) => `${r.port}@${r.msg}`));
  return { allow, props, goals, reads, once };
}

// ---------------------------------------------------------------- the table
export const KINDS = ["plain", "plain beside a keyed port", "keyed", "per"] as const;
type Kind = (typeof KINDS)[number];
/** The forms that read a sender; "=" marks a form whose events bind the sender, and compare it */
export const SENDER_FORMS = ["never", "at_most", "at_most within", "precedes", "precedes each", "precedes each =", "precedes each within", "precedes each within =",
  "first precedes each", "first precedes each =", "after never", "respond", "respond within", "per at_most", "after until", "after for", "always", "only if", "goal"] as const;
const RULE_ROWS = ["rule 1: a first request", "rule 1: a next request", "RR-S: a reply", "RR-R: outside the window", "RR-R: once a loss is spent", "RR-R: a copy of a refused request", "a lost request",
  "SN2: a request", "SN2: a read", "SN2: an identity asks", "SN2: an identity reads", "SN3: identities compared", "a deadline passed: a property", "a deadline passed: a clause"];
/** Each cell of the table of G9-1: a rule, or a form of property for the two ways to read its sender wrongly (not at
 *  all, and as one that never matches), by a kind of port. `max` refuses on keyed ports only. */
export const CELLS: string[] = [
  ...RULE_ROWS.flatMap((r) => KINDS.map((k) => `${r} | ${k}`)), "RR-R: beyond max | keyed", "a key to watch | keyed",
  ...["keyed", "per"].map((k) => `RR-K: a used key opens nothing | ${k}`), "RR-K: a used key is forgotten | keyed",
  ...SENDER_FORMS.flatMap((f) => KINDS.flatMap((k) => [`SN3 ${f}: another sender | ${k}`, `SN3 ${f}: the sender | ${k}`])),
];

/** The same for a fault on a port of the component's own backend ('requires'), by whether it is an exchange: the programs
 *  written by hand reach these */
const BACKEND_ROWS = ["a call is lost", "an answer is lost", "a call is copied", "an answer is copied", "rule 3: a copy is discarded", "a copy of a lost message is the message", "rule 2: the provider takes a copy", "rule 2: the provider ignores a copy", "rule 2: a copy of an idempotent call is discarded"];
export const BACKEND_CELLS: string[] = BACKEND_ROWS.flatMap((r) => ["a plain backend", "an exchange"].map((k) => `${r} | ${k}`));
/** And for `key fresh`, a used key while a copy of a request of its conversation is in flight */
export const COPY_CELLS: string[] = ["keyed", "per"].map((k) => `RR-K: a used key opens nothing, with a copy in flight | ${k}`);
/** Those that the random programs reach too, whose backend is an exchange with no idempotent message */
export const BACKEND_RANDOM = BACKEND_CELLS.filter((c) => c.endsWith("an exchange") && !c.includes("idempotent"));

// ---------------------------------------------------------------- the monitors
/** What a property keeps: whether its A (or its scope) is open, a count or an amount, the values its A bound (its sender
 *  among them), and the instants it measures from, each the state's own or "new". `rest`: the places of those values, which
 *  keep the last ones when the property is not open, and are not read then */
interface Mon { on: boolean; n: number | null; v: Value[]; at: (number | "new")[]; rest: Value[] }
const TIMED = new Set(["at_most within", "precedes each within", "respond within", "after for"]);
/** the names an event binds, each with its value in an event (the sender is the last one); '_' is no name */
const bound = (r: Ref): { name: string; of: (e: Event) => Value }[] => [...r.binds.map((name, k) => ({ name, of: (e: Event) => e.values[k] })),
  ...(r.from !== undefined && !isValue(r.from) ? [{ name: r.from, of: (e: Event) => e.values[e.values.length - 1] }] : [])].filter((b) => b.name !== "_");
/** the values bound by the first event of a form that compares them with those of a later one */
const binding = (f: Form) => (f.k === "precedes each" || f.k === "precedes each within" || f.k === "first precedes each" || f.k === "respond" || f.k === "respond within" ? bound(f.a) : []);
const NOTHING: Value[] = [];
/** the monitor of property `p` as the state keeps it */
function kept(p: Prop, s: State): Mon {
  const m = s.mon[p.i], a = typeof m === "number" ? [m] : p.each ? m.slice(2) : m, k = p.form.k;
  const at = TIMED.has(k) ? s.tc![p.i].filter((x): x is number => x !== null) : [], rest = NOTHING, v = NOTHING;
  switch (k) {
    case "never": case "only if": case "at_most within": return { on: false, n: 0, v, at, rest };
    case "at_most": case "always": return { on: false, n: a[0] as number | null, v, at, rest };
    case "per at_most": return { on: false, n: a[1] as number, v, at, rest };
    case "precedes": case "after never": return { on: a[0] === 1, n: 0, v, at, rest };
    case "after until": case "after for": return { on: a[0] === 1, n: a[1] as number, v, at, rest };
    default: { const vs = a.length > 1 ? a.slice(1) : NOTHING; return { on: a[0] === 1, n: 0, v: a[0] === 1 ? vs : v, at, rest: vs }; }
  }
}
/** the monitor before any event */
const unmoved = (p: Prop): Mon => ({ on: false, n: p.form.k === "always" && (p.form.op === "first" || p.form.op === "last") ? null : 0, v: NOTHING, at: [], rest: binding(p.form).map(() => null) });
/** the monitor `m` of property `p` as a state writes it, all of it: `watched` is the key of a 'for each' (undefined when it
 *  watches none); and its instants, the empty places before them */
function written(p: Prop, m: Mon, watched: Value | undefined): { mon: number | Value[]; tc: (number | "new" | null)[] } {
  const on = m.on ? 1 : 0, f = p.form;
  const body = ((): number | Value[] => {
    switch (f.k) {
      case "never": case "only if": case "at_most within": return 0;
      case "at_most": return m.n!;
      case "always": return [m.n];
      case "per at_most": return [1, m.n];
      case "precedes": case "after never": return on;
      case "after until": case "after for": return [on, m.n];
      default: return [on, ...m.rest];
    }
  })();
  const empty = (f.k === "at_most within" ? f.n : TIMED.has(f.k) ? 1 : 0) - m.at.length;
  return { mon: p.each ? [watched === undefined ? 0 : 1, watched ?? null, ...(typeof body === "number" ? [body] : body)] : body, tc: empty ? [...Array.from({ length: empty }, () => null), ...m.at] : m.at };
}
/** how the sender of an event is read: as the design says, not at all, or as one no event has */
type Reading = "right" | "blind" | "deaf";
type Elapsed = (handle: number, ms: number) => boolean;

/** The monitor after the events of one step, and whether they break the property (at the last of them). `within`: whether
 *  at most so many ms passed since an instant of the state before. */
function after(p: Prop, before: Mon, events: Event[], watched: Value | undefined, within: Elapsed, how: Reading): { mon: Mon; bad: boolean; at: number } {
  const m: Mon = { ...before, at: [...before.at] }, f = p.form;
  const recent = (d: number) => m.at[0] === "new" || within(m.at[0], d);
  for (const [j, e] of events.entries()) {
    const is = (r: Ref, x = e): boolean => {
      if (r.port !== x.port || r.dir !== x.dir || r.msg !== x.msg) return false;
      if (r.key !== undefined && (watched === undefined || x.key !== watched)) return false;
      if (r.from === undefined || how === "blind") return true;
      return how === "right" && (!isValue(r.from) || r.from === x.values[x.values.length - 1]);
    };
    const broken = (() => {
      switch (f.k) {
        case "never": return is(f.e);
        case "at_most": return is(f.e) && ++m.n! > f.n;
        case "at_most within":
          if (!is(f.e)) return false;
          if (m.at.length === f.n) { if (recent(f.d)) return true; m.at.shift(); }
          m.at.push("new");
          return false;
        case "precedes": { const bad = is(f.b) && !m.on; if (is(f.a)) m.on = true; return bad; }
        case "after never": { const bad = is(f.b) && m.on; if (is(f.a)) m.on = true; return bad; }
        case "precedes each": case "first precedes each": case "precedes each within": case "respond": case "respond within": {
          const answer = f.k === "respond" || f.k === "respond within", first = f.k === "first precedes each";
          let bad = false;
          if (is(f.b) || ("or" in f && f.or!.some((x) => is(x)))) {
            if (!m.on) bad = !answer;
            else {
              const of = binding(f);
              for (const b of of.length ? bound(f.b) : []) { const k = of.findIndex((a) => a.name === b.name); if (k >= 0 && !(how === "blind" && b.name === f.b.from) && m.v[k] !== b.of(e)) bad = true; }
              if (f.k === "precedes each within" && !recent(f.d!)) bad = true;
              if (!first) { m.on = false; m.v = NOTHING; m.at = []; }
            }
          }
          if (is(f.a) && !(first && m.on)) {
            // an answer is owed from the oldest A without one, and an A counts from the latest
            if (TIMED.has(f.k) && !(answer && m.on)) m.at = ["new"];
            m.on = true;
            m.v = m.rest = binding(f).map((b) => b.of(e));
          }
          return bad;
        }
        case "per at_most": if (is(f.s)) m.n = 0; return is(f.e) && ++m.n! > f.n;
        case "after until": if (is(f.s)) { m.on = true; m.n = 0; } if (is(f.t)) m.on = false; return is(f.e) && m.on && (f.n === undefined || ++m.n! > f.n);
        case "after for":
          if (is(f.s)) { m.on = true; m.n = 0; m.at = ["new"]; }
          if (!is(f.e) || !m.on) return false;
          if (recent(f.d)) return f.n === undefined || ++m.n! > f.n;
          m.on = false; m.at = [];
          return false;
        case "always":
          if (is(f.e)) { const x = f.op === "count" ? 1 : e.values[f.e.binds.indexOf(f.x!)] as number; m.n = f.op === "last" ? x : f.op === "first" ? m.n ?? x : m.n! + x; }
          return m.n !== null && ((f.bound !== undefined && Math.abs(m.n) > f.bound) || (f.cmp === "==" ? m.n !== f.max : m.n > f.max));
        case "only if": {
          const cs = bound(f.c);
          return is(f.b) && !events.slice(0, j).some((x) => is(f.c, x) && bound(f.b).every((b) => { const c = cs.find((y) => y.name === b.name); return !c || (how === "blind" && b.name === f.b.from) || c.of(x) === b.of(e); }));
        }
      }
    })();
    if (broken) return { mon: m, bad: true, at: j };
  }
  return { mon: m, bad: false, at: -1 };
}
const show = (m: Mon) => JSON.stringify(m);
const sameMon = (x: Mon, y: Mon) => x.on === y.on && x.n === y.n && same(x.v, y.v) && same(x.at, y.at);

// ---------------------------------------------------------------- the conversations
type Side = Pick<Conv, "k" | "o" | "mv" | "ev" | "ci" | "co" | "last">;
/** The component's request is not in flight and no reply came: the peer waits for ever, since the request was lost */
const stranded = (c: Side) => c.mv !== c.ev && !c.ci.some((m) => !m.d && m.m === c.last?.m);

// (thousands of steps in each program: these compare without making a text or a function for each)
const same = (x: unknown, y: unknown): boolean => {
  if (x === y) return true;
  if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
  for (let k = 0; k < x.length; k++) if (!same(x[k], y[k])) return false;
  return true;
};
/** whether two parts of a state are equal, every field of them, so that a field with no rule is seen */
const equal = (x: unknown, y: unknown): boolean => {
  if (x === y) return true;
  if (!x || !y || typeof x !== "object" || typeof y !== "object" || Array.isArray(x) !== Array.isArray(y)) return false;
  const a = x as Record<string, unknown>, b = y as Record<string, unknown>;
  if (Array.isArray(x) && x.length !== (y as unknown[]).length) return false;
  for (const k in a) if (!equal(a[k], b[k])) return false;
  for (const k in b) if (!(k in a) && b[k] !== undefined) return false;
  return true;
};
const sameEvent = (x: Event, y: Event) => x.port === y.port && x.dir === y.dir && x.msg === y.msg && x.key === y.key && same(x.values, y.values);
const showSides = (cs: Side[]) => cs.map((c) => JSON.stringify(c)).join(" ");
const over = (p: Port, st: string) => !p.contract.trans.get(st)!.size;
const copy = (m: Msg): Msg => ({ m: m.m, a: m.a, id: m.id, d: 1 });
const showEvent = (e: Event) => `${e.port}${e.key === undefined ? "" : `[${e.key}]`}${e.dir}${e.msg}(${e.values.join(", ")})`;
const showEvents = (es: Event[]) => es.map(showEvent).join(", ") || "no event";
/** The kinds of step: a read; the peer sends; a fault; a message is taken from the queue and no handler runs (refused,
 *  rejected, answered from its record); the peer takes one; a handler runs, for a message or a timer; time passes */
type StepKind = "read" | "send" | "fault" | "turned away" | "taken by the peer" | "handled" | "time";
/** Each field of a state, with the kinds of step that may change it, in a way that no rule here computes: in every other
 *  step it is as it was. "computed": a rule says its value after each step. A field of `State` that is not here does not
 *  compile, and fails at the first step. */
const CHANGES: Record<keyof State, "computed" | readonly StepKind[]> = {
  mv: "computed", ev: "computed", ci: "computed", co: "computed", last: "computed", cv: "computed", dd: "computed", uk: "computed", fb: "computed",
  mon: "computed", tc: "computed", goal: "computed", v: "computed", tm: "computed",
  // a program with a pure external, with dates or with timelines is not one the rules read; what was forgotten is noted
  // only in the replay of a counterexample
  now: ["time"], ik: [], px: [], dk: [], tl: [], fg: [], wk: [], wl: [],
};
const FIELDS = Object.entries(CHANGES).filter((x): x is [keyof State, readonly StepKind[]] => x[1] !== "computed");
const kindOfStep = (a: Action, outcome: string | undefined): StepKind =>
  a.type === "read" ? "read" : a.type === "env_send" ? "send" : a.type === "lose" || a.type === "dup" || a.type === "resend" ? "fault" : a.type === "env_receive" ? "taken by the peer"
    : a.type === "timer" || (a.type === "deliver" && outcome === "received") ? "handled" : a.type === "deliver" ? "turned away" : "time";

const NONE: Map<string, Value> = new Map();
/** whether a value is anywhere in a state */
const holds = (x: unknown, v: Value): boolean => { if (x === v) return true; if (x && typeof x === "object") for (const y of Object.values(x)) if (holds(y, v)) return true; return false; };
/** the fields of a runtime error: its text, its place when it is known, its code and the values of its text */
const ERROR = ["message", "where?", "code", "values?"];
/** The rest of a runtime error is what the interpreter's error says: its text (after `before`), its place, its code and the
 *  values of its text; where it has none, the result has none */
const sayAs = (r: object, e: unknown, before = ""): string => {
  const x = e as { message: string; where?: string; coded?: { code?: string; values?: unknown } }, got = r as Record<string, unknown>;
  for (const [f, want] of Object.entries({ message: before + x.message, where: x.where, code: x.coded?.code, values: x.coded?.values })) if (!equal(got[f], want)) return `an error has the ${f} ${JSON.stringify(got[f])}, and what failed says ${JSON.stringify(want)}`;
  return "";
};
/** the fields of an event that no event has */
const odd = (e: Event): string => { const f = Object.entries(e).find(([k, x]) => x !== undefined && !["port", "dir", "msg", "values", "key"].includes(k)); return f ? `the event ${showEvent(e)} has the field ${f[0]}, and the design has none` : ""; };
/** whether a result of the step function has these fields and no other ('?': one that may be absent) */
const only = (r: object, fields: string[]): string => {
  const has = Object.entries(r).flatMap(([k, x]) => (x === undefined ? [] : [k]));
  const more = has.find((k) => !fields.includes(k) && !fields.includes(`${k}?`)), less = fields.find((k) => !k.endsWith("?") && !has.includes(k));
  const what = "kind" in r ? r.kind : (r as { k: string }).k;
  return more ? `a result ${what} has the field ${more}, and the design has none: ${JSON.stringify((r as Record<string, unknown>)[more])}` : less ? `a result ${what} has no field ${less}` : "";
};

/** the identities in a state, of messages and of records (a variable of the component may be named `id` too) */
const idsIn = (s: State): Set<number> => {
  const out = new Set<number>();
  const walk = (x: unknown) => { if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) if (k === "id") out.add(y as number); else walk(y); };
  walk([s.ci, s.co, s.last, s.cv, s.dd]);
  return out;
};

/** The step the design has for an action: its events in their order; at which of them, or after them, it stops, and why (a
 *  property is judged on its own); the conversations after it, before the final ones end; and what the handler returned */
interface Plan { events: Event[]; stop?: string; attempted?: Event; sides: (Side[] | null)[]; ran?: Ran }

/** The rules for one program: `listed` takes the actions the step function offers in a state, `stepped` a step of it from
 *  `s`, `checked` what it says of a state alone, `bounds` the bounds it gives to the time that passes there, and `overdue`
 *  the properties it says have an answer owed beyond its bound. Each returns what is wrong, or "". `first` is the first
 *  state, held here (an error); `domain` gives the values the client may choose for a field, the ones the step function was
 *  given; `component` its timers and handlers, and `impl` its interpreter; `reached` gets the cells of the table that this
 *  program needs. */
export function rulesOf(text: string, service: RService, first: State, domain: (t: RType) => Value[], component: RComponent, impl: Pick<ComponentImpl, "init" | "read">, reached: Set<string> = new Set()): ReturnType<Inspect> {
  for (const p of service.ports) if (!requestPort(p) && (p.provided || p.dedup || p.max !== undefined || p.contract.timeouts?.size) || p.contract.orderNone) throw new Error(`frontend-rules: the port ${p.name} is not one it reads`);
  for (const f of service.faults.list) if (f.kind !== "loss" && f.kind !== "dup") throw new Error(`frontend-rules: a fault it does not read: ${f.kind} on ${f.ports.join(", ")}`);
  const other = service.externals.size ? "an external" : component.clocks?.length ? "a clock of dates" : component.lines?.length ? "a timeline" : component.vars.some((v) => v.type.k === "map" || v.type.k === "set") ? "a collection" : "";
  if (other) throw new Error(`frontend-rules: a program with ${other} is not one it reads`);
  const perKey = !!component.per;
  const { allow, props, goals, reads, once } = textOf(text, service, perKey);
  /** the values an event of the client may have, its sender one that 'allow' lists (SN2) */
  const choices = new Map<string, string[]>();
  const choicesOf = (p: Port, ev: string): string[] => {
    const known = choices.get(p.name + ev);
    if (known) return known;
    const by = allow.get(p.name + ev) ?? [], name = ev.slice(1);
    const own = ev[0] === "@" ? p.contract.reads!.find((r) => r.name === name)!.params : p.contract.messages.get(name)!.fields.slice(0, p.from ? -1 : undefined);
    const lists = [...own.map((f) => domain(f.type)), ...(p.from ? [by === "any" ? domain(p.from.type) : by] : [])];
    const all = lists.reduce<Value[][]>((xs, l) => xs.flatMap((x) => l.map((v) => [...x, v])), [[]]).map((x) => JSON.stringify(x)).sort();
    choices.set(p.name + ev, all);
    return all;
  };
  /** whether a port keeps its conversations apart: one by key, by instance or by exchange */
  const apart = service.ports.map((p) => p.max !== undefined || !!p.contract.key || !!p.contract.exchange);
  const kindOf = (p: Port): Kind => (p.max !== undefined ? "keyed" : perKey && p.contract.key ? "per" : apart.includes(true) ? "plain beside a keyed port" : "plain");
  /** the directions of the peer's messages and of the component's */
  const sent = (p: Port) => (p.provided ? "?" : "!"), back = (p: Port) => (p.provided ? "!" : "?");
  /** RR-K: whether the key `k` of port `i` was used by a conversation that closed */
  const used = (s: State, i: number, k: Value): boolean => once.has(service.ports[i].name) && s.uk![i].includes(k);
  const conversations = (s: State, i: number): Side[] => {
    return apart[i] ? s.cv![i] : [{ k: null, o: 0, mv: s.mv[i], ev: s.ev[i], ci: s.ci[i], co: s.co[i], last: s.last[i] }];
  };
  /** the key of a conversation in the actions: the instance of a 'per' component is not written */
  const keyIn = (p: Port, k: Value): string => JSON.stringify(kindOf(p) === "per" ? null : k ?? null);
  const cell = (row: string, p: Port) => reached.add(`${row} | ${p.provided ? kindOf(p) : p.contract.exchange ? "an exchange" : "a plain backend"}`);
  const main = service.ports.find(requestPort)!;
  const timed = (p: Port, m: string) => p.contract.messages.get(m)!.fields.some((f) => f.type.k === "time");
  /** The step `a` from `s` on the port that has it: the request or the read it takes as the event it must be (the instants
   *  and the read's value are null here), and for a delivery what must happen to the request (rules 3 to 5, RR-R) */
  const due = (s: State, a: Action): { head: Event | null; outcome?: string; never?: string } => {
    const i = service.ports.findIndex((p) => "port" in a && p.name === a.port), p = service.ports[i];
    if (!p) return { head: null };
    if (a.type === "read") {
      const n = p.contract.reads!.find((x) => x.name === a.read)!.params.length;
      return { head: { port: p.name, dir: "@", msg: a.read, values: [...a.values.slice(0, n), null, ...a.values.slice(n)] } };
    }
    if (a.type === "env_receive") {
      const c = conversations(s, i).find((x) => keyIn(p, x.k) === keyIn(p, a.key ?? null))!;
      const m = c.co[a.index ?? 0];
      // rule 2: the provider processes an idempotent message once
      if (m.d && !p.provided && p.contract.idempotent.has(m.m)) return { head: null, outcome: "discarded" };
      return { head: null, outcome: p.contract.trans.get(c.ev)!.has(`${back(p)}${m.m}`) ? "received" : "ignored" };
    }
    if (a.type !== "deliver") return { head: null };
    const cs = conversations(s, i), c = cs.find((x) => keyIn(p, x.k) === keyIn(p, a.key ?? null))!, m = c.ci[a.index ?? 0];
    const key = kindOf(p) === "keyed" ? { key: c.k } : {};
    if (requestPort(p) && s.dd!.some((d) => d.p === i && d.k === c.k && d.id === m.id)) return { head: null, outcome: "replayed" };
    // rule 3: the runtime discards a copy of an answer
    if (m.d && !p.provided) return { head: null, outcome: "discarded" };
    // an instant outside its window; and a message the component's state does not take, which no request is (11.1)
    if (a.late) return { head: null, outcome: "rejected" };
    if (!p.contract.trans.get(c.mv)!.has(`${sent(p)}${m.m}`)) return { head: null, outcome: "rejected", ...(requestPort(p) ? { never: `${p.name}?${m.m} arrives in the state ${c.mv}, which does not take it` } : {}) };
    if (kindOf(p) === "keyed" && c.o === 0 && cs.filter((x) => x.o === 1).length >= p.max!) return { head: { port: p.name, dir: "~", msg: "Refused", values: [], ...key }, outcome: "refused" };
    return { head: { port: p.name, dir: "?", msg: m.m, values: m.a, ...key }, outcome: "received" };
  };
  /** The event a step takes, with what the state before does not say: each instant of a message is one of its whole window,
   *  chosen in this step, and a read has the value the component's read gave for its arguments */
  const taking = (s: State, a: Action, head: Event, events: Event[], windows: Taken["windows"], ran: Ran[]): Event | string => {
    if (head.dir === "~") return head;
    const p = service.ports.find((x) => x.name === head.port)!, got = events[0]?.values ?? [];
    if (head.dir === "@") {
      const n = p.contract.reads!.find((x) => x.name === head.msg)!.params.length, r = ran[0];
      if (ran.length !== 1 || r.what !== "read" || r.name !== head.msg || !same(r.args, head.values.slice(0, n)) || r.inst !== s.ik || !equal(r.vars, s.v)) return `the read ${showEvent(head)} is not evaluated once, on the state and with its arguments`;
      return { ...head, values: head.values.map((v, k) => (k === n ? (r.value as Value) : v)) };
    }
    const at = p.contract.messages.get(head.msg)!.fields.flatMap((f, k) => (f.type.k === "time" ? [{ k, lo: f.type.lo!, hi: f.type.hi! }] : []));
    if (windows && !same(windows.map((w) => [w.lo, w.hi]), at.map((x) => [x.lo, x.hi]))) return `the instants of ${showEvent(head)} are chosen in ${JSON.stringify(windows.map((w) => [w.lo, w.hi]))}, and the windows are ${JSON.stringify(at.map((x) => [x.lo, x.hi]))}`;
    return at.length ? { ...head, values: head.values.map((v, k) => { const j = at.findIndex((x) => x.k === k); return j < 0 ? v : windows ? windows[j].h : got[k]; }) } : head;
  };
  const find = (p: Port, cs: Side[], key: Value | undefined) => { const k = keyIn(p, key ?? null); return cs.find((c) => keyIn(p, c.k) === k); };
  const opened = (s: State, p: Port, key: Value | undefined, o: 0 | 1): Side => ({ k: kindOf(p) === "per" ? s.ik! : key ?? null, o, mv: p.contract.initial, ev: p.contract.initial, ci: [], co: [], last: null });
  const own = (cs: Side[]): Side[] => cs.map((c) => ({ ...c, ci: [...c.ci], co: [...c.co] }));
  /** The conversations of port `i` after its own part of a step: moved by the contract for the peer's message, and for its
   *  delivery (or its refusal: RR-R, unless the step `stops` at that event). `id`: the identity of a new request, or of a
   *  backend's message that is copied. */
  const moved = (s: State, i: number, a: Extract<Action, { port: string }>, outcome: string | undefined, id: number | undefined, stops: boolean): Side[] => {
    const p = service.ports[i], { trans } = p.contract, requests = requestPort(p), cs = own(conversations(s, i));
    let c = find(p, cs, a.key)!;
    if (!c) cs.push((c = opened(s, p, a.key, 0)));
    if (a.type === "env_send") {
      const m: Msg = { m: a.msg, a: a.values, ...(requests ? { id } : {}) };
      if (p.provided) c.last = m;
      c.ci.push(m);
      c.ev = trans.get(c.ev)!.get(`${sent(p)}${a.msg}`)!;
    }
    if (a.type === "lose" || a.type === "dup") {
      const q = a.queue === "to_component" ? c.ci : c.co, m = q[a.index];
      if (a.type === "dup") {
        // a message of a backend has an identity once it is copied
        if (!p.provided) q[a.index] = { ...m, id };
        q.push(copy(q[a.index]));
      } else {
        q.splice(a.index, 1);
        // the first copy of a message of a backend that is lost is the message now
        const k = p.provided || m.d || m.id === undefined ? -1 : q.findIndex((x) => x.d && x.id === m.id);
        if (k >= 0) { const { d: _, ...now } = q[k]; q[k] = now; }
      }
    }
    if (a.type === "resend") c.ci.push(copy(c.last!));
    if (a.type === "env_receive") { const [m] = c.co.splice(a.index ?? 0, 1); if (outcome !== "discarded") c.ev = trans.get(c.ev)!.get(`${back(p)}${m.m}`) ?? c.ev; }
    if (a.type === "deliver") {
      const [m] = c.ci.splice(a.index ?? 0, 1);
      if (outcome === "received") { c.o = apart[i] ? 1 : 0; c.mv = trans.get(c.mv)!.get(`${sent(p)}${m.m}`)!; }
      if (requests && (outcome === "rejected" || outcome === "refused") && !stops) c.ev = c.mv;
    }
    return cs;
  };
  /** One send of a handler: its event, and why the step stops there, if it does: the contract does not have it in the
   *  component's state, it opens one conversation too many, or the queue is full. Both sides of a request port move at once
   *  (RR-S), and on another port the message joins the queue. */
  const sends = (s: State, plan: Plan, snd: Send): string => {
    const i = service.ports.findIndex((p) => p.name === snd.port), p = service.ports[i], kind = kindOf(p), { trans, initial } = p.contract;
    const key = kind === "keyed" ? snd.key ?? null : undefined, e: Event = { port: p.name, dir: "!", msg: snd.msg, values: snd.args, ...(key === undefined ? {} : { key }) };
    const cs = (plan.sides[i] ??= own(conversations(s, i)));
    let c = find(p, cs, key);
    const to = trans.get(c?.mv ?? initial)!.get(`${back(p)}${snd.msg}`), full = !!c && c.co.filter((m) => !m.d).length >= p.contract.queue;
    const why = !to ? "send_outside_protocol" : apart[i] && !c?.o && cs.filter((x) => x.o === 1).length >= (kind === "keyed" ? p.max! : 1) ? "too_many_conversations" : !requestPort(p) && full ? "queue_full" : "";
    // the component's side has moved, and begun its conversation, when the queue is found full (docs/spec.md, rule 5.4)
    if (why === "queue_full") { c!.mv = to!; if (apart[i]) c!.o = 1; }
    if (why) { plan.attempted = e; return why; }
    if (!c) cs.push((c = opened(s, p, key, 1)));
    if (requestPort(p) && c.ev !== c.mv) return `the peer is in ${c.ev}, and the component replies in ${c.mv}`;
    c.mv = to!;
    if (apart[i]) c.o = 1;
    if (requestPort(p)) c.ev = to!; else c.co.push({ m: snd.msg, a: snd.args });
    plan.events.push(e);
    return "";
  };
  /** What the step must be, or its part up to the event `most`. A message with no handler stops it. Its handler, or the
   *  timer's, runs once, on the variables of the state and with the values of the message; and its sends follow in their
   *  order. */
  const planOf = (s: State, a: Action, head: Event | null, outcome: string | undefined, id: number | undefined, ran: Ran[], most = Infinity): Plan | string => {
    const plan: Plan = { events: head ? [head] : [], sides: service.ports.map((p, i) => ("port" in a && a.port === p.name && a.type !== "read" ? moved(s, i, a, outcome, id, most < Infinity) : null)) };
    if (kindOfStep(a, outcome) !== "handled") { if (a.type !== "read" && ran.length) return `${a.type}${outcome ? ` (${outcome})` : ""} runs a handler`; return plan; }
    const name = head ? `${head.port}?${head.msg}` : `${(a as { timer: string }).timer}?`;
    if (!component.handlers.has(name)) { plan.stop = "missing_handler"; return ran.length ? `the handler of ${name} runs, and there is none` : plan; }
    if (!ran.length) { plan.stop = "no handler"; return plan; }
    const r = (plan.ran = ran[0]), p = head && service.ports.find((x) => x.name === head.port)!;
    if (r.fresh) throw new Error("frontend-rules: a handler that makes a new value is not one it reads");
    const key = !p || p.contract.exchange || !apart[service.ports.indexOf(p)] ? undefined : kindOf(p) === "per" ? s.ik : head!.key;
    if (ran.length !== 1 || r.what !== "run" || `${r.name}?${r.msg}` !== name || !same(r.args, head?.values ?? []) || r.key !== key || r.inst !== s.ik || !equal(r.vars, s.v)) return `the handler of ${name} does not run once, on the state and with the values of its message (${JSON.stringify(ran)})`;
    if (!r.out) { plan.stop = "runtime_error"; return plan; }
    for (const snd of r.out.sends) { if (plan.events.length >= most) break; const why = sends(s, plan, snd); if (why) { plan.stop = why; break; } }
    return plan;
  };
  /** The timers after a step: as they were, but for the one that fires, and then as each statement of the handler says: armed
   *  for an instant from this step's, a deadline already past being now, or not armed */
  const timersAre = (s: State, a: Action, ran: Ran | undefined): (number | null | { after: number })[] => {
    const tm: (number | null | { after: number })[] = [...(s.tm ?? [])];
    if (a.type === "timer") tm[component.timers.indexOf(a.timer)] = null;
    for (const op of ran?.out?.timers ?? []) {
      if ("date" in op || ("at" in op && op.at.base !== "now")) throw new Error("frontend-rules: a timer at a stored instant or a date is not one it reads");
      tm[component.timers.indexOf(op.timer)] = "at" in op ? { after: Math.max(op.at.off, 0) } : null;
    }
    return tm;
  };
  /** The same at the end of the step: a final state ends the conversation of its side, and one with no side is forgotten */
  const ended = (i: number, cs: Side[], closed: Value[] = []): Side[] => {
    if (!apart[i]) return cs;
    const p = service.ports[i], { initial } = p.contract;
    for (const c of cs) {
      if (c.o === 1 && over(p, c.mv)) { c.o = 0; c.mv = initial; closed.push(c.k); }
      if (over(p, c.ev)) c.ev = initial;
    }
    return cs.filter((c) => c.o === 1 || c.ci.length || c.co.length);
  };
  /** The keys a step may start to watch, in order: each property for each key asks once for each value of its key's type
   *  that the client's event brings into the state, until it watches one (docs/spec.md, "for each"). */
  const watching = (s: State, a: Action, asked: NonNullable<Taken["watch"]>): Map<string, Value> | string => {
    if (!props.some((p) => p.each)) return asked.length ? `${asked[0].property} is not for each key` : NONE;
    const on = new Map<string, Value>();
    for (const p of props) if (p.each && (s.mon[p.i] as Value[])[0] === 1) on.set(p.name, (s.mon[p.i] as Value[])[1]);
    const each = props.filter((p) => p.each);
    let j = 0;
    if (each.length && (a.type === "env_send" || a.type === "read")) {
      const p = service.ports.find((x) => x.name === a.port)!, brought: [Value, RType][] = [];
      if (a.type === "env_send" && a.key !== undefined) brought.push([a.key, p.contract.key!.type]);
      const types = a.type === "read" ? [...p.contract.reads!.find((x) => x.name === a.read)!.params.map((f) => f.type), ...(p.from ? [p.from.type] : [])] : p.contract.messages.get(a.msg)!.fields.map((f) => f.type);
      types.forEach((t, k) => brought.push([a.values[k], t]));
      const met = new Set<Value>();
      for (const [v, t] of brought) {
        if (t.k !== "opaque" || met.has(v) || holds(s, v)) continue;
        met.add(v);
        for (const q of each) {
          if (q.key !== t.name || on.has(q.name)) continue;
          const c = asked[j++];
          if (c?.property !== q.name || c.value !== v) return `${q.name} is not offered to watch ${v}, which ${a.type} brings`;
          cell("a key to watch", p);
          if (c.on) on.set(q.name, v);
        }
      }
    }
    return j === asked.length ? on : `${asked[j].property} is offered to watch ${asked[j].value}, which ${a.type} does not bring`;
  };
  /** an action that is no choice of the client: its port, its conversation, its message or timer */
  const nameOf = (a: Action): string => `${a.type} ${a.port ?? ""} ${JSON.stringify(a.key ?? null)} ${"timer" in a ? a.timer : "queue" in a ? `${a.queue} ${a.index}` : "msg" in a ? `${a.msg} ${JSON.stringify(a.type === "env_send" ? a.values : null)}` : "index" in a ? a.index ?? 0 : 0}${a.late ? " late" : ""}`;
  const left = (s: State, kind: string, p: Port) => service.faults.list.findIndex((f, x) => f.kind === kind && f.ports.includes(p.name) && s.fb[x] !== 0);
  /** Every action that is possible in a state, but the client's requests and reads: the oldest message of each queue is
   *  taken, one with an instant also outside its window (but a copy of a backend's answer, which is discarded and never
   *  looked at, rule 3); each fault left, on each message; each armed timer; and what the
   *  peer of another port may send */
  let seen: State | null = null, can: Set<string> = new Set();
  const possible = (s: State): Set<string> => {
    if (seen === s) return can;
    const out = (can = new Set<string>());
    seen = s;
    for (const [i, p] of service.ports.entries()) {
      const cs = conversations(s, i), loss = left(s, "loss", p) >= 0, dup = left(s, "dup", p) >= 0;
      for (const c of cs) {
        const at = `${p.name} ${keyIn(p, c.k)}`;
        if (c.co.length) out.add(`env_receive ${at} 0`);
        if (c.ci.length) { out.add(`deliver ${at} 0`); if (timed(p, c.ci[0].m) && !(c.ci[0].d && !p.provided)) out.add(`deliver ${at} 0 late`); }
        for (const [name, q] of [["to_component", c.ci], ["from_component", c.co]] as const) q.forEach((m, k) => { if (loss) out.add(`lose ${at} ${name} ${k}`); if (dup && !m.d) out.add(`dup ${at} ${name} ${k}`); });
        if (dup && c.last) out.add(`resend ${at} 0`);
      }
      if (!requestPort(p)) for (const c of cs.length ? cs : [{ k: null, ev: p.contract.initial, ci: [] as Msg[] }]) {
        if (c.ci.filter((m) => !m.d).length < p.contract.queue) for (const e of p.contract.trans.get(c.ev)!.keys()) if (e[0] === sent(p)) for (const v of choicesOf(p, e)) out.add(`env_send ${p.name} ${keyIn(p, c.k)} ${e.slice(1)} ${v}`);
      }
    }
    component.timers.forEach((t, k) => { if (s.tm![k] !== null) out.add(`timer  null ${t}`); });
    return out;
  };
  /** the first read, in their order, that has no value in a state for some arguments, and whether it has one for `args`:
   *  an argument of an opaque type is each value that the variables have or an earlier argument is, and one new */
  const failing = new Map<string, string | null>();
  /** the error of a read in a state; null: it has a value */
  const errorOf = (s: State, name: string, args: Value[]): { e: unknown } | null => { try { impl.read!(s.v, name, args, s.ik); return null; } catch (e) { return { e }; } };
  const valueless = (s: State, name: string, args: Value[]): boolean => !!errorOf(s, name, args);
  const noValue = (s: State): string | null => {
    if (!component.reads?.size) return null;
    const at = JSON.stringify([s.v, s.ik]), known = failing.get(at);
    if (known !== undefined) return known;
    const mine = [...new Set(JSON.stringify([s.v, s.ik ?? null]).match(/#\d+/g) ?? [])];
    const some = (name: string, types: RType[], args: Value[]): boolean => {
      if (args.length === types.length) return valueless(s, name, args);
      const t = types[args.length], had = [...new Set([...mine, ...args.filter((x): x is string => typeof x === "string" && x.startsWith("#"))])];
      return (t.k === "opaque" ? [...had, `#${1 + Math.max(0, ...had.map((x) => +x.slice(1)))}`] : domain(t)).some((v) => some(name, types, [...args, v]));
    };
    const found = [...component.reads.values()].find((r) => some(r.name, r.params.map((x) => x.type), []))?.name ?? null;
    failing.set(at, found);
    return found;
  };
  // ---- the first state: every side in its first state, nothing in flight, every fault left, and no event seen
  {
    const none = service.ports.map((): Msg[] => []), at = service.ports.map((p) => p.contract.initial), mons = props.map((p) => written(p, unmoved(p), undefined));
    const want: State = {
      v: impl.init(), mv: at, ev: at, ci: none, co: none, last: at.map(() => null), fb: service.faults.list.map((f) => (f.n === "any" ? -1 : f.n)), mon: mons.map((m) => m.mon), goal: goals.map(() => 0),
      ...(apart.includes(true) ? { cv: at.map(() => []) } : {}), ...(perKey ? { ik: "#1" } : {}), ...(service.ports.some((p) => p.dedup) ? { dd: [] } : {}), ...(once.size ? { uk: at.map(() => []) } : {}),
      ...(service.time ? { now: 0, tm: component.timers.map(() => null), tc: mons.map((m) => m.tc as null[]) } : {}),
    };
    if (!equal(want, first)) throw new Error(`a rule of the design is broken: the first state is ${JSON.stringify(first)}, and the design says ${JSON.stringify(want)}`);
  }
  return {
    named(types) {
      const of = (r: Ref, name: string): RType => {
        const p = service.ports.find((x) => x.name === r.port)!, k = r.binds.indexOf(name);
        if (k < 0) return p.from!.type;
        if (r.dir !== "@") return p.contract.messages.get(r.msg)!.fields[k].type;
        const rd = p.contract.reads!.find((x) => x.name === r.msg)!;
        return [...rd.params.map((x) => x.type), rd.type][k];
      };
      const want = props.flatMap((p) => [...(p.each ? [service.ports.find((x) => x.name === refsOf(p.form)[0].port)!.contract.key!.type] : []), ...("a" in p.form ? binding(p.form).map((b) => of((p.form as { a: Ref }).a, b.name)) : [])]);
      return equal(types, want) ? "" : `the properties keep values of the types ${JSON.stringify(types)}, and the design says ${JSON.stringify(want)}`;
    },
    checked(s, said) {
      const read = noValue(s), extra = said && only(said, ["kind", ...(said.kind === "runtime_error" ? ["read", "args", ...ERROR] : said.kind === "obligation" ? ["property"] : [])]);
      if (extra) return extra;
      const fails = read !== null && said?.kind === "runtime_error" && said.read === read && errorOf(s, read, said.args);
      if (read !== null) return fails ? sayAs(said as object, fails.e, `the read ${read}${(said as { args: Value[] }).args.length ? `(${(said as { args: Value[] }).args.join(", ")})` : ""}: `) : `the read ${read} has no value in a state, and the step function says ${JSON.stringify(said)}`;
      // what is possible beside a fault: with no message of the client's, and with one
      const quiet = ![...possible(s)].some((x) => !/^(lose|dup|resend) /.test(x));
      const asks = (p: Port, st: string) => [...p.contract.trans.get(st)!.keys()].some((e) => e[0] === sent(p));
      const still = quiet && !service.ports.some((p, i) => requestPort(p) && (conversations(s, i).some((c) => c.ci.length < p.contract.queue && asks(p, c.ev) && !used(s, i, c.k)) || (apart[i] && s.cv![i].length <= (kindOf(p) === "keyed" ? p.max! : 0) && asks(p, p.contract.initial) && !(kindOf(p) === "per" && used(s, i, s.ik!)))));
      const owed = quiet && props.find((p) => p.form.k === "respond" && kept(p, s).on);
      const owes = (p: Port, st: string) => { const out = [...p.contract.trans.get(st)!.keys()]; return out.length > 0 && out.every((e) => e[0] === "!"); };
      const want = owed ? `obligation ${owed.name}` : still && service.ports.some((p, i) => p.provided && conversations(s, i).some((c) => (!apart[i] || c.o === 1) && owes(p, c.mv))) ? "deadlock" : "no violation";
      const got = said ? `${said.kind}${said.kind === "obligation" ? ` ${said.property}` : ""}` : "no violation";
      return got === want ? "" : `a state is called ${got}, and the design says ${want}`;
    },
    bounds(s, invariants, alarms) {
      const lag = service.time?.lag ?? 0, timers = (s.tm ?? []).flatMap((h) => (h === null ? [] : [[h, lag]]));
      const answers = props.flatMap((p) => { const f = p.form, m = f.k === "respond within" ? kept(p, s) : null; return m?.on ? [[m.at[0] as number, f.k === "respond within" ? f.d! : 0, p.name]] : []; });
      if (!same(invariants.map((x) => [x.h, x.b]), timers)) return `time is bounded by ${JSON.stringify(invariants)}, and the armed timers are ${JSON.stringify(timers)}`;
      return same(alarms.map((x) => [x.h, x.b, x.property]), answers) ? "" : `the answers owed are ${JSON.stringify(alarms)}, and the design says ${JSON.stringify(answers)}`;
    },
    listed(s, actions) {
      const others = new Set(possible(s));
      for (const a of actions) {
        if (a.type === "read" || (a.type === "env_send" && requestPort(service.ports.find((p) => p.name === a.port)!))) continue;
        if (!others.delete(nameOf(a))) return `${nameOf(a)} is offered, and it is not possible`;
      }
      for (const x of others) return `${x} is possible, and it is not offered`;
      for (const [i, p] of service.ports.entries()) {
        if (!requestPort(p)) continue;
        const kind = kindOf(p), cs = conversations(s, i), one = kind === "plain" || kind === "plain beside a keyed port";
        /** the values of each event offered, by its conversation */
        const offers = new Map<string, string[]>();
        for (const a of actions) {
          if (!("port" in a) || a.port !== p.name) continue;
          if (a.type !== "env_send" && a.type !== "read") continue;
          const k = a.type === "read" ? `@${a.read}` : `?${a.msg} ${JSON.stringify(a.key ?? null)}`;
          if (!offers.has(k)) offers.set(k, []);
          offers.get(k)!.push(JSON.stringify(a.values));
        }
        const want = new Set<string>();
        /** event `ev` (of the conversation `k`) must be offered, by each sender 'allow' lists and no other (SN2) */
        const need = (ev: string, k: string): string => {
          want.add(k);
          const by = offers.get(k);
          if (!by) return `${p.name}${k} is not offered to the client`;
          const all = choicesOf(p, ev);
          if (new Set(by).size !== by.length) return `${p.name}${k} is offered twice with the same values`;
          if (!same([...by].sort(), all)) return `${p.name}${k} is offered with ${by.join(" ")}, and the client may send it with ${all.join(" ")}`;
          if (!p.from) return "";
          cell(ev[0] === "@" ? "SN2: a read" : "SN2: a request", p);
          if (p.from.type.k === "opaque") cell(ev[0] === "@" ? "SN2: an identity reads" : "SN2: an identity asks", p);
          return "";
        };
        const requests = (st: string) => [...p.contract.trans.get(st)!.keys()].filter((e) => e[0] === "?");
        const room = (c: Side) => c.ci.filter((m) => !m.d).length < p.contract.queue;
        // rule 1: in each conversation, each request the client's state has, while the queue has room
        // (RR-K: but none with a used key, whose conversation is over: what is left of it is a copy)
        for (const c of cs) if (used(s, i, c.k)) {
          if (c.o || c.ev !== p.contract.initial) return `${p.name}[${c.k}] is open, and its key was used`;
          cell("RR-K: a used key opens nothing, with a copy in flight", p);
        } else if (room(c)) for (const e of requests(c.ev)) {
          const why = need(e, `${e} ${keyIn(p, c.k)}`);
          if (why) return why;
          cell(c.last ? "rule 1: a next request" : "rule 1: a first request", p);
        }
        if (!one) {
          // and each opening, with each key no conversation has, up to one opening beyond `max`, which is refused
          const own = new Set(cs.map((c) => keyIn(p, c.k)));
          const keys = kind === "per" ? (own.size ? [] : [keyIn(p, s.ik!)]) : cs.length > p.max! ? [] : domain(p.contract.key!.type).map((k) => keyIn(p, k)).filter((k) => !own.has(k));
          const usedKeys = new Set((once.has(p.name) ? s.uk![i] : []).map((k) => keyIn(p, k)));
          for (const k of keys) if (usedKeys.has(k)) cell("RR-K: a used key opens nothing", p); else for (const e of requests(p.contract.initial)) {
            const why = need(e, `${e} ${k}`);
            if (why) return why;
            cell("rule 1: a first request", p);
          }
        }
        for (const e of reads) if (e.startsWith(`${p.name}@`)) { const why = need(e.slice(p.name.length), e.slice(p.name.length)); if (why) return why; }
        for (const k of offers.keys()) if (!want.has(k)) return `${p.name}${k} is offered, and the client may not send it`;
      }
      return "";
    },
    overdue(s, within, said) {
      const late = props.filter((p) => { const m = kept(p, s); return p.form.k === "respond within" && m.on && !within(m.at[0] as number, p.form.d!); }).map((p) => p.name);
      for (const x of late) cell(`a deadline passed: ${x.includes(".") ? "a clause" : "a property"}`, main);
      return same([...said].sort(), late.sort()) ? "" : `an answer is owed beyond its bound by ${late.join(", ") || "no property"}, and the step function says ${said.join(", ") || "none"}`;
    },
    stepped(s, a, r, { within, fresh, watch, windows, ran }) {
      // an action that is offered is possible, but for a timer before its deadline (F5)
      const early = a.type === "timer" && component.timers.includes(a.timer) && within(s.tm![component.timers.indexOf(a.timer)]!, 0, true);
      if (r.k === "disabled" ? !early : early) return `${nameOf(a)} is ${r.k === "disabled" ? "possible" : "not due"}, and the step function says ${r.k}`;
      if (r.k === "disabled") return only(r, ["k", "why"]);
      if (r.k !== "ok" && r.k !== "violation") return `${a.type} gives ${r.k}, which no program read here may need`;
      // every read had a value in this state (the check of the state, above), so its step has it too (RD2)
      if (a.type === "read" && ran[0]?.failed) return `the read ${a.read} has no value in its step, and it has one in the state`;
      // ---- the events: those of the action and of the message taken, the sender in them; whether a refusal is due; and
      // the handler, with what it sends
      const { head: one, outcome, never } = due(s, a);
      if (never) return never;
      if (r.k === "ok" ? r.outcome !== (a.type === "timer" ? "received" : outcome) : outcome === "replayed" || outcome === "rejected" || outcome === "discarded") return `a message of ${"port" in a ? a.port : a.type} is ${r.k === "ok" ? r.outcome : r.kind} by ${a.type}, and the design says ${outcome}`;
      const head = one && taking(s, a, one, r.events, windows, ran);
      if (typeof head === "string") return head;
      const asks = a.type === "env_send" ? service.ports.findIndex((p) => p.name === a.port && requestPort(p)) : -1;
      let id = asks >= 0 ? find(service.ports[asks], conversations(r.state, asks), (a as { key?: Value }).key)?.last?.id : undefined;
      if (asks >= 0 && (id === undefined || idsIn(s).has(id))) return "a new request has no identity of its own";
      if (a.type === "dup" || a.type === "lose" || outcome === "discarded" || a.type === "env_receive") {
        const i = service.ports.findIndex((p) => p.name === (a as { port: string }).port), p = service.ports[i], key = (a as { key?: Value }).key;
        if (!p.provided) {
          const answer = "queue" in a ? a.queue === "to_component" : a.type === "deliver", of = (x: State): Msg | undefined => { const c = find(p, conversations(x, i), key); return c && (answer ? c.ci : c.co)[("index" in a && a.index) || 0]; };
          const m = of(s)!, what = answer ? "an answer" : "a call";
          if (a.type === "dup") {
            id = m.id ?? of(r.state)?.id;
            if (m.id === undefined && (id === undefined || idsIn(s).has(id))) return `a copied message of ${p.name} has no identity of its own`;
            cell(`${what} is copied`, p);
          } else if (a.type === "lose") {
            cell(`${what} is lost`, p);
            if (!m.d && m.id !== undefined && (answer ? find(p, conversations(s, i), key)!.ci : find(p, conversations(s, i), key)!.co).some((x) => x.d && x.id === m.id)) cell("a copy of a lost message is the message", p);
          } else if (m.d) cell(a.type === "deliver" ? "rule 3: a copy is discarded" : outcome === "discarded" ? "rule 2: a copy of an idempotent call is discarded" : `rule 2: the provider ${outcome === "received" ? "takes" : "ignores"} a copy`, p);
        }
      }
      const plan = planOf(s, a, head, outcome, id, ran);
      if (typeof plan === "string") return plan;
      for (const [k, x] of r.events.entries()) if (!plan.events[k] || !sameEvent(x, plan.events[k])) return `${a.type} gives ${showEvents(r.events)}, and the design says ${showEvents(plan.events)}`;
      const watches = watch && watching(s, a, watch);
      if (typeof watches === "string") return watches;
      // ---- SN3: the monitors of the properties, and the goals
      let broken: { name: string; at: number; past: boolean } | null = null;
      const keys: (Value | undefined)[] = [], mons: Mon[] = [];
      for (const p of props) {
        const mon = r.state.mon[p.i], was = s.mon[p.i];
        const watched = p.each && (mon as Value[])[0] === 1 ? (mon as Value[])[1] : undefined;
        if (p.each && (watches ? watches.get(p.name) !== watched : (was as Value[])[0] === 1 && (was as Value[])[1] !== watched)) return `${p.name} watches another key after ${a.type}`;
        const old = kept(p, s), now = after(p, old, plan.events, watched, within, "right");
        // of the properties the same event breaks, the first is the one named
        if (now.bad && (!broken || now.at < broken.at)) broken = { name: p.name, at: now.at, past: p.form.k === "always" && p.form.bound !== undefined && Math.abs(now.mon.n!) > p.form.bound };
        keys.push(watched);
        mons.push(now.mon);
        if (r.events.length && p.row !== null) {
          const row = p.row;
          for (const [how, what] of [["blind", "another sender"], ["deaf", "the sender"]] as const) {
            const identity = main.from?.type.k === "opaque" && how === "blind" && !reached.has(`SN3: identities compared | ${kindOf(main)}`);
            if (reached.has(`${row}: ${what} | ${kindOf(main)}`) && !identity) continue;
            const other = after(p, old, r.events, watched, within, how);
            if (other.bad === now.bad && sameMon(other.mon, now.mon)) continue;
            cell(`${row}: ${what}`, main);
            if (identity) cell("SN3: identities compared", main);
          }
        }
      }
      if (r.k === "violation" && r.kind === "property") {
        if (!broken) return `${r.property} is violated by an event that does not break it (${a.type})`;
        if (broken.name !== r.property) return `${r.property} is violated, and the design says ${broken.name}`;
      } else if (broken) return `${broken.name} holds after an event that breaks it (${a.type})`;
      // a message whose own event breaks a property has no handler run
      if (broken?.at === 0 && head && ran.length && a.type !== "read") return `the handler of ${showEvent(head)} runs, and that event breaks ${broken.name}`;
      // the step ends at the event that breaks a property, or where the plan stops, or with all of it
      const last = broken ? broken.at + 1 : plan.events.length;
      if (r.events.length !== last) return `${a.type} gives ${showEvents(r.events)}, and the design says ${showEvents(plan.events.slice(0, last))}`;
      if (!broken && (r.k === "ok" ? plan.stop !== undefined : r.kind !== plan.stop)) return `${a.type} gives ${r.k === "ok" ? "a step" : r.kind}, and the design says ${plan.stop ?? "a step"}${plan.attempted ? ` at ${showEvent(plan.attempted)}` : ""}`;
      if (r.k === "violation" && !broken && plan.attempted && (!r.attempted || !sameEvent(r.attempted, plan.attempted))) return `the send that fails is ${r.attempted ? showEvent(r.attempted) : "not named"}, and the design says ${showEvent(plan.attempted)}`;
      // ---- each other field of the result: there when the design has it, and no other (an amount past its bound says so)
      const handled = a.type !== "read" && ran.length > 0;
      const extra = only(r, ["k", "state", "events", ...(handled ? ["calls"] : []), ...(r.k === "ok" ? (r.outcome ? ["outcome"] : []) : ["kind", ...(broken ? ["property", ...(broken.past ? ["message"] : [])] : []), ...(!broken && plan.attempted ? ["attempted"] : []), ...(r.kind === "runtime_error" ? ERROR : [])])]);
      if (extra) return extra;
      if (r.k === "violation" && r.kind === "runtime_error") { const bad = sayAs(r, plan.ran?.error); if (bad) return bad; }
      for (const e of [...r.events, ...(r.k === "violation" && r.attempted ? [r.attempted] : [])]) if (odd(e)) return odd(e);
      if (r.calls?.length) return `${a.type} calls ${r.calls[0].name}, and no program read here has an external`;
      // ---- the state after the step. Of a step that breaks a property it is the state at that event: every property has
      // read it, and no later send is made. Of any violation it is the last one that a counterexample shows
      const done = broken ? planOf(s, a, head, outcome, id, ran, last) as Plan : plan;
      for (const [k, p] of props.entries()) {
        // the whole monitor, and its instants: one the design starts now is the instant of this step
        const now = last === plan.events.length ? mons[k] : after(p, kept(p, s), r.events, keys[k], within, "right").mon, mon = r.state.mon[p.i];
        const want = written(p, now, keys[k]), tc = r.state.tc?.[p.i] ?? [];
        if (!equal(want.mon, mon) || want.tc.length !== tc.length || want.tc.some((x, k) => (x === "new" ? tc[k] === null || !fresh(tc[k]!) : x !== tc[k]))) return `${p.name} keeps ${show(kept(p, r.state))} (${JSON.stringify([mon, tc])}) after ${r.events.length ? showEvents(r.events) : a.type}, and the design says ${show(now)}${want.tc.includes("new") ? ", from the instant of the step" : ""}`;
      }
      for (const [j, g] of goals.entries()) {
        if (s.goal[j] > 0) { if (r.state.goal[j] !== s.goal[j]) return `the goal ${g.port}${g.dir}${g.msg} was reached, and ${a.type} forgets it`; continue; }
        const alike = r.events.filter((e) => e.port === g.port && e.dir === g.dir && e.msg === g.msg);
        const met = alike.some((e) => g.from === undefined || e.values[e.values.length - 1] === g.from);
        if (r.state.goal[j] !== (met ? 1 : 0)) return `the goal ${g.port}${g.dir}${g.msg}${g.from ? ` from ${g.from}` : ""} is ${met ? "not " : ""}reached (${a.type})`;
        if (g.from !== undefined && alike.length) cell(met ? "SN3 goal: the sender" : "SN3 goal: another sender", main);
      }
      // ---- the rest of the state: what this kind of step may not change is as it was
      const kind = kindOfStep(a, outcome);
      for (const f in r.state) if (!Object.hasOwn(CHANGES, f)) return `the state has a field ${f} that no rule reads`;
      for (const [f, by] of FIELDS) if (!by.includes(kind) && !equal(s[f], r.state[f])) return `${a.type}${outcome ? ` (${outcome})` : ""} changes ${f} from ${JSON.stringify(s[f])} to ${JSON.stringify(r.state[f])}`;
      if (!equal(r.state.v, done.ran?.out ? done.ran.out.vars : s.v)) return `the variables after ${a.type} are ${JSON.stringify(r.state.v)}, and ${done.ran?.out ? `its handler gives ${JSON.stringify(done.ran.out.vars)}` : `were ${JSON.stringify(s.v)}`}`;
      const tm = timersAre(s, a, done.ran);
      if (tm.length !== (r.state.tm?.length ?? 0) || tm.some((x, k) => { const h = r.state.tm![k]; return x !== null && typeof x === "object" ? h === null || !fresh(h, x.after) : x !== h; })) return `the timers after ${a.type} are ${JSON.stringify(r.state.tm)}, and the design says ${JSON.stringify(tm)}`;
      const spent = kind === "fault" ? left(s, a.type === "lose" ? "loss" : "dup", service.ports.find((p) => p.name === a.port)!) : -1;
      if (r.state.fb.length !== s.fb.length || r.state.fb.some((n, x) => n !== (x === spent && s.fb[x] > 0 ? s.fb[x] - 1 : s.fb[x]))) return `the faults left are ${r.state.fb.join(", ")} after ${a.type}, and were ${s.fb.join(", ")}`;
      // ---- the conversations: RR-S and RR-R (a violation comes before a refusal returns the peer to its state, before a
      // conversation ends, and before a record is left)
      const violated = r.k === "violation";
      let records: Ded[] = [...(s.dd ?? [])];
      const usedNow: Value[][] = (s.uk ?? []).map((ks) => [...ks]);
      for (const [i, p] of service.ports.entries()) {
        // the place of the other kind of port is never used
        for (const f of ["mv", "ev", "ci", "co", "last"] as const) if (apart[i] && !equal(r.state[f][i], first[f][i])) return `${a.type} changes ${f} of ${p.name}, which keeps its conversations apart`;
        if (!apart[i] && r.state.cv?.[i].length) return `${a.type} opens a conversation of ${p.name}, which has one only`;
        const sides = done.sides[i], got = conversations(r.state, i), want = !sides ? conversations(s, i) : violated ? sides : ended(i, sides, once.has(p.name) ? usedNow[i] : undefined);
        if (!equal(want, got)) return `the conversations of ${p.name} after ${a.type} are ${showSides(got)}, and the contract says ${showSides(want)}`;
        if (!requestPort(p)) continue;
        // each request taken or refused leaves a record, with no reply (RR-S), while a copy of it may arrive; no other step
        // leaves one, which would answer a new request
        if (!violated && a.type === "deliver" && a.port === p.name && outcome !== "replayed") { const c = conversations(s, i).find((x) => keyIn(p, x.k) === keyIn(p, a.key ?? null))!; records.push({ p: i, k: c.k, id: c.ci[a.index ?? 0].id!, r: [] }); }
        records = records.filter((d) => d.p !== i || violated || want.some((c) => c.k === d.k && (c.last?.id === d.id || c.ci.some((m) => m.id === d.id))));
      }
      if (r.state.dd && !equal(records, r.state.dd)) return `the records after ${a.type} are ${JSON.stringify(r.state.dd)}, and the design says ${JSON.stringify(records)}`;
      // RR-K: the keys used before, and those of the conversations that this step closed; one that nothing else in the state
      // holds is forgotten (Lemma K), but in a step that is a violation
      const rest = { ...r.state, uk: null }, uses = violated ? usedNow : usedNow.map((ks) => ks.filter((k) => holds(rest, k)));
      if (!equal(once.size ? uses : undefined, r.state.uk)) return `the used keys after ${a.type} are ${JSON.stringify(r.state.uk)}, and the design says ${JSON.stringify(uses)}`;
      for (const [i, p] of service.ports.entries()) if (usedNow[i]?.length > uses[i]?.length) cell("RR-K: a used key is forgotten", p);
      if (violated) return "";
      for (const [i, p] of service.ports.entries()) {
        if (!requestPort(p)) continue;
        const then = conversations(s, i);
        const here = (c: Side) => "port" in a && a.port === p.name && keyIn(p, (a as { key?: Value }).key ?? null) === keyIn(p, c.k);
        if (r.events.some((e) => e.port === p.name && e.dir === "!")) cell("RR-S: a reply", p);
        const refused = a.type === "deliver" && a.port === p.name && (outcome === "rejected" || outcome === "refused");
        if (refused) {
          if (outcome === "refused" || a.late) cell(outcome === "refused" ? "RR-R: beyond max" : "RR-R: outside the window", p);
          if (service.faults.list.some((f, x) => f.kind === "loss" && r.state.fb[x] === 0)) cell("RR-R: once a loss is spent", p);
        }
        for (const c of conversations(r.state, i)) {
          const old = then.find((x) => x.k === c.k), where = `${p.name} after ${a.type}`;
          if (c.co.length) return `${where}: a reply is in flight`;
          /** the message this step took from the conversation's queue, unless its record answered it */
          const took = a.type === "deliver" && here(c) && old && r.outcome !== "replayed" ? old.ci[a.index ?? 0] : null;
          /** the request itself, lost in this step */
          const gone = a.type === "lose" && here(c) && a.queue === "to_component" && old && !old.ci[a.index].d ? old.ci[a.index] : null;
          if (c.mv !== c.ev) {
            if (!c.last || p.contract.trans.get(c.mv)!.get(`?${c.last.m}`) !== c.ev) return `${where}: the peer is in ${c.ev} and the component in ${c.mv}, which its last request does not explain`;
            // ahead with no request in flight: this step lost it, or an earlier one did and nothing was taken since
            if (stranded(c)) {
              if (!(gone && gone.m === c.last.m) && !(old && stranded(old) && !took)) return `${where}: the peer is in ${c.ev} and the component in ${c.mv}, with no request in flight`;
              cell("a lost request", p);
            }
          }
          // a copy whose original was taken or refused has a record, which answers it
          const orphan = (x: Side, st: State, m: Msg) => !x.ci.some((y) => !y.d && y.id === m.id) && !st.dd!.some((d) => d.p === i && d.k === x.k && d.id === m.id);
          for (const m of c.ci) if (m.d && orphan(c, r.state, m)) {
            const before = old && (old.ci.some((x) => x.id === m.id) ? orphan(old, s, m) : a.type === "resend" && stranded(old));
            if (gone?.id !== m.id && !(before && took?.id !== m.id)) return `${where}: a copy of ${m.m} is in flight, and its original left no record`;
          }
          if (refused && here(c) && took && c.ci.some((m) => m.d && m.id === took.id)) cell("RR-R: a copy of a refused request", p);
        }
      }
      return "";
    },
  };
}

/** A discrete state in a form two searches can compare, whatever names they give: the ids of the messages numbered in
 *  the order met, and the opaque values of each type named in the order met, by the type of their place (a value of one
 *  type is never compared with one of another, so an equal name says nothing). */
export function comparable(service: RService, vars: { name: string; type: RType }[], per: RType | null): (s: State) => string {
  const name = (t: RType | null | undefined) => (t?.k === "opaque" ? t.name : null);
  const fields = (p: Port, m: Msg) => [...p.contract.messages.get(m.m)!.fields.map((f) => f.type)];
  // a property keeps the key it watches (second in the monitor of a 'for each'), then the senders it compares
  const inMonitor = service.properties.map((pr) => (k: number) => (pr.forEach && k === 1 ? name(pr.forEach.type) : name(service.ports[0].from?.type)));
  return (s) => {
    const ids = new Map<number, number>(), names = new Map<string, Map<string, string>>();
    const id = (n: number) => { if (!ids.has(n)) ids.set(n, ids.size + 1); return ids.get(n)!; };
    const v = <T>(x: T, type: string | null): T => {
      if (typeof x !== "string" || !x.startsWith("#")) return x;
      if (type === null) throw new Error(`an opaque value ${x} where none is expected`);
      let of = names.get(type);
      if (!of) names.set(type, (of = new Map()));
      if (!of.has(x)) of.set(x, `${type}#${of.size + 1}`);
      return of.get(x) as T;
    };
    const msg = (p: Port) => (m: Msg): Msg => { const ts = fields(p, m); return { ...m, a: m.a.map((x, k) => v(x, name(ts[k]))), ...(m.id !== undefined ? { id: id(m.id) } : {}) }; };
    const all = (i: number, ms: Msg[]) => ms.map(msg(service.ports[i])), one = (i: number, m: Msg | null) => (m ? msg(service.ports[i])(m) : null);
    const key = (p: Port, k: Value) => v(k, name(p.contract.key?.type as RType | undefined));
    const out: State = {
      ...s,
      v: Object.fromEntries(vars.map((x) => [x.name, v(s.v[x.name], name(x.type))])),
      ...(s.ik !== undefined ? { ik: v(s.ik, name(per)) } : {}),
      ci: s.ci.map((q, i) => all(i, q)), co: s.co.map((q, i) => all(i, q)), last: s.last.map((m, i) => one(i, m)),
      ...(s.cv ? { cv: s.cv.map((cs, i) => cs.map((c) => ({ ...c, k: key(service.ports[i], c.k), ci: all(i, c.ci), co: all(i, c.co), last: one(i, c.last) }))) } : {}),
      mon: s.mon.map((m, i) => (typeof m === "number" ? m : (m.map((x, k) => v(x, inMonitor[i](k))) as Value[]))),
      ...(s.dd ? { dd: s.dd.map((d) => ({ ...d, k: key(service.ports[d.p], d.k), id: id(d.id), r: all(d.p, d.r) })) } : {}),
    };
    // each is elsewhere in the state, so it has its name: their order says nothing
    if (s.uk) out.uk = s.uk.map((ks, i) => ks.map((k) => key(service.ports[i], k)).sort());
    return canon(out);
  };
}
