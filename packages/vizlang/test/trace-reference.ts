// The explanation set of a trace by brute force (docs/design/item2-proof.md 3.2, PO4-B), which the trace checker is compared
// with: every state of the whole model, with its budgets, its rooms and all its conversations at once, that a run may be in
// beside the trace; every action of a peer and of the network is tried in each, whatever it is good for. Nothing is taken
// from the checker: neither its sets by conversation, nor what it leaves for later, nor its witness. It is for small programs
// and short traces, without `new`, pure externals, dates and timelines, whose values have the names of the model.
import { isRR, type Value } from "../src/lang/typecheck.js";
import type { Action, Conv, Ded, State, StepResult } from "../src/run/step.js";
import { unlike } from "../src/trace/says.js";
import type { TraceEntry, TraceMessage, TraceSent, TraceStep } from "../src/trace/form.js";
import { semantics, type Pair } from "../../../test/conformance/harness.js";
import { component } from "./trace-writer.js";

/** A message on its way: `n` is a message of a peer, which the trace may name `name`; `id` is one of the component */
interface Mark { n?: number; id?: string; copy?: 1 }
interface Lane { ci: Mark[]; co: Mark[]; last?: Mark; rd?: Mark; late: Mark[] }
interface Point {
  s: State;
  lanes: Record<string, Lane>;
  /** the names of the peers' messages, by number */
  names: (string | null)[];
  /** what became of each message of the component, and how many copies the network made of it */
  fate: Record<string, string>;
  copies: Record<string, number>;
  /** the answers given again that the run does not have; those that an entry said were lost */
  absent: string[]; lost: string[];
  /** the answers to each message that a step took, by its conversation and id, as they were first sent */
  recs: Record<string, TraceSent[]>;
}
export type Answer = { k: "accepted"; end?: number } | { k: "rejected"; e: number } | { k: "big" };
class Big extends Error {}
class Done extends Error {}

const text = (v: unknown): string => (Array.isArray(v) ? `[${v.map(text).join()}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().flatMap((k) => ((v as Record<string, unknown>)[k] === undefined ? [] : [`${k}:${text((v as Record<string, unknown>)[k])}`])).join()}}` : JSON.stringify(v) ?? "null");

/** What the reference says, with what the entries say that hangs on no run: the names of the deliveries that an answer is about, and the like, which it does not read (src/trace/says.ts) */
export function judged(pair: Pair, entries: readonly TraceEntry[], most?: number): Answer {
  const r = reference(pair, entries, most), no = unlike(semantics(pair), pair.component, entries, entries.length, entries.flatMap((e) => e.steps ?? []).find((s) => s.after && "ik" in s.after)?.after!.ik as Value ?? null);
  return r.k === "big" || !no || (r.k === "accepted" ? r.end ?? no.e : r.e) < no.e ? r : { k: "rejected", e: no.e };
}

