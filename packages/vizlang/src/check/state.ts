// A global state of the search, and its compact encoding.
import { RService, RType, Value } from "../lang/typecheck.js";
import { Domains, IntItem, Slot } from "./domains.js";
import { Vars } from "./impl.js";
import { Reader, Writer } from "./store.js";

/** d = copy made by the network (duplication); copies do not use the sender's queue credit.
 *  A Msg is never changed after it is made, so states may share them. */
export interface Msg { m: string; a: Value[]; d?: 1 }

export interface GState {
  v: Vars;
  mv: string[]; // component-side protocol state, per port
  ev: string[]; // environment-side protocol state, per port
  ci: Msg[][]; // in flight to the component
  co: Msg[][]; // in flight from the component
  last: (Msg | null)[]; // last message the client sent (retransmission)
  loss: number;
  dup: number;
  /** property monitors: a number for the basic forms; [flag, count | values…] for the scoped, `each` and `respond` forms */
  mon: (number | Value[])[];
  goal: number[];
}

export function cloneState(s: GState): GState {
  return {
    v: { ...s.v },
    mv: s.mv.slice(),
    ev: s.ev.slice(),
    ci: s.ci.map((q) => q.slice()),
    co: s.co.map((q) => q.slice()),
    last: s.last.slice(),
    loss: s.loss,
    dup: s.dup,
    mon: s.mon.map((m) => (typeof m === "number" ? m : m.slice())),
    goal: s.goal.slice(),
  };
}

/** How a property monitor is kept: a number, or an array whose entries have these types (null: a flag or a count). */
export type MonitorLayout = { kind: "number" } | { kind: "array"; types: (RType | null)[] };

/**
 * Encodes a state as a short byte string and back. Every part of the state is a small number: a variable's value is
 * an index into a table of the values seen so far, a protocol state or a message name is its index in the contract.
 * The order of the parts is fixed: variables (in declaration order), the protocol states of each port, then for
 * each port the messages in flight to the component, those from the component and the client's last message,
 * then the fault counters, the property monitors and the goals.
 *
 * The values of the classes that the search renames (see domains.ts) are written in canonical form: in each class,
 * the first value met gets the first name, the next new value the next name, and so on (`#1`, `#2`… for an opaque
 * type; for an int class, the lowest numbers of the value's region; constants keep their value). Two states that
 * differ only by such a renaming have the same encoding, and two states are equal exactly when their canonical
 * encodings are equal.
 */
export class Codec {
  private codes = new Map<Value, number>([[null, 0]]);
  private values: Value[] = [null];
  private ports: { states: string[]; stateIdx: Map<string, number>; msgs: { name: string; types: RType[]; slots: Slot[] }[]; msgIdx: Map<string, number> }[];
  private varSlots: Slot[];
  private monSlots: Slot[][];
  /** per class: the renaming of the state being encoded, and per int item how many of its names are taken */
  private maps: Map<Value, Value>[];
  private taken: number[][];
  private items: IntItem[][];

  constructor(service: RService, private vars: { name: string; type: RType }[], private monitors: MonitorLayout[], private goals: number, private domains: Domains) {
    this.ports = service.ports.map((p, i) => {
      const states = [...p.contract.trans.keys()];
      const msgs = [...p.contract.messages.values()].map((m) => ({ name: m.name, types: m.fields.map((f) => f.type), slots: domains.fieldSlots[i].get(m.name)! }));
      return { states, stateIdx: new Map(states.map((s, i) => [s, i])), msgs, msgIdx: new Map(msgs.map((m, i) => [m.name, i])) };
    });
    this.varSlots = domains.varSlots;
    this.monSlots = domains.monitorSlots;
    this.maps = domains.classes.map(() => new Map());
    this.items = domains.classes.map((c) => (c.kind === "int" ? c.items : []));
    this.taken = this.items.map((it) => it.map(() => 0));
  }

