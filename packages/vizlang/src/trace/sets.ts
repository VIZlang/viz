// What the peers and the network may have done of what a trace does not show (docs/design/item2-proof.md, 3.2): for each
// conversation, the set of the configurations that its part of the environment may be in. The component's part of a state
// is given by the trace, so a state that explains it is that part and one configuration for each conversation; two
// conversations meet only in what they share (`use`): the fault budgets, and the room of a keyed port. Every action here is
// taken by the step function, on a state with this conversation alone, so what it may do and what it costs is said there.
import { Semantics, type Action, type Conv, type Ded, type Msg, type State } from "../run/step.js";
import type { RPort, Value } from "../lang/typecheck.js";

/** A conversation: a port, and the key of it (null on a port without keys, or with a hidden one) */
export interface Place { id: string; i: number; k: Value | null }
export const placeId = (i: number, k: Value | null): string => `${i}|${JSON.stringify(k)}`;

/** An action that no entry shows. A message that the peer sends has no values yet: they are those of the step that takes it
 *  (`Cfg.binds`). `ack`: the answer whose time ended, which the broker takes after all */
export type Hidden =
  | { type: "env_send"; msg: string }
  | { type: "env_receive"; index?: number; late_ack?: "taken" | "passed"; ack?: string }
  | { type: "lose" | "dup"; queue: "to_component" | "from_component"; index: number }
  | { type: "resend" | "redeliver" };
/** An action of a run, before step `s` of entry `e` (after the last one, when `s` is their number); without `act`, that step itself, which took the
 *  message at `index`. `turn`: the actions before one step are made in the order of these numbers, whichever conversation they are of */
export interface Item { e: number; s: number; act?: Hidden; turn?: number; index?: number }

/** What became of a message that left its queue, while an entry to come says what did: taken by the peer (it, or a copy that the network made of it), lost, ended
 *  (the broker's time for it is over, rule 9), gone with its conversation; `x`: an entry said it was lost, so the broker takes it no more */
export type Fate = "taken" | "over" | "lost" | "ended" | "gone" | "x";

export interface Cfg {
  /** the conversation in the state, or null when there is none. The first value of a message is its tag: `=n` one of the trace (`+n`: an answer given again from a
   *  record, which has the mark of a copy and is none of the network's), `?n` one that no step took yet */
  c: Conv | null;
  dd: Ded[];
  fates: [tag: string, fate: Fate][];
  /** for a message whose copies an entry counts: how many the network made */
  copies: [tag: string, n: number][];
  /** the answers whose time ended since the broker has the message that it keeps */
  late: string[];
  /** the names of the messages that it took and the component rejected, which the trace has again: no other message has one of them */
  met: string[];
  /** for each message that no step took yet: when it was sent, in values that `new` had made, and by which action */
  born: number[]; sent: Item[];
  /** what it took of each thing that is shared */
  use: number[];
  key: string;
  from: Cfg | null; items: Item[];
  /** the actions that sent the messages that these steps took first, whose values are those of the steps, and their tags from here on */
  binds?: { of: Item; tag: string; e: number; s: number }[];
  /** in a try (a step that was refused), the number of the configuration that it began from; in the run, the try of entry `e` that began here, at its end */
  root?: number;
  tried?: { e: number; y: Cfg };
}

const tagOf = (m: Msg): string => m.a[0] as string;
/** whether `m` is the message that the trace names by its tag, and not a copy that the network made of it */
export const itself = (m: Msg): boolean => !m.d || tagOf(m)[0] === "+";
const msgText = (m: Msg): string => `${m.m} ${tagOf(m)}${m.id !== undefined ? ` ${m.id}` : ""}${m.d ? " d" : ""}${m.g ? " g" : ""}${m.l ? " l" : ""}`;