export function reference(pair: Pair, entries: readonly TraceEntry[], most = 4000): Answer {
  const sem = semantics(pair, undefined, true), first = sem.initial();
  if (first.k !== "ok") throw new Error("no first state");
  const all = entries.flatMap((e) => [...(e.steps ?? []), ...(e.refusal?.steps ?? [])]);
  const place = (i: number, key: Value | null | undefined) => (sem.kind[i] === "keyed" ? `${i} ${key}` : `${i}`), portOf = (name: string) => sem.ports.findIndex((p) => p.name === name);
  const conv = (s: State, i: number, key: Value | null | undefined): Pick<Conv, "ci" | "co" | "rd"> | undefined => (sem.kind[i] === "plain" ? { ci: s.ci[i], co: s.co[i] } : s.cv![i][sem.convIndex(s, i, sem.kind[i] === "keyed" ? key! : sem.kind[i] === "inst" ? s.ik : null)]);
  // every action that no entry shows, with the values that some step of the trace takes
  const hidden: Action[] = [];
  for (const [i, p] of sem.ports.entries()) {
    const keys = sem.kind[i] === "keyed" ? [...new Set(all.flatMap((x) => [...(x.act.type !== "timer" && x.act.port === p.name ? [x.act.key!] : []), ...x.sent.filter((m) => m.port === p.name).map((m) => m.key!)]))] : [undefined];
    for (const key of keys) {
      const at = { port: p.name, ...(key !== undefined ? { key } : {}) };
      for (const m of p.contract.messages.values()) {
        const took = all.filter((x) => x.message?.msg === m.name && x.act.type !== "timer" && x.act.port === p.name && x.act.key === key).map((x) => x.message!.values);
        const tuples = [...new Map(took.map((v) => [text(v), v])).values()];
        for (const values of tuples.length ? tuples : []) hidden.push({ type: "env_send", ...at, msg: m.name, values: values.map((v, k) => (m.fields[k].type.k === "time" ? null : v)) });
      }
      for (let index = 0; index < 5; index++) {
        hidden.push({ type: "env_receive", ...at, ...(index ? { index } : {}) }, ...(["to_component", "from_component"] as const).flatMap((queue) => [{ type: "lose" as const, ...at, queue, index }, { type: "dup" as const, ...at, queue, index }]));
      }
      hidden.push({ type: "resend", ...at });
      if (sem.service.broker?.[p.name]) hidden.push({ type: "redeliver", ...at }, { type: "env_receive", ...at, late_ack: "taken" }, { type: "env_receive", ...at, late_ack: "passed" });
    }
  }
  /** whether the peer's take of the message at `index` left everything as it was, but for the queue */
  const idle = (from: State, to: State, i: number, key: Value | undefined, index: number): boolean => {
    const at = (s: State) => sem.convIndex(s, i, sem.kind[i] === "keyed" ? key! : s.ik!), m = at(from), n = at(to), c = from.cv![i][m], d = to.cv![i][n] as Conv | undefined;
    const others = (s: State, x: number) => text({ ...s, fb: 0, cv: s.cv!.map((cs, j) => cs.filter((_c, k) => j !== i || k !== x).map(text).sort()) }), plain = (x: Conv, had: number) => text({ ...x, co: x.co.length - had });
    return others(from, m) === others(to, n) && (d ? plain(c, 1) === plain(d, 0) : c.o === 0 && !c.rd && !c.ci.length && c.co.length === 1 && index === 0);
  };
  const step = (s: State, a: Action, st?: TraceStep): StepResult | null => {
    let n = 0;
    try {
      const r = sem.step(s, a, (name, args) => { const c = st?.externals[n++]; if (!c || c.name !== name || text(c.args) !== text(args)) throw new Done(); return c.result; });
      return r.k === "ok" || r.k === "violation" ? r : null;
    } catch (x) { if (x instanceof Big || x instanceof TypeError || x instanceof RangeError || /^internal error/.test((x as Error).message)) throw x; return null; }
  };
  // (one state in two texts is looked at twice, and changes nothing)
  const key = (p: Point) => JSON.stringify([p.s, p.lanes, p.names, p.fate, p.copies, p.absent, p.lost]);
  const fate = (p: Point, m: Mark, how: string) => { const id = m.id!; if (!(p.fate[id] ?? "").includes(how)) p.fate[id] = [...(p.fate[id] ?? "") + how].sort().join(""); };
  /** after an action: a conversation that is over takes its queues with it, and a broker that is done with a message its answers */
  const settle = (p: Point): boolean => {
    for (const [at, l] of Object.entries(p.lanes)) {
      const [i, ...k] = at.split(" "), c = conv(p.s, Number(i), k.join(" "));
      if (!c) { for (const m of l.co) if (!m.copy) fate(p, m, "g"); delete p.lanes[at]; continue; }
      if (c.ci.length !== l.ci.length || c.co.length !== l.co.length) throw new Error(`reference: the queues of ${at} are not those of the state: ${JSON.stringify([c, l])}`);
      if (!c.rd) delete l.rd;
      if (!c.rd?.l) l.late = [];
    }
    return true;
  };
  const lane = (p: Point, at: string): Lane => (p.lanes[at] ??= { ci: [], co: [], late: [] });
  const clone = (p: Point, s: State): Point => ({
    s, lanes: Object.fromEntries(Object.entries(p.lanes).map(([k, l]) => [k, { ...l, ci: [...l.ci], co: [...l.co], late: [...l.late] }])), names: [...p.names], fate: { ...p.fate }, copies: { ...p.copies }, absent: [...p.absent], lost: [...p.lost],
    recs: Object.fromEntries(Object.entries(p.recs).map(([k, x]) => [k, [...x]])),
  });
  /** every point one hidden action on; `held`: the messages of an entry that is not over, which have not left */
  const unseen = (p: Point, held: ReadonlySet<string>): Point[] => hidden.flatMap((a) => {
    const i = portOf((a as { port: string }).port), k = (a as { key?: Value }).key, c = conv(p.s, i, k);
    const p0 = sem.ports[i], index = (a as { index?: number }).index ?? 0, queue = a.type === "env_receive" ? "co" : a.type === "lose" || a.type === "dup" ? (a.queue === "to_component" ? "ci" : "co") : null;
    if (queue && !(a as { late_ack?: string }).late_ack && index >= (c?.[queue].length ?? 0)) return [];
    if (!c && a.type !== "env_send") return [];
    const r = step(p.s, a);
    if (!r || r.k !== "ok" || r.events.length) return [];
    const n = clone(p, r.state), l = lane(n, place(i, k)), out = [n];
    if (a.type === "env_send") { const m: Mark = { n: n.names.push(null) - 1 }; l.ci.push(m); if (sem.ports[i].provided) l.last = m; if (conv(r.state, i, k)!.rd) l.rd = m; }
    else if (a.type === "env_receive" && a.late_ack === "taken") {
      const may = l.late.filter((m) => !n.lost.includes(m.id!));
      if (!may.length) return l.late.length ? [] : settle(n) ? [n] : [];
      return may.map((m) => { const z = clone(n, n.s); fate(z, m, "t"); settle(z); return z; });
    } else if (a.type === "env_receive") { const [m] = l.co.splice(index, 1); if (held.has(m.id!)) return []; fate(n, m, sem.service.broker?.[p0.name] && idle(p.s, r.state, i, k, index) ? "s" : "t"); } else if (a.type === "lose") {
      const late = a.queue === "from_component" && !!c!.co[index].l && (!index || !!sem.ports[i].contract.orderNone), [m] = l[queue!].splice(index, 1);
      if (a.queue === "from_component") { if (held.has(m.id!)) return []; if (!m.copy) fate(n, m, late ? "e" : "l"); if (late) l.late.push(m); }
    } else if (a.type === "dup") {
      const m = l[queue!][index];
      if (a.queue === "from_component") { if (held.has(m.id!)) return []; n.copies[m.id!] = (n.copies[m.id!] ?? 0) + 1; }
      l[queue!].push({ ...m, copy: 1 });
    } else l.ci.push({ ...(a.type === "resend" ? l.last! : l.rd!), copy: 1 });
    settle(n);
    return out;
  });
  const known = new Map<Point, Point[]>();
  const ahead = (p: Point, held: ReadonlySet<string>): Point[] => { if (held.size) return unseen(p, held); let to = known.get(p); if (!to) known.set(p, (to = unseen(p, held))); return to; };
  const closure = (ps: Point[], held: ReadonlySet<string>): Point[] => {
    const seen = new Map<string, Point>(), todo: Point[] = [];
    for (const p of ps) { const k = key(p); if (!seen.has(k)) { seen.set(k, p); todo.push(p); } }
    for (let at = 0; at < todo.length; at++) for (const n of ahead(todo[at], held)) {
      const k = key(n);
      if (seen.has(k)) continue;
      seen.set(k, n);
      todo.push(n);
      if (seen.size > most) throw new Big();
    }
    return todo;
  };
  const near = (x: TraceStep["after"] | State): string => {
    const { dd: _d, px: _p, tl: _t, cv, ...rest } = x as unknown as State;
    return text({ ...rest, ...(cv ? { cv: cv.map((cs) => cs.map(text).sort()) } : {}) });
  };
  const named = (p: Point, i: number, k: Value | undefined, m: Mark, t: TraceMessage): boolean => {
    if (t.id === undefined) return true;
    const had = p.names[m.n!], name = `${place(i, k)} ${t.id}`;
    if (had !== null) return had === name;
    if (p.names.includes(name)) return false;
    p.names[m.n!] = name;
    return true;
  };
  /** the messages that a step had before, by conversation and id, whatever became of them */
  let came = new Set<string>();
  const comes = ({ act, message: m }: TraceStep): void => { if (act.type === "deliver" && m!.id !== undefined) came.add(`${place(portOf(act.port), act.key)} ${m!.id}`); };
  /** what each name of a peer's is for: the same name again in one conversation is the same message again, whether the run has it or not (3.1, "Names") */
  const words = new Map<string, string>();
  const another = ({ act, message: m }: TraceStep): boolean => {
    if (!("port" in act) || m?.id === undefined) return false;
    const name = `${place(portOf(act.port), act.key)} ${m.id}`, t = text([m.msg, m.values]), had = words.get(name) ?? t;
    words.set(name, had);
    return had !== t;
  };
  /** the points after step `st`, each with its result; `ends`: those whose run ends with it */
  const visible = (ps: Point[], st: TraceStep, ends: Point[], is: (r: StepResult & { k: "violation" }, from: State) => boolean): Point[] => {
    const out: Point[] = [], { act, message: m } = st, i = act.type === "timer" ? -1 : portOf(act.port), port = sem.ports[i], k = "key" in act ? act.key : undefined;
    for (const p0 of ps) {
      let p = p0;
      if (st.now !== undefined && p.s.now !== undefined && st.now !== p.s.now) {
        if (st.now < p.s.now) continue;
        const r = step(p.s, { type: "advance", ms: st.now - p.s.now });
        if (!r) continue;
        if (r.k === "violation") throw new Error("reference: a program with a late answer");
        if (r.k !== "ok") continue;
        p = clone(p, r.state);
      }
      const c = i < 0 ? undefined : conv(p.s, i, k), again = st.outcome === "rejected" || st.outcome === "discarded" || st.outcome === "replayed";
      // 3.1 (a): a step that changes nothing has no event, and what the component did with its message is right, whether the run has the message or leaves it out
      if (again) {
        if (st.events.length || st.externals.length || (st.outcome !== "replayed" && st.sent.length) || near(component(p.s) as unknown as State) !== near(st.after ?? (component(p.s) as unknown as State))) continue;
        const name = `${place(i, k)} ${m!.id}`, rec = p.recs[name];
        // (a record answers a copy on a port with `dedup`, and a copy is discarded on one that the component requires)
        let right = st.outcome === "replayed" ? !!port.dedup && !!rec && rec.length === st.sent.length && st.sent.every((x, n) => x.id === rec[n].id && text(said(x)) === text(said(rec[n]))) : st.outcome === "discarded" && !port.provided && m!.id !== undefined && came.has(name);
        if (st.outcome === "rejected") {
          // (its peer is where it is once it has sent it, which is where a reply finds it)
          const x = structuredClone(p.s), c0 = conv(x, i, k), sends = (mv: string, ev: string): string => port.contract.trans.get(mv)?.get(`?${m!.msg}`) ?? ev;
          if (sem.kind[i] === "plain") x.ev[i] = sends(x.mv[i], x.ev[i]); else if (c0) (c0 as Conv).ev = sends((c0 as Conv).mv, (c0 as Conv).ev);
          if (c0) c0.ci.splice(0, c0.ci.length, { m: m!.msg, a: m!.values }); else x.cv![i].push({ k: k ?? null, o: 0, mv: port.contract.initial, ev: sends(port.contract.initial, port.contract.initial), ci: [{ m: m!.msg, a: m!.values }], co: [], last: null });
          const r = step(x, { type: "deliver", port: port.name, ...(k !== undefined ? { key: k } : {}) });
          right = r?.k === "ok" && r.outcome === "rejected";
        }
        if (!right) continue;
        { const n = clone(p, p.s); n.absent = [...n.absent, ...st.sent.map((x) => x.ref!)].sort(); out.push(n); }
      }
      // (a message of a broker that has no place on its port waits with the adapter)
      if (act.type === "deliver" && c && "o" in c && (c as Conv).o === 0 && sem.service.broker?.[port.name] && p.s.cv![i].filter((z) => z.o === 1).length >= sem.max(i)) continue;
      for (let index = 0; index < (act.type === "deliver" ? c?.ci.length ?? 0 : 1); index++) {
        const n = clone(p, p.s), l = i < 0 ? null : lane(n, place(i, k)), mark = act.type === "deliver" ? l!.ci[index] : act.type === "redeliver" ? l!.rd : undefined;
        if (act.type === "redeliver" && !mark) continue;
        const has = act.type === "deliver" ? c!.ci[index] : act.type === "redeliver" ? c!.rd : undefined;
        if (has && (has.m !== m!.msg || !has.a.every((v, f) => port.contract.messages.get(has.m)!.fields[f].type.k === "time" || text(v) === text(m!.values[f])) || !named(n, i, k, mark!, m!))) continue;
        const r = step(p.s, { ...act, ...(index ? { index } : {}) } as Action, st);
        if (!r) continue;
        if (r.k === "violation") { if (is(r, p.s)) ends.push(n); continue; }
        if (r.k !== "ok" || (r.outcome ?? (act.type === "redeliver" ? "dead_letter" : "received")) !== st.outcome || (act.type === "redeliver" && (!r.events.length || st.violated))) continue;
        const made = r.events.filter((e) => e.dir === "!" && !(sem.ports[portOf(e.port)].provided && isRR(sem.ports[portOf(e.port)])));
        if (text(r.events) !== text(st.events) || text(r.calls ?? []) !== text(st.externals) || (st.outcome !== "replayed" && text(made.map(said)) !== text(st.sent.map(said))) || (st.after && near(component(r.state) as unknown as State) !== near(st.after))) continue;
        n.s = r.state;
        if (act.type === "deliver") l!.ci.splice(index, 1);
        // (an answer that the entry calls stale is one whose time was over as it was sent)
        let fits = true;
        for (const x of st.sent) { const { co } = lane(n, place(portOf(x.port), x.key)), d = conv(r.state, portOf(x.port), x.key); co.push({ id: x.ref ?? x.id }); if (x.answers?.stale && d && !d.co[co.length - 1]?.g) fits = false; }
        if (!fits) continue;
        if (st.outcome === "received" && m) n.recs[`${place(i, k)} ${m.id}`] = st.sent.filter((x) => x.port === port.name && place(i, x.key) === place(i, k));
        later(n, st.sent);
        if (((st.after?.dd ?? []) as Ded[]).some((d) => { const had = n.recs[numbers.get(`${place(d.p, d.k)} ${d.id}`) ?? ""]; return had && text(had.map((x) => [x.msg, x.values])) !== text(d.r.map((m) => [m.m, m.a])); })) continue;
        settle(n);
        out.push(n);
      }
    }
    return out;
  };
  /** the message of each record: that of the step after which its number is first there */
  const numbers = new Map<string, string>();
  for (const st of entries.flatMap((e) => e.steps ?? [])) for (const d of (st.after?.dd ?? []) as Ded[]) { const at = place(d.p, d.k), x = `${at} ${d.id}`; if (!numbers.has(x)) numbers.set(x, `${at} ${st.message?.id}`); }
  /** what a message of the component says: an answer that is given again says what the first one said */
  const said = (x: { port: string; msg: string; values: Value[]; key?: Value }) => [x.port, x.msg, x.values, sem.kind[portOf(x.port)] === "keyed" ? x.key : null];
  /** the record of a message that a broker keeps has the `Ack` of a later step too (rule 12) */
  const later = (n: Point, sent: TraceSent[]) => {
    for (const d of n.s.dd ?? []) {
      const at = place(d.p, d.k), l = n.lanes[at], m = l?.rd && conv(n.s, d.p, d.k)?.rd?.id === d.id ? n.names[l.rd.n!] : null, had = m ? n.recs[m] : undefined;
      if (had && d.r.length > had.length) had.push(...sent.filter((x) => x.msg === "Ack" && portOf(x.port) === d.p && place(d.p, x.key) === at).slice(0, 1));
    }
  };

  let X: Point[] = [{ s: first.state, lanes: {}, names: [], fate: {}, copies: {}, absent: [], lost: [], recs: {} }];
  // (most actions are not enabled, and say so by an error: what it costs is its stack)
  const stack = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  const none: ReadonlySet<string> = new Set(), sentAll = new Set<string>(), settled = new Set<string>(), counts: Record<string, number> = {};
  try {
    for (const [e, x] of entries.entries()) {
      const held = new Set<string>(), steps = x.steps ?? [];
      const ends: Point[] = [];
      for (const st of steps) {
        if (another(st) || st.sent.some((m) => sentAll.has(m.ref ?? m.id))) return { k: "rejected", e };
        X = visible(closure(X, held), st, ends, (_r, from) => {
          // (the event is a fact: the state after it is one all the same)
          const d = st.act.type === "redeliver" ? sem.letter(from, portOf(st.act.port), st.act.key ?? null) : null;
          return !!d && text(d.violated) === text(st.violated) && text([d.event]) === text(st.events) && near(component(d.state) as unknown as State) === near(st.after!);
        });
        if (ends.length) return { k: "accepted", end: e };
        if (!X.length) return { k: "rejected", e };
        for (const m of st.sent) { held.add(m.ref ?? m.id); sentAll.add(m.ref ?? m.id); }
        comes(st);
      }
      if (x.refusal) {
        // from which of them a run goes on to the violation: nothing of that is kept but the names that it gave
        const keep = new Map<string, Point>(), { steps: tried, violation: v } = x.refusal;
        if (tried.some(another)) return { k: "rejected", e };
        for (const p of closure(X, held)) {
          let T = [p];
          const over: Point[] = [], had = new Set<string>(), was = came;
          came = new Set(was);
          for (const [n, st] of tried.entries()) {
            T = visible(closure(T, had), st, over, (r) => n === tried.length - 1 && text({ ...v, host: undefined, copy: undefined }) === text({ kind: r.kind, property: r.property, message: r.message, where: r.where, code: r.code, values: r.values }) && text(r.events) === text(st.events) && text(r.calls ?? []) === text(st.externals));
            for (const m of st.sent) had.add(m.ref ?? m.id);
            comes(st);
          }
          came = was;
          for (const z of over) { const y = clone(p, p.s.now === undefined ? p.s : { ...p.s, now: tried.at(-1)!.now! }); y.names = z.names.slice(0, p.names.length); keep.set(key(y), y); }
        }
        X = [...keep.values()];
        if (!X.length) return { k: "rejected", e };
      }
      for (const a of x.answered ?? []) if (a.id !== undefined) came.add(`${place(portOf(a.port), a.key)} ${a.id}`);
      const about = [...(x.left?.ids ?? []), ...(x.counted ?? []).map((c) => c.id), ...(x.settles?.ids ?? [])];
      if (!about.length) continue;
      if (about.some((id) => !sentAll.has(id)) || x.settles?.ids.some((id) => settled.has(id))) return { k: "rejected", e };
      for (const c of x.counted ?? []) counts[c.id] = (counts[c.id] ?? 0) + 1;
      const how = x.settles?.how;
      // that a broker refused a `Nack` says no more of the run than that it is not on its way: it has the message, and delivers it again, and the model has no other word for that
      const answer = (msg: string) => new Set(all.flatMap((z) => z.sent).filter((m) => m.msg === msg && sem.service.broker?.[m.port]).map((m) => m.ref ?? m.id)), refusable = answer("Nack"), acks = answer("Ack");
      X = closure(X, none).filter((p) => {
        const on = (id: string) => Object.values(p.lanes).some((l) => l.co.some((m) => m.id === id && !m.copy)), absent = (id: string) => p.absent.includes(id), was = (id: string, f: string) => (p.fate[id] ?? "").includes(f);
        return (x.left?.ids ?? []).every((id) => absent(id) || !on(id)) && (x.counted ?? []).every((c) => absent(c.id) || (p.copies[c.id] ?? 0) >= counts[c.id])
          && (x.settles?.ids ?? []).every((id) => absent(id) || (how === "taken" ? was(id, "t") || was(id, "s") : !on(id) && (how === "unknown" || refusable.has(id) || was(id, "l") || was(id, "g") || (was(id, "e") && !was(id, "t")) || (acks.has(id) && was(id, "s") && !was(id, "t")))));
      });
      for (const id of x.settles?.ids ?? []) { settled.add(id); if (how === "lost") X = X.map((p) => ({ ...p, lost: [...p.lost, id].sort() })); }
      if (!X.length) return { k: "rejected", e };
    }
  } catch (x) { if (x instanceof Big) return { k: "big" }; throw x; } finally { Error.stackTraceLimit = stack; }
  return { k: "accepted" };
}
