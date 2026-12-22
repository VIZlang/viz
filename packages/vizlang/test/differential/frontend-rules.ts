// The rules of requests, reads and senders (item 9, docs/design/item9-proof.md, sections 2.2 and 2.4), written from
// the design and not from the step function. The two searches that run-timed.ts --frontend compares share that function,
// so a wrong rule in it is the same in both: the reference gives each action it lists and each step it takes to these
// rules (`rulesOf`). And the form in which the discrete states of the two are compared (`comparable`).
import type { RService, RType, Value } from "../../src/lang/typecheck.js";
import type { Action, Event, Msg, State, StepResult } from "../../src/run/step.js";
import { canon } from "./reference.js";

type Port = RService["ports"][number];
const requestPort = (p: Port) => p.provided && !!p.contract.requests;

/** RR-S and RR-R on one conversation of a request port, or the reason it breaks them: no reply is in flight, and the
 *  peer is where the component is, unless the request it sent last is in flight (or was lost), which put it ahead by one
 *  transition. A copy in flight is not that request: its original may have been refused. */
export function lockstep(p: Port, x: { mv: string; ev: string; ci: Msg[]; co: Msg[]; last: Msg | null }, lost: boolean): string {
  if (x.co.length) return "a reply is in flight";
  if (x.mv === x.ev) return "";
  if (!x.last || p.contract.trans.get(x.mv)!.get(`?${x.last.m}`) !== x.ev) return `the peer is in ${x.ev} and the component in ${x.mv}, which its last request does not explain`;
  return lost || x.ci.some((m) => m.m === x.last!.m && !m.d) ? "" : `the peer is in ${x.ev} and the component in ${x.mv}, with no request in flight`;
}
/** a request was lost once a budget of losses is spent */
export const lossesOf = (service: RService, first: State) => {
  const at = service.faults.list.flatMap((f, i) => (f.kind === "loss" ? [i] : []));
  return (s: State): boolean => at.some((i) => s.fb[i] !== first.fb[i]);
};

/** What a program's text says of its senders: who may send each event, and the properties about the events of one */
function textOf(service: string) {
  const allow = new Map<string, string[] | "any">();
  for (const [, ev, by] of (/allow \{(.*)\}/.exec(service)?.[1] ?? "").matchAll(/(\w+[?@]\w+) by (\w+(?: or \w+)*)/g)) allow.set(ev, by === "any" ? "any" : by.split(" or "));
  const about = [...service.matchAll(/property (\w+): (never|at_most \d+) (\w+)([?@])(\w+) from (\w+)$/gm)]
    .map(([, name, what, port, dir, msg, sender]) => ({ name, never: what === "never", port, dir, msg, sender }));
  return { allow, about };
}

/** The rules for one program: `listed` takes the actions the step function offers in a state, `stepped` a step of it.
 *  Each returns what is wrong, or "". */
export function rulesOf(text: string, service: RService, first: State) {
  const { allow, about } = textOf(text), lost = lossesOf(service, first);
  const convs = (s: State, i: number) => (s.cv?.[i]?.length ? s.cv[i] : s.cv ? [] : [{ k: null, mv: s.mv[i], ev: s.ev[i], ci: s.ci[i], co: s.co[i], last: s.last[i] }]);
  return {
    listed(s: State, actions: Action[]): string {
      for (const [i, p] of service.ports.entries()) {
        if (!requestPort(p)) continue;
        const sent = new Map<string, Value[]>();
        for (const a of actions) if ((a.type === "env_send" || a.type === "read") && a.port === p.name) {
          const k = `${a.type === "read" ? `@${a.read}` : `?${a.msg}`} ${JSON.stringify(a.key ?? null)}`;
          sent.set(k, [...(sent.get(k) ?? []), a.values[a.values.length - 1]]);
        }
        // SN2: the senders 'allow' lists, all of them and no other
        if (p.from) for (const [k, values] of sent) {
          const by = allow.get(`${p.name}${k.split(" ")[0]}`) ?? [], t = p.from.type;
          const want = by === "any" ? (t.k === "enum" ? t.values : null) : by;
          if (want && [...new Set(values)].sort().join() !== [...want].sort().join()) return `${p.name}${k} is offered to ${[...new Set(values)].join(", ")}, and 'allow' says ${want.join(", ")}`;
        }
        // rule 1: a peer that owes nothing may send each request its state has
        if (!s.cv) for (const e of p.contract.trans.get(s.ev[i])!.keys())
          if (e[0] === "?" && !s.ci[i].length && !sent.has(`${e} null`)) return `the client in ${s.ev[i]} is not offered ${p.name}${e}`;
      }
      return "";
    },
    stepped(a: Action, r: StepResult): string {
      if (r.k !== "ok" && r.k !== "violation") return "";
      // SN3: an event of one sender happens when that sender is the event's last value
      const is = (x: (typeof about)[number], e: Event) => e.port === x.port && e.dir === x.dir && e.msg === x.msg && e.values[e.values.length - 1] === x.sender;
      for (const x of about) {
        const met = r.events.some((e) => is(x, e)), broken = r.k === "violation" && r.property === x.name;
        if (broken && !met) return `${x.name} is violated by an event of another sender (${a.type})`;
        if (x.never && met && r.k === "ok") return `${x.name} holds after an event of ${x.sender} (${a.type})`;
      }
      if (r.k !== "ok") return "";
      for (const [i, p] of service.ports.entries()) {
        if (!requestPort(p)) continue;
        for (const c of convs(r.state, i)) {
          const why = lockstep(p, c, lost(r.state));
          if (why) return `${p.name} after ${a.type}: ${why}`;
          // a copy whose original was taken or refused has a record, which answers it
          for (const m of c.ci) if (m.d && !lost(r.state) && !c.ci.some((y) => !y.d && y.id === m.id) && !r.state.dd!.some((d) => d.p === i && d.k === c.k && d.id === m.id))
            return `${p.name} after ${a.type}: a copy of ${m.m} is in flight, and its original left no record`;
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
  // the binds of a property: its key, or the senders it compares, never both here
  const inMonitor = service.properties.map((pr) => (pr.forEach ? name(pr.forEach.type) : name(service.ports[0].from?.type)));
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
      mon: s.mon.map((m, i) => (typeof m === "number" ? m : (m.map((x) => v(x, inMonitor[i])) as Value[]))),
      ...(s.dd ? { dd: s.dd.map((d) => ({ ...d, k: key(service.ports[d.p], d.k), id: id(d.id), r: all(d.p, d.r) })) } : {}),
    };
    return canon(out);
  };
}