/** The configuration with its numbers in order: those of the messages that no step took, and the model's ids, which are names too */
export function normal(y: Omit<Cfg, "key">): Cfg {
  const c = y.c;
  if (!c) { const z = y.dd.length ? { ...y, dd: [] } : y; return { ...z, born: [], sent: [], late: [], key: `-${rest(z)}` }; }
  // (a record answers a copy of its message, and where no message of its name is left, none comes any more)
  const asked = (id: number): boolean => c.last?.id === id || c.rd?.id === id || c.ci.some((m) => m.id === id);
  if (y.dd.some((r) => !asked(r.id))) y = { ...y, dd: y.dd.filter((r) => asked(r.id)) };
  const tags = new Map<string, string>(), ids = new Map<number, number>();
  const see = (m: Msg | null | undefined) => {
    if (!m) return;
    const t = tagOf(m);
    if (t[0] === "?" && !tags.has(t)) tags.set(t, `?${tags.size}`);
    if (m.id !== undefined && !ids.has(m.id)) ids.set(m.id, ids.size + 1);
  };
  c.ci.forEach(see); c.co.forEach(see); see(c.last); see(c.rd);
  for (const r of y.dd) if (!ids.has(r.id)) ids.set(r.id, ids.size + 1);
  let out = y;
  if ([...tags].some(([a, b]) => a !== b) || [...ids].some(([a, b]) => a !== b) || tags.size !== y.born.length) {
    const as = <T extends Msg | null | undefined>(m: T): T => {
      if (!m) return m;
      const t = tagOf(m), n: Msg = { ...m, a: [tags.get(t) ?? t, ...m.a.slice(1)] };
      if (m.id !== undefined) n.id = ids.get(m.id)!;
      return n as T;
    };
    const old = [...tags.keys()].map((t) => Number(t.slice(1)));
    out = { ...y, c: { ...c, ci: c.ci.map(as), co: c.co.map(as), last: as(c.last), ...(c.rd ? { rd: as(c.rd) } : {}) }, dd: y.dd.map((r) => ({ ...r, id: ids.get(r.id)! })), born: old.map((n) => y.born[n]), sent: old.map((n) => y.sent[n]) };
  }
  const d = out.c!;
  return { ...out, key: `${d.o}${d.mv} ${d.ev} ${d.te ?? ""}|${d.ci.map(msgText).join()}|${d.co.map(msgText).join()}|${d.last ? msgText(d.last) : ""}|${d.rd ? msgText(d.rd) : ""}|${d.nk ?? ""}|${d.gu ?? ""}|${out.late.join()}${rest(out)}` };
}
const rest = (y: Omit<Cfg, "key">): string => `|${y.dd.length ? JSON.stringify(y.dd) : ""}|${y.fates.join(";")}|${y.copies.join(";")}|${y.root ?? ""}`;

/** `a` leaves as much as `b` of everything shared, its messages were sent no earlier, and it keeps no name from a message to come that `b` does not: what
 *  `b` may do from here, `a` may (Lemma B). `n`: of what is shared, the first `n` are looked at */
export function covers(a: Cfg, b: Cfg, n = Infinity): boolean {
  for (let r = 0; r < n && (r < a.use.length || r < b.use.length); r++) if ((a.use[r] ?? 0) > (b.use[r] ?? 0)) return false;
  return a.born.every((n, k) => n >= b.born[k]) && a.met.every((id) => b.met.includes(id));
}
/** A set of configurations, without those that another covers */
export class Cfgs {
  private readonly m = new Map<string, Cfg[]>();
  size = 0;
  /** whether `y` is new */
  add(y: Cfg): boolean {
    const had = this.m.get(y.key);
    if (!had) { this.m.set(y.key, [y]); this.size++; return true; }
    if (had.some((x) => covers(x, y))) return false;
    const left = had.filter((x) => !covers(y, x));
    this.size += left.length + 1 - had.length;
    this.m.set(y.key, [...left, y]);
    return true;
  }
  has(y: Cfg): boolean { return !!this.m.get(y.key)?.includes(y); }
  list(): Cfg[] { return [...this.m.values()].flat(); }
}

