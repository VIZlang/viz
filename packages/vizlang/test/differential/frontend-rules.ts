// The rules of requests, reads and senders (item 9, docs/design/item9-proof.md, sections 2.2 and 2.4), written from
// the design and not from the step function. The two searches that run-timed.ts --frontend compares share that function,
// so a wrong rule in it is the same in both: the reference gives each action it lists and each step it takes to these
// rules (`rulesOf`). What they hold is the table of G9-1 in the design (`CELLS`), and each cell of it is counted when a
// step or a state needs it. And the form in which the discrete states of the two are compared (`comparable`).
//
// Each rule is of one step: from the state before, whose monitors and conversations an earlier step was held to, it says
// what the state after must have. So a wrong monitor is seen in the step that writes it, not when a verdict needs it.
import type { RService, RType, Value } from "../../src/lang/typecheck.js";
import type { Action, Conv, Event, Msg, State, StepResult } from "../../src/run/step.js";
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
  | { k: "after never"; a: Ref; b: Ref } | { k: "respond" | "respond within"; a: Ref; b: Ref; d?: number }
  | { k: "per at_most"; s: Ref; n: number; e: Ref } | { k: "after until"; s: Ref; t: Ref; e: Ref } | { k: "after for"; s: Ref; d: number; e: Ref }
  | { k: "always"; op: string; e: Ref; x?: string; bound?: number; max: number } | { k: "only if"; b: Ref; c: Ref };
interface Prop { name: string; each: boolean; form: Form; i: number }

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
  [`always (\\w+)\\(${E}(?:: (\\w+))?\\)(?: bound (\\d+))? <= (\\d+)`, (m) => ({ k: "always", op: m[1], e: ref(m[2]), ...(m[3] ? { x: m[3] } : {}), ...(m[4] ? { bound: +m[4] } : {}), max: +m[5] })],
  [`${E} only if ${E}`, (m) => ({ k: "only if", b: ref(m[1]), c: ref(m[2]) })],
];
const RULES = FORMS.map(([re, make]) => [new RegExp(`^${re}$`), make] as const);
function formOf(text: string): Form {
  for (const [re, make] of RULES) { const m = re.exec(text); if (m) return make(m as unknown as string[]); }
  throw new Error(`frontend-rules: a property it does not read: ${text}`);
}
const refsOf = (f: Form): Ref[] => Object.values(f).filter((x): x is Ref => typeof x === "object");
/** a sender written as a value of the enum; any other name binds */
const isValue = (name: string) => /^[A-Z]/.test(name);

/** What a program's text says: who may send each event, the properties, and the goals */
function textOf(service: string, s: RService) {
  const allow = new Map<string, string[] | "any">();
  for (const [, ev, by] of (/allow \{(.*)\}/.exec(service)?.[1] ?? "").matchAll(/(\w+[?@]\w+) by (\w+(?: or \w+)*)/g)) allow.set(ev, by === "any" ? "any" : by.split(" or "));
  const props = [...service.matchAll(/^ *property (\w+): (for each \w+: )?(.*)$/gm)]
    .map(([, name, each, body]): Prop => ({ name, each: !!each, form: formOf(body), i: s.properties.findIndex((p) => p.name === name) }));
  const goals = [...service.matchAll(/^ *goal \w+: reach (.*)$/gm)].map(([, e]) => ref(e));
  const reads = new Set([...props.flatMap((p) => refsOf(p.form)), ...goals].filter((r) => r.dir === "@").map((r) => `${r.port}@${r.msg}`));
  return { allow, props, goals, reads };
}

// ---------------------------------------------------------------- the table
export const KINDS = ["plain", "plain beside a keyed port", "keyed", "per"] as const;
type Kind = (typeof KINDS)[number];
/** The forms that read a sender; "=" marks a form whose events bind the sender, and compare it */
export const SENDER_FORMS = ["never", "at_most", "at_most within", "precedes", "precedes each", "precedes each =", "precedes each within", "precedes each within =",
  "first precedes each", "first precedes each =", "after never", "respond", "respond within", "per at_most", "after until", "after for", "always", "only if", "goal"] as const;