  /** The canonical name of value `v` in place `slot`, in the state being encoded. */
  private canon(slot: Slot, v: Value): Value {
    if (slot.cls < 0 || v === null || v === undefined) return v;
    const m = this.maps[slot.cls];
    let r = m.get(v);
    if (r !== undefined) return r;
    const items = this.items[slot.cls];
    if (!items.length) r = `#${m.size + 1}`;
    else {
      let lo = 0, hi = items.length - 1, k = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const it = items[mid];
        const start = "c" in it ? it.c : it.r.lo;
        if (start <= (v as number)) { k = mid; lo = mid + 1; } else hi = mid - 1;
      }
      const it = k >= 0 ? items[k] : undefined;
      if (it && "c" in it && it.c === v) r = v;
      else if (it && "r" in it && (v as number) <= it.r.hi) r = it.r.lo + this.taken[slot.cls][k]++;
      else throw new Error(`internal error: the value ${JSON.stringify(v)} is outside every range of its class`);
    }
    m.set(v, r);
    return r;
  }

  /** Calls `f` for every renamed value of the state, in the order of the encoding. */
  private visit(s: GState, f: (slot: Slot, v: Value) => void) {
    this.vars.forEach((x, j) => f(this.varSlots[j], s.v[x.name] as Value));
    this.ports.forEach((p, i) => {
      for (const q of [s.ci[i], s.co[i]]) for (const m of q) { const sl = p.msgs[p.msgIdx.get(m.m)!].slots; m.a.forEach((a, k) => f(sl[k], a)); }
      const l = s.last[i];
      if (l) { const sl = p.msgs[p.msgIdx.get(l.m)!].slots; l.a.forEach((a, k) => f(sl[k], a)); }
    });
    this.monitors.forEach((lay, j) => { if (lay.kind === "array") (s.mon[j] as Value[]).forEach((x, k) => f(this.monSlots[j][k], x)); });
  }

  /** Per class, the values present in a state, in the order of the encoding. */
  present(s: GState): Value[][] {
    const out: Value[][] = this.maps.map(() => []);
    const seen = this.maps.map(() => new Set<Value>());
    this.visit(s, (slot, v) => {
      if (slot.cls < 0 || v === null || v === undefined || seen[slot.cls].has(v)) return;
      seen[slot.cls].add(v);
      out[slot.cls].push(v);
    });
    return out;
  }

  private code(v: Value | undefined): number {
    if (v === null || v === undefined) return 0;
    let c = this.codes.get(v);
    if (c === undefined) {
      if (typeof v === "number" && !Number.isFinite(v)) throw new Error(`invalid numeric value (${v}) in the state`);
      c = this.values.length;
      this.values.push(v);
      this.codes.set(v, c);
    }
    return c;
  }

  encode(s: GState, w: Writer) {
    if (this.domains.renames) {
      for (const m of this.maps) m.clear();
      for (const t of this.taken) t.fill(0);
    }
    this.vars.forEach((x, j) => w.u(this.code(this.canon(this.varSlots[j], s.v[x.name] as Value))));
    this.ports.forEach((p, i) => { w.u(p.stateIdx.get(s.mv[i])!); w.u(p.stateIdx.get(s.ev[i])!); });
    this.ports.forEach((p, i) => {
      for (const q of [s.ci[i], s.co[i]]) {
        w.u(q.length);
        for (const m of q) {
          const k = p.msgIdx.get(m.m)!;
          w.u(k * 2 + (m.d ? 1 : 0));
          const sl = p.msgs[k].slots;
          m.a.forEach((a, x) => w.u(this.code(this.canon(sl[x], a))));
        }
      }
      const l = s.last[i];
      if (!l) w.u(0);
      else {
        const k = p.msgIdx.get(l.m)!;
        w.u(k * 2 + (l.d ? 1 : 0) + 1);
        const sl = p.msgs[k].slots;
        l.a.forEach((a, x) => w.u(this.code(this.canon(sl[x], a))));
      }
    });
    w.u(s.loss);
    w.u(s.dup);
    this.monitors.forEach((lay, j) => {
      const m = s.mon[j];
      if (lay.kind === "number") w.u(m as number);
      else (m as Value[]).forEach((x, k) => w.u(this.code(this.canon(this.monSlots[j][k], x))));
    });
    for (const g of s.goal) w.u(g);
  }

  decode(buf: Uint8Array, start: number): GState {
    const r = new Reader(buf, start);
    const val = () => this.values[r.u()];
    const v: Vars = {};
    for (const x of this.vars) v[x.name] = val();
    const mv: string[] = [], ev: string[] = [];
    for (const p of this.ports) { mv.push(p.states[r.u()]); ev.push(p.states[r.u()]); }
    const ci: Msg[][] = [], co: Msg[][] = [], last: (Msg | null)[] = [];
    const msg = (p: Codec["ports"][number], c: number): Msg => {
      const t = p.msgs[c >> 1];
      const m: Msg = { m: t.name, a: t.types.map(() => val()) };
      if (c & 1) m.d = 1;
      return m;
    };
    for (const p of this.ports) {
      for (const q of [ci, co]) {
        const n = r.u();
        const list: Msg[] = [];
        for (let k = 0; k < n; k++) list.push(msg(p, r.u()));
        q.push(list);
      }
      const l = r.u();
      last.push(l === 0 ? null : msg(p, l - 1));
    }
    const loss = r.u(), dup = r.u();
    const mon = this.monitors.map((lay) => (lay.kind === "number" ? r.u() : lay.types.map(() => val())));
    const goal: number[] = [];
    for (let k = 0; k < this.goals; k++) goal.push(r.u());
    return { v, mv, ev, ci, co, last, loss, dup, mon, goal };
  }
}