/** Where a set is asked for, and what the trace says of it */
export interface Ask {
  e: number; s: number;
  /** the number of the question: what is found for it comes after what was found for those before */
  turn: number;
  /** the other conversations of the port that the component is in */
  others: number;
  /** how many values `new` has made */
  news: number;
  /** the key of the conversation is used (`key fresh`) */
  used: boolean;
  /** an entry from here on says what became of this message, or counts its copies */
  settled(tag: string): boolean;
  counted(tag: string): boolean;
  /** the message was sent in this entry, whose outputs are still to leave */
  held(tag: string): boolean;
  /** what an opening uses of the room of its port, where others may be in its way */
  opens?: { r: number; n: number };
  /** it is asked only whether the conversation can leave the room of another: nothing opens */
  shut?: true;
  /** the actions worth trying, where the trace to come is used to choose them: what is found so is checked as any other, and where
   *  nothing is found all are tried */
  worth?(y: Cfg, a: Hidden): boolean;
}
/** More configurations than the limit, or more `moves` of the timelines: nothing is concluded */
export class TooMany extends Error { constructor(readonly moves?: true) { super(); } }

export class Sets {
  private readonly blank: State;
  /** `quiet`: the step function of the same service without its properties and goals, which takes the actions here: a message here has its tag for a value, and no
   *  property is to read that */
  constructor(readonly sem: Semantics, private readonly quiet: Semantics, private readonly limit: number) {
    const r = quiet.initial({ key: "#" });
    if (r.k !== "ok") throw new Error("internal error: no initial state");
    // (no action of a peer or of the network reads a date: the run that it is of has begun)
    const { dk: _dk, ...s } = r.state;
    this.blank = { ...s, v: {} };
  }
  private brokerOf(p: RPort): { deadLetter?: number } | undefined { const b = this.sem.service.broker; return b && Object.hasOwn(b, p.name) ? b[p.name] : undefined; }
  broker(i: number): boolean { return !!this.brokerOf(this.sem.ports[i]); }
  /** Whether an opening of the peer that waits may find less room on port `i`: what a broker gives up on needs none, a copy of a message takes some and asks for none, and so does a conversation
   *  that the component opens. Elsewhere each opening asks for its room, with those before it in the port (3.2, Lemma D) */
  early(i: number): boolean {
    if (this.sem.kind[i] !== "keyed") return false;
    const { contract: { trans, initial } } = this.sem.ports[i], first = [...trans.get(initial)!.keys()];
    return this.broker(i) || (first.some((dm) => dm[0] === "?") && first.some((dm) => dm[0] === "!"));
  }
  /** Whether `y` takes room of its port while the component is not in it: what may keep the peer from opening another */
  inWay(i: number, y: Cfg): boolean { return !!y.c && y.c.o === 0 && (!this.broker(i) || y.c.ci.length > 0); }

  first(q: Place): Cfg {
    const p = this.sem.ports[q.i].contract.initial;
    const c: Conv | null = this.sem.kind[q.i] === "plain" ? { k: null, o: 1, mv: p, ev: p, ci: [], co: [], last: null } : null;
    return normal({ c, dd: [], fates: [], copies: [], late: [], met: [], born: [], sent: [], use: [], from: null, items: [] });
  }

  /** `S` with the conversation of `q` as `y` has it */
  put(S: State, q: Place, y: Cfg): State {
    const { i, k } = q, c = y.c, at = <T>(xs: T[], x: T): T[] => xs.map((z, n) => (n === i ? x : z));
    const n: State = { ...S, fb: this.sem.faults.map((f, x) => (f.n === "any" ? -1 : f.n - (y.use[x] ?? 0))) };
    if (y.dd.length || S.dd) n.dd = [...(S.dd ?? []), ...y.dd];
    if (this.sem.kind[i] === "plain") return { ...n, mv: at(S.mv, c!.mv), ev: at(S.ev, c!.ev), ci: at(S.ci, c!.ci), co: at(S.co, c!.co), last: at(S.last, c!.last) };
    const cs = S.cv![i], x = cs.findIndex((z) => z.k === k);
    return { ...n, cv: at(S.cv!, x >= 0 ? (c ? cs.map((z, m) => (m === x ? c : z)) : cs.filter((_z, m) => m !== x)) : c ? [...cs, c] : cs) };
  }
  /** the conversation of `q` in `S`, and its records */
  get(S: State, q: Place): { c: Conv | null; dd: Ded[] } {
    const { i, k } = q, dd = (S.dd ?? []).filter((r) => r.p === i && r.k === k);
    if (this.sem.kind[i] === "plain") return { c: { k: null, o: 1, mv: S.mv[i], ev: S.ev[i], ci: S.ci[i], co: S.co[i], last: S.last[i] }, dd };
    return { c: S.cv![i].find((c) => c.k === k) ?? null, dd };
  }
  /** `S` with the conversations that the component is in, and nothing of their peers */
  bare(S: State): State {
    const { dd: _dd, ...n } = S, none = S.ci.map(() => []);
    return { ...n, ev: [...S.mv], ci: none, co: none, last: S.last.map(() => null), fb: [...this.blank.fb], ...(S.dd ? { dd: [] } : {}), ...(S.uk ? { uk: S.uk.map(() => []) } : {}),
      ...(S.cv ? { cv: S.cv.map((cs) => cs.filter((c) => c.o === 1).map((c) => ({ k: c.k, o: 1 as const, mv: c.mv, ev: c.mv, ci: [], co: [], last: null, ...(c.te !== undefined ? { te: c.te } : {}) }))) } : {}) };
  }