const RULE_ROWS = ["rule 1: a first request", "rule 1: a next request", "RR-S: a reply", "RR-R: outside the window", "RR-R: once a loss is spent", "RR-R: a copy of a refused request", "a lost request",
  "SN2: a request", "SN2: a read", "SN2: an identity", "SN3: identities compared"];
/** Each cell of the table of G9-1: a rule, or a form of property for the two ways to read its sender wrongly (not at
 *  all, and as one that never matches), by a kind of port. `max` refuses on keyed ports only. */
export const CELLS: string[] = [
  ...RULE_ROWS.flatMap((r) => KINDS.map((k) => `${r} | ${k}`)), "RR-R: beyond max | keyed",
  ...SENDER_FORMS.flatMap((f) => KINDS.flatMap((k) => [`SN3 ${f}: another sender | ${k}`, `SN3 ${f}: the sender | ${k}`])),
];

// ---------------------------------------------------------------- the monitors
/** What a property keeps: whether its A (or its scope) is open, a count or an amount, the sender bound, and the instants
 *  it measures from, each the state's own or "new" */
interface Mon { on: boolean; n: number | null; v: Value; at: (number | "new")[] }
const TIMED = new Set(["at_most within", "precedes each within", "respond within", "after for"]);
/** the monitor of property `p` as the state keeps it */
function kept(p: Prop, s: State): Mon {
  const m = s.mon[p.i], a = typeof m === "number" ? [m] : p.each ? m.slice(2) : m, k = p.form.k;
  const at = TIMED.has(k) ? s.tc![p.i].filter((x): x is number => x !== null) : [];
  switch (k) {
    case "never": case "only if": case "at_most within": return { on: false, n: 0, v: null, at };
    case "at_most": case "always": return { on: false, n: a[0] as number | null, v: null, at };
    case "per at_most": return { on: false, n: a[1] as number, v: null, at };
    case "precedes": case "after never": case "after until": case "after for": return { on: a[0] === 1, n: 0, v: null, at };
    default: return { on: a[0] === 1, n: 0, v: a[0] === 1 ? a[1] ?? null : null, at };
  }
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
    const sender = e.values[e.values.length - 1];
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
          if (is(f.b)) {
            if (!m.on) bad = !answer;
            else {
              if (f.b.from !== undefined && !isValue(f.b.from) && how !== "blind" && f.a.from === f.b.from && m.v !== sender) bad = true;
              if (f.k === "precedes each within" && !recent(f.d!)) bad = true;
              if (!first) { m.on = false; m.v = null; m.at = []; }
            }
          }
          if (is(f.a) && !(first && m.on)) {
            // an answer is owed from the oldest A without one, and an A counts from the latest
            if (TIMED.has(f.k) && !(answer && m.on)) m.at = ["new"];
            m.on = true;
            m.v = f.a.from !== undefined && !isValue(f.a.from) ? sender : null;
          }
          return bad;
        }
        case "per at_most": if (is(f.s)) m.n = 0; return is(f.e) && ++m.n! > f.n;
        case "after until": if (is(f.s)) m.on = true; if (is(f.t)) m.on = false; return is(f.e) && m.on;
        case "after for":
          if (is(f.s)) { m.on = true; m.at = ["new"]; }
          if (!is(f.e) || !m.on) return false;
          if (recent(f.d)) return true;
          m.on = false; m.at = [];
          return false;
        case "always":
          if (is(f.e)) m.n = f.op === "count" ? m.n! + 1 : e.values[f.e.binds.indexOf(f.x!)] as number;
          return m.n !== null && ((f.bound !== undefined && m.n > f.bound) || m.n > f.max);
        case "only if": return is(f.b) && !events.slice(0, j).some((x) => is(f.c, x));
      }
    })();
    if (broken) return { mon: m, bad: true, at: j };
  }
  return { mon: m, bad: false, at: -1 };
}
const show = (m: Mon) => JSON.stringify(m);

// ---------------------------------------------------------------- the conversations
type Side = Pick<Conv, "k" | "mv" | "ev" | "ci" | "co" | "last">;
/** The component's request is not in flight and no reply came: the peer waits for ever, since the request was lost */
const stranded = (c: Side) => c.mv !== c.ev && !c.ci.some((m) => !m.d && m.m === c.last?.m);