  /** The fault budgets that a step left, as what was used of them */
  spent(S: State, use: number[]): number[] {
    const out = [...use];
    this.sem.faults.forEach((f, x) => { if (f.n !== "any") out[x] = f.n - S.fb[x]; });
    return out;
  }

  /** Every configuration that the peer and the network may reach from `X` by what no entry shows */
  closure(q: Place, X: readonly Cfg[], ask: Ask): Cfg[] {
    const set = new Cfgs(), todo: Cfg[] = [];
    for (const x of X) if (set.add(x)) todo.push(x);
    for (let at = 0; at < todo.length; at++) {
      const y = todo[at];
      if (at > 0 && !set.has(y)) continue;
      for (const a of this.actions(q, y, ask)) for (const z of this.after(q, y, a, ask)) if (set.add(z)) todo.push(z);
      if (set.size > this.limit) throw new TooMany();
    }
    return set.list();
  }

  private actions(q: Place, y: Cfg, ask: Ask): Hidden[] {
    const p = this.sem.ports[q.i], { contract: ct } = p, c = y.c, out: Hidden[] = [], bk = this.broker(q.i);
    const left = (kind: "loss" | "dup" | "reorder") => this.sem.faults.some((f, x) => f.kind === kind && f.ports.includes(q.i) && (f.n === "any" || (y.use[x] ?? 0) < f.n));
    if (!c || (!c.rd && c.ci.filter((m) => !m.d).length < ct.queue)) {
      const send = Semantics.peerSendDir(p);
      for (const [dm] of ct.trans.get(c ? c.ev : ct.initial)!) if (dm[0] === send) out.push({ type: "env_send", msg: dm.slice(1) });
    }
    if (c) {
      const may = (m: Msg) => !ask.held(tagOf(m)), skip = ct.orderNone || left("reorder");
      c.co.forEach((m, index) => { if (may(m) && (!index || skip)) out.push({ type: "env_receive", ...(index ? { index } : {}) }); });
      if (left("loss")) c.ci.forEach((_m, index) => out.push({ type: "lose", queue: "to_component", index }));
      c.co.forEach((m, index) => { if (may(m) && (left("loss") || (m.l && (!index || ct.orderNone)))) out.push({ type: "lose", queue: "from_component", index }); });
      if (left("dup")) {
        c.ci.forEach((m, index) => { if (!m.d) out.push({ type: "dup", queue: "to_component", index }); });
        c.co.forEach((m, index) => { if (!m.d && may(m)) out.push({ type: "dup", queue: "from_component", index }); });
        if (p.provided && c.last) out.push({ type: "resend" });
      }
      if (bk && c.rd) {
        out.push({ type: "redeliver" });
        if (c.rd.l && !c.rd.g) {
          if (c.o === 1 || c.ci.length) for (const ack of y.late.length ? y.late : [undefined]) out.push({ type: "env_receive", late_ack: "taken", ...(ack !== undefined ? { ack } : {}) });
          if (c.co.length && !c.co[0].g && may(c.co[0]) && left("reorder")) out.push({ type: "env_receive", late_ack: "passed" });
        }
      }
    }
    return ask.worth ? out.filter((a) => ask.worth!(y, a)) : out;
  }

  /** what `a` makes of `y`: nothing where it is not enabled */
  private after(q: Place, y: Cfg, a: Hidden, ask: Ask): Cfg[] {
    const { sem } = this, p = sem.ports[q.i], plain = sem.kind[q.i] === "plain", c = y.c;
    const key = sem.kind[q.i] === "keyed" ? { key: q.k! } : {};
    const S0: State = { ...this.blank };
    if (!plain) {
      S0.ik = sem.kind[q.i] === "inst" ? q.k! : this.blank.ik;
      S0.cv = this.blank.cv!.map((_cs, n) => (n === q.i ? Array.from({ length: ask.others }, (_x, m): Conv => ({ k: `!${m}`, o: 1, mv: p.contract.initial, ev: p.contract.initial, ci: [], co: [], last: null })) : []));
      if (ask.used) S0.uk = this.blank.uk!.map((_ks, n) => (n === q.i ? [q.k!] : []));
    }
    const S = this.put(S0, q, y);
    let act: Action, item: Item = { e: ask.e, s: ask.s, act: a, turn: ask.turn };
    if (a.type === "env_send") {
      const fields = p.contract.messages.get(a.msg)!.fields, by = p.from?.allow.find((x) => x.ev === `?${a.msg}`)?.by;
      const none: Value[] = fields.map(() => null);
      if (by && by !== "any") none[none.length - 1] = by[0];
      act = { type: "env_send", port: p.name, ...key, msg: a.msg, values: [`?${y.born.length}`, ...none] };
    } else if (a.type === "env_receive") act = { type: "env_receive", port: p.name, ...key, ...(a.index ? { index: a.index } : {}), ...(a.late_ack ? { late_ack: a.late_ack } : {}) };
    else act = { ...a, port: p.name, ...key };
    let r;
    try { r = this.quiet.step(S, act); } catch (x) {
      if (x instanceof TypeError || x instanceof RangeError || /^internal error/.test((x as Error).message)) throw x;
      return [];
    }
    // (a broker that gives a message up is seen: its dead letter is a step)
    if (r.k !== "ok" || r.events.length) return [];
    const now = this.get(r.state, q), use = this.spent(r.state, y.use);
    const opens = a.type === "env_send" || a.type === "redeliver" ? (this.broker(q.i) ? !c || c.o === 0 : !c) : false;
    if (opens && ask.shut) return [];
    // (a message that waits with the adapter takes room from the next one of its own conversation, unless the broker keeps it)
    if (opens && ask.opens) use[ask.opens.r] = Math.max(use[ask.opens.r] ?? 0, ask.opens.n + (c && !c.rd && c.ci.length ? 1 : 0));
    let fates = y.fates, copies = y.copies, late = y.late;
    const fate = (tag: string, f: Fate) => { if (ask.settled(tag) && !fates.some((x) => x[0] === tag && x[1] === f)) fates = [...fates, [tag, f] as [string, Fate]].sort(); };
    if (a.type === "env_receive") {
      if (a.late_ack === "taken") {
        if (a.ack !== undefined) {
          if (y.fates.some(([t, f]) => t === a.ack && f === "x")) return [];
          fate(a.ack, "taken");
        }
      } else { const m = c!.co[a.index ?? 0]; fate(tagOf(m), m.g ? "over" : "taken"); }
    } else if (a.type === "lose" && a.queue === "from_component") {
      const m = c!.co[a.index], ends = !!m.l && (!a.index || !!p.contract.orderNone);
      if (itself(m)) fate(tagOf(m), ends ? "ended" : "lost");
      if (ends) late = [...late, tagOf(m)].sort();
    } else if (a.type === "dup" && a.queue === "from_component") {
      const t = tagOf(c!.co[a.index]);
      if (ask.counted(t)) copies = [...copies.filter((x) => x[0] !== t), [t, (copies.find((x) => x[0] === t)?.[1] ?? 0) + 1] as [string, number]].sort();
    }
    if (!now.c?.rd?.l) {
      if (late.length) fates = fates.filter(([t, f]) => f !== "x" || !late.includes(t));
      late = [];
    }
    const sends = a.type === "env_send";
    return [normal({ ...y, ...now, fates, copies, late, use, born: sends ? [...y.born, ask.news] : y.born, sent: sends ? [...y.sent, item] : y.sent, from: y, items: [item], binds: undefined, tried: undefined })];
  }
}