export interface Rules { listed: (s: State, actions: Action[]) => string; stepped: (s: State, a: Action, r: StepResult, within?: Elapsed) => string }

/** The rules for one program: `listed` takes the actions the step function offers in a state, `stepped` a step of it from
 *  `s`. Each returns what is wrong, or "". `reached` gets the cells of the table that this program needs. */
export function rulesOf(text: string, service: RService, first: State, reached: Set<string> = new Set()): Rules {
  const { allow, props, goals, reads } = textOf(text, service);
  const kindOf = (p: Port): Kind => (p.max !== undefined ? "keyed" : first.ik !== undefined && p.contract.key ? "per" : first.cv ? "plain beside a keyed port" : "plain");
  const conversations = (s: State, i: number): Side[] => {
    const kind = kindOf(service.ports[i]);
    return kind === "keyed" || kind === "per" ? s.cv![i] : [{ k: null, mv: s.mv[i], ev: s.ev[i], ci: s.ci[i], co: s.co[i], last: s.last[i] }];
  };
  /** the key of a conversation in the actions: the instance of a 'per' component is not written */
  const keyIn = (p: Port, k: Value): string => JSON.stringify(kindOf(p) === "per" ? null : k ?? null);
  const cell = (row: string, p: Port) => reached.add(`${row} | ${kindOf(p)}`);
  const main = service.ports.find(requestPort)!;
  return {
    listed(s, actions) {
      for (const [i, p] of service.ports.entries()) {
        if (!requestPort(p)) continue;
        const kind = kindOf(p), cs = conversations(s, i), one = kind === "plain" || kind === "plain beside a keyed port";
        /** the senders of each event offered, by its conversation */
        const offers = new Map<string, Value[]>();
        for (const a of actions) {
          if (!("port" in a) || a.port !== p.name) continue;
          if (a.type === "env_receive") return `the client of ${p.name} is offered a reply to receive`;
          if (a.type !== "env_send" && a.type !== "read") continue;
          const k = a.type === "read" ? `@${a.read}` : `?${a.msg} ${JSON.stringify(a.key ?? null)}`;
          offers.set(k, [...(offers.get(k) ?? []), a.values[a.values.length - 1]]);
        }
        const want = new Set<string>();
        /** event `ev` (of the conversation `k`) must be offered, by each sender 'allow' lists and no other (SN2) */
        const need = (ev: string, k: string): string => {
          want.add(k);
          const by = offers.get(k);
          if (!by) return `${p.name}${k} is not offered to the client`;
          if (!p.from) return "";
          const listed = allow.get(`${p.name}${ev}`) ?? [], all = listed === "any" ? (p.from.type.k === "enum" ? p.from.type.values : null) : listed;
          if (all && [...new Set(by)].sort().join() !== [...all].sort().join()) return `${p.name}${k} is offered to ${[...new Set(by)].join(", ")}, and 'allow' says ${all.join(", ")}`;
          cell(ev[0] === "@" ? "SN2: a read" : "SN2: a request", p);
          if (p.from.type.k === "opaque") cell("SN2: an identity", p);
          return "";
        };
        const requests = (st: string) => [...p.contract.trans.get(st)!.keys()].filter((e) => e[0] === "?");
        const room = (c: Side) => c.ci.filter((m) => !m.d).length < p.contract.queue;
        // rule 1: in each conversation, each request the client's state has, while the queue has room
        for (const c of cs) if (room(c)) for (const e of requests(c.ev)) {
          const why = need(e, `${e} ${keyIn(p, c.k)}`);
          if (why) return why;
          cell(c.last ? "rule 1: a next request" : "rule 1: a first request", p);
        }
        if (!one) {
          // and each opening, with a key no conversation has
          const own = new Set(cs.map((c) => keyIn(p, c.k)));
          const keys = kind === "per" ? (own.size ? [] : [keyIn(p, s.ik!)]) : [...new Set([...offers.keys()].filter((k) => k[0] === "?").map((k) => k.split(" ")[1]))].filter((k) => !own.has(k));
          if (kind === "keyed" && cs.length < p.max! && !keys.length) return `no opening is offered on ${p.name}, which has ${cs.length} conversations of ${p.max}`;
          for (const k of keys) for (const e of requests(p.contract.initial)) {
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
    stepped(s, a, r, within = () => { throw new Error("frontend-rules: a bound without a clock"); }) {
      if (r.k !== "ok" && r.k !== "violation") return "";
      // ---- SN3: the monitors of the properties, and the goals
      let broken: { name: string; at: number } | null = null;
      for (const p of props) {
        const mon = r.state.mon[p.i], was = s.mon[p.i];
        const watched = p.each && (mon as Value[])[0] === 1 ? (mon as Value[])[1] : undefined;
        if (p.each && (was as Value[])[0] === 1 && (was as Value[])[1] !== watched) return `${p.name} watches another key after ${a.type}`;
        const old = kept(p, s), now = after(p, old, r.events, watched, within, "right");
        // of the properties the same event breaks, the first is the one named
        if (now.bad && (!broken || now.at < broken.at)) broken = { name: p.name, at: now.at };
        if (r.k === "ok" && !now.bad) {
          const got = kept(p, r.state);
          const at = got.at.map((x) => (old.at.includes(x) ? x : "new" as const));
          if (show({ ...got, at }) !== show(now.mon)) return `${p.name} keeps ${show({ ...got, at })} after ${r.events.map((e) => `${e.port}${e.dir}${e.msg}(${e.values.join(", ")})`).join(", ") || a.type}, and the design says ${show(now.mon)}`;
        }
        if (r.events.length && refsOf(p.form).some((x) => x.from !== undefined)) {
          const row = `SN3 ${p.form.k}${refsOf(p.form).some((x) => x.from !== undefined && !isValue(x.from)) ? " =" : ""}`;
          for (const [how, what] of [["blind", "another sender"], ["deaf", "the sender"]] as const) {
            const identity = main.from?.type.k === "opaque" && how === "blind" && !reached.has(`SN3: identities compared | ${kindOf(main)}`);
            if (reached.has(`${row}: ${what} | ${kindOf(main)}`) && !identity) continue;
            const other = after(p, old, r.events, watched, within, how);
            if (other.bad === now.bad && show(other.mon) === show(now.mon)) continue;
            cell(`${row}: ${what}`, main);
            if (identity) cell("SN3: identities compared", main);
          }
        }
      }
      if (r.k === "violation" && r.kind === "property") {
        if (!broken) return `${r.property} is violated by an event that does not break it (${a.type})`;
        if (broken.name !== r.property) return `${r.property} is violated, and the design says ${broken.name}`;
      } else if (broken) return `${broken.name} holds after an event that breaks it (${a.type})`;
      if (r.k !== "ok") return "";
      for (const [j, g] of goals.entries()) {
        if (s.goal[j] > 0) continue;
        const same = r.events.filter((e) => e.port === g.port && e.dir === g.dir && e.msg === g.msg);
        const met = same.some((e) => g.from === undefined || e.values[e.values.length - 1] === g.from);
        if (r.state.goal[j] !== (met ? 1 : 0)) return `the goal ${g.port}${g.dir}${g.msg}${g.from ? ` from ${g.from}` : ""} is ${met ? "not " : ""}reached (${a.type})`;
        if (g.from !== undefined && same.length) cell(met ? "SN3 goal: the sender" : "SN3 goal: another sender", main);
      }
      // ---- RR-S and RR-R
      for (const [i, p] of service.ports.entries()) {
        if (!requestPort(p)) continue;
        const then = conversations(s, i);
        const here = (c: Side) => "port" in a && a.port === p.name && keyIn(p, (a as { key?: Value }).key ?? null) === keyIn(p, c.k);
        if (r.events.some((e) => e.port === p.name && e.dir === "!")) cell("RR-S: a reply", p);
        const refused = a.type === "deliver" && a.port === p.name && (r.outcome === "rejected" || r.outcome === "refused");
        if (refused) {
          cell(r.outcome === "refused" ? "RR-R: beyond max" : "RR-R: outside the window", p);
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
    return canon(out);
  };
}
