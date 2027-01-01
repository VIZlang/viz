// The values the environment can choose, and the classes of values the search may rename.
//
// The search is exact: every value of every type is possible. Two kinds of values are handled by renaming
// instead of by listing them all:
//
// - opaque values. A program can only move, store and compare them with == and != within their type, so what
//   matters in a state is which of its opaque values are equal, not which values they are. The environment
//   chooses among the values present in the state and one value that is not ("fresh").
// - int values that the program uses the same way. A value-flow analysis over the component, the messages and
//   the properties groups the int places (variables, message fields) whose values can meet: be assigned, sent,
//   received or compared. A group whose values are only moved, stored and compared with == and != against each
//   other or against constants is handled like an opaque type, with two differences: the constants of the
//   program stay fixed values, and the range of every int type in the group counts. The ranges and constants cut
//   the numbers into regions; values in one region pass the same range checks and equal the same constants, so
//   they can be renamed within the region. A fresh value exists in a region only while the region still has an
//   unused value.
//
// A group touched by < <= > >= or by + and - is not renamed: the environment chooses every value of the range.
import { EventRef, Expr, Stmt, propEvents } from "../lang/ast.js";
import { RComponent, RService, RType, Value, typeName } from "../lang/typecheck.js";

export interface Region { lo: number; hi: number }
/** In a renamed int class: a constant of the program (a fixed value) or a region of interchangeable values. */
export type IntItem = { c: number } | { r: Region };

export type ValueClass =
  | { kind: "opaque"; name: string }
  | { kind: "int"; items: IntItem[] };

/** A place in a state that holds a value, as the codec meets it: its class, or -1 when it is not renamed. */
export interface Slot { cls: number; type: RType }

/** Chooses a value that is not taken, for a class and (for ints) a region. */
export interface Fresh {
  opaque(cls: number, taken: Set<Value>): Value;
  int(cls: number, r: Region, taken: Set<Value>): number;
}

/** The fresh values of the search: the smallest value that is not taken. */
export const searchFresh: Fresh = {
  opaque(_cls, taken) {
    for (let k = 1; ; k++) if (!taken.has(`#${k}`)) return `#${k}`;
  },
  int(_cls, r, taken) {
    for (let v = r.lo; v <= r.hi; v++) if (!taken.has(v)) return v;
    throw new Error("internal error: no fresh value left in the region");
  },
};

/** Fresh values for a counterexample: an opaque value is never reused, so every new value has a new name. */
export class TraceFresh implements Fresh {
  private floor = new Map<number, number>();
  opaque(cls: number, taken: Set<Value>): Value {
    for (let k = (this.floor.get(cls) ?? 0) + 1; ; k++) if (!taken.has(`#${k}`)) return `#${k}`;
  }
  int(cls: number, r: Region, taken: Set<Value>) { return searchFresh.int(cls, r, taken); }
  /** after each step of the counterexample: the opaque values seen so far are not used again */
  saw(present: Value[][]) {
    present.forEach((vals, cls) => {
      for (const v of vals) {
        if (typeof v !== "string" || !v.startsWith("#")) continue;
        const k = Number(v.slice(1));
        if (Number.isInteger(k) && k > (this.floor.get(cls) ?? 0)) this.floor.set(cls, k);
      }
    });
  }
}


/**
 * The value classes of a service and its component. The places are numbered as the codec meets them: the
 * variables, then, per port and per message of its contract, the fields, then per property its monitor entries.
 */
export class Domains {
  readonly classes: ValueClass[] = [];
  readonly varSlots: Slot[];
  /** per port, per message name: the slots of its fields */
  readonly fieldSlots: Map<string, Slot[]>[];
  /** per property: the slots of its monitor entries (null for numbers that are not values) */
  readonly monitorSlots: Slot[][];
  /** int fields that the environment sends and whose every value is listed, with the reason (for messages) */
  readonly listedInFull: string[] = [];

  constructor(service: RService, comp: RComponent | null, monitorTypes: (RType | null)[][]) {
    // ---- union-find over the int places
    const parent: number[] = [];
    const ranges: Region[][] = [];
    const consts: Set<number>[] = [];
    const ordered: boolean[] = [];
    const added: boolean[] = [];
    const node = (range?: Region) => {
      const n = parent.length;
      parent.push(n); ranges.push(range ? [range] : []); consts.push(new Set()); ordered.push(false); added.push(false);
      return n;
    };
    const find = (n: number): number => { while (parent[n] !== n) { parent[n] = parent[parent[n]]; n = parent[n]; } return n; };
    const union = (a: number, b: number) => {
      a = find(a); b = find(b);
      if (a === b) return;
      parent[b] = a;
      ranges[a].push(...ranges[b]);
      for (const c of consts[b]) consts[a].add(c);
      ordered[a] ||= ordered[b];
      added[a] ||= added[b];
    };

    const fieldNode = new Map<string, number>(); // "contract msg index" -> node (int fields only)
    const fieldKey = (contract: string, msg: string, i: number) => `${contract}\u0000${msg}\u0000${i}`;
    for (const p of service.ports) {
      for (const m of p.contract.messages.values()) {
        m.fields.forEach((f, i) => {
          const k = fieldKey(p.contract.name, m.name, i);
          if (f.type.k === "int" && !fieldNode.has(k)) fieldNode.set(k, node({ lo: f.type.lo, hi: f.type.hi }));
        });
      }
    }
    const fieldOf = (port: string, msg: string, i: number) => {
      const p = service.portByName.get(port);
      return p ? fieldNode.get(fieldKey(p.contract.name, msg, i)) : undefined;
    };
    const varNode = new Map<string, number>();
    for (const v of comp?.vars ?? []) {
      if (v.type.k !== "int") continue;
      const n = node({ lo: v.type.lo, hi: v.type.hi });
      if (typeof v.init === "number") consts[n].add(v.init);
      varNode.set(v.name, n);
    }

    // ---- what an int expression is: a place (node) or a constant
    type Term = { n: number } | { c: number } | null;
    const flow = (n: number, t: Term) => {
      if (!t) return;
      if ("n" in t) union(n, t.n);
      else consts[find(n)].add(t.c);
    };
    const expr = (e: Expr, params: Map<string, number | undefined>): Term => {
      switch (e.k) {
        case "int": return { c: e.v };
        case "bool": case "none": case "new": case "dur": case "now": case "datelit": case "today": case "linenow": return null;
        // collections (F3) are checked by the 0.1 search, which does not use this analysis
        case "field": case "in": case "size": case "agg": return null;
        case "id": {
          if (params.has(e.name)) { const n = params.get(e.name); return n === undefined ? null : { n }; }
          const n = varNode.get(e.name);
          return n === undefined ? null : { n };
        }
        case "call": e.args.forEach((a) => expr(a, params)); return null;
        // F4 operators: checked by the 0.1 search, which does not use this analysis
        case "fn": e.args.forEach((a) => expr(a, params)); return null;
        case "un": {
          const t = expr(e.e, params);
          if (e.op === "not" || !t) return null;
          if ("c" in t) return { c: -t.c };
          added[find(t.n)] = true;
          return t;
        }
        case "bin": {
          const l = expr(e.l, params), r = expr(e.r, params);
          if (e.op === "and" || e.op === "or") return null;
          if (e.op === "+" || e.op === "-" || e.op === "*" || e.op === "/" || e.op === "%") {
            if ((e.op === "+" || e.op === "-") && l && r && "c" in l && "c" in r) {
              // exact, as the handler computes it (F4); a constant beyond the safe integers leaves the group unrenamed
              const v = e.op === "+" ? BigInt(l.c) + BigInt(r.c) : BigInt(l.c) - BigInt(r.c);
              if (v >= BigInt(-Number.MAX_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER)) return { c: Number(v) };
            }
            const n = node();
            added[n] = true;
            for (const t of [l, r]) if (t && "n" in t) union(n, t.n);
            return { n };
          }
          // a comparison: the two sides meet
          if (!l || !r) return null;
          const ord = e.op !== "==" && e.op !== "!=";
          if ("n" in l && "n" in r) union(l.n, r.n);
          else if ("n" in l && "c" in r) consts[find(l.n)].add(r.c);
          else if ("c" in l && "n" in r) consts[find(r.n)].add(l.c);
          if (ord) for (const t of [l, r]) if ("n" in t) ordered[find(t.n)] = true;
          return null;
        }
      }
    };
    const block = (stmts: Stmt[], params: Map<string, number | undefined>) => {
      for (const s of stmts) {
        if (s.k === "assign") {
          const t = expr(s.e, params);
          const n = varNode.get(s.name);
          if (n !== undefined) flow(n, t);
        } else if (s.k === "send") {
          s.args.forEach((a, i) => {
            const t = expr(a, params);
            const n = fieldOf(s.port, s.msg, i);
            if (n !== undefined) flow(n, t);
          });
        } else if (s.k === "if") {
          expr(s.cond, params);
          block(s.then, params);
          block(s.else, params);
        }
      }
    };
    for (const h of comp?.handlers.values() ?? []) {
      const params = new Map<string, number | undefined>();
      h.params.forEach((name, i) => params.set(name, fieldOf(h.port, h.msg, i)));
      block(h.body, params);
    }
    // properties: the fields that one name binds are compared with each other
    for (const pr of service.properties) {
      const p = pr.p;
      const events: EventRef[] = propEvents(p);
      const byName = new Map<string, number>();
      for (const e of events) {
        (e.binds ?? []).forEach((b, i) => {
          if (b === null) return;
          const n = fieldOf(e.port, e.msg, i);
          if (n === undefined) return;
          if (byName.has(b)) union(byName.get(b)!, n);
          else byName.set(b, n);
        });
      }
    }

    // ---- the classes
    const intClass = new Map<number, number>(); // root -> class (renamed int classes only)
    const classOfNode = (n: number): number => {
      const root = find(n);
      if (ordered[root] || added[root]) return -1;
      let c = intClass.get(root);
      if (c === undefined) {
        c = this.classes.length;
        this.classes.push({ kind: "int", items: intItems(ranges[root], consts[root]) });
        intClass.set(root, c);
      }
      return c;
    };
    const opaqueClass = new Map<string, number>();
    const classOfOpaque = (name: string) => {
      let c = opaqueClass.get(name);
      if (c === undefined) { c = this.classes.length; this.classes.push({ kind: "opaque", name }); opaqueClass.set(name, c); }
      return c;
    };
    const slot = (t: RType, n: number | undefined): Slot =>
      ({ cls: t.k === "opaque" ? classOfOpaque(t.name) : t.k === "int" && n !== undefined ? classOfNode(n) : -1, type: t });

    this.varSlots = (comp?.vars ?? []).map((v) => slot(v.type, varNode.get(v.name)));
    this.fieldSlots = service.ports.map((p) => {
      const m = new Map<string, Slot[]>();
      for (const msg of p.contract.messages.values()) m.set(msg.name, msg.fields.map((f, i) => slot(f.type, fieldOf(p.name, msg.name, i))));
      return m;
    });
    this.monitorSlots = service.properties.map((pr, j) => {
      const p = pr.p;
      const types = monitorTypes[j];
      if (p.k !== "respond" && !(p.k === "precedes" && p.each)) return types.map((t) => ({ cls: -1, type: t ?? { k: "bool" } }));
      const names = (p.a[0].binds ?? []).filter((b): b is string => b !== null);
      const e0 = p.a[0];
      return types.map((t, k) => {
        if (k === 0 || !t) return { cls: -1, type: t ?? { k: "bool" } };
        return slot(t, fieldOf(e0.port, e0.msg, e0.binds!.indexOf(names[k - 1])));
      });
    });

    // the int fields that the environment sends and that are listed in full
    service.ports.forEach((p, i) => {
      const envDir = p.provided ? "?" : "!";
      for (const msg of p.contract.messages.values()) {
        if (p.contract.msgDir.get(msg.name) !== envDir) continue;
        msg.fields.forEach((f, k) => {
          const s = this.fieldSlots[i].get(msg.name)![k];
          if (f.type.k === "int" && s.cls < 0 && f.type.hi - f.type.lo + 1 > 4) {
            this.listedInFull.push(`${p.name}${p.provided ? "?" : "!"}${msg.name}(${f.name}: ${typeName(f.type)}, ${f.type.hi - f.type.lo + 1} values)`);
          }
        });
      }
    });
  }

  get renames() { return this.classes.length > 0; }

  /**
   * Calls `f` with each argument list the environment can send for a message, one at a time and in a fixed order
   * (a message with wide fields has very many); when `f` returns false, no more lists are made. `present` holds,
   * per class, the values present in the state in the order the codec meets them. Within a message, a field may
   * take a value that an earlier field took fresh, or a new one. Every message has at least one list.
   */
  forEachChoice(slots: Slot[], present: Value[][], fresh: Fresh, f: (args: Value[]) => boolean | void) {
    const cur: Value[] = [];
    const extra: Value[][] = this.classes.map(() => []);
    /** true once `f` asked to stop */
    const rec = (k: number): boolean => {
      if (k === slots.length) return f(cur.slice()) === false;
      const s = slots[k];
      const take = (v: Value, isNew: boolean): boolean => {
        cur.push(v);
        if (isNew) extra[s.cls].push(v);
        const stop = rec(k + 1);
        if (isNew) extra[s.cls].pop();
        cur.pop();
        return stop;
      };
      if (s.cls < 0) {
        const t = s.type;
        if (t.k === "int") { for (let v = t.lo; v <= t.hi; v++) if (take(v, false)) return true; }
        else if (t.k === "bool") return take(false, false) || take(true, false);
        else if (t.k === "enum" || t.k === "duration") { for (const v of t.values) if (take(v, false)) return true; }
        else throw new Error("internal error: opaque values are always renamed");
        return false;
      }
      const c = this.classes[s.cls];
      const known = present[s.cls].concat(extra[s.cls]);
      if (c.kind === "opaque") {
        for (const v of known) if (take(v, false)) return true;
        return take(fresh.opaque(s.cls, new Set(known)), true);
      }
      const t = s.type as Extract<RType, { k: "int" }>;
      for (const it of c.items) {
        if ("c" in it) { if (it.c >= t.lo && it.c <= t.hi && take(it.c, false)) return true; continue; }
        const r = it.r;
        if (r.lo < t.lo || r.hi > t.hi) continue;
        const inR = known.filter((v) => typeof v === "number" && v >= r.lo && v <= r.hi);
        for (const v of inR) if (take(v, false)) return true;
        if (inR.length < r.hi - r.lo + 1 && take(fresh.int(s.cls, r, new Set(inR)), true)) return true;
      }
      return false;
    };
    rec(0);
  }
}

/** Cuts the numbers of the ranges into the constants (fixed values) and regions of interchangeable values. */
function intItems(ranges: Region[], consts: Set<number>): IntItem[] {
  const cuts = new Set<number>();
  for (const r of ranges) { cuts.add(r.lo); cuts.add(r.hi + 1); }
  for (const c of consts) { cuts.add(c); cuts.add(c + 1); }
  const xs = [...cuts].sort((a, b) => a - b);
  const items: IntItem[] = [];
  for (let k = 0; k + 1 < xs.length; k++) {
    const lo = xs[k], hi = xs[k + 1] - 1;
    if (consts.has(lo) && lo === hi) { items.push({ c: lo }); continue; }
    if (ranges.some((r) => r.lo <= lo && hi <= r.hi)) items.push({ r: { lo, hi } });
  }
  // a constant outside every range is still a value the program can hold
  for (const c of consts) if (!items.some((it) => "c" in it && it.c === c)) items.push({ c });
  return items.sort((a, b) => ("c" in a ? a.c : a.r.lo) - ("c" in b ? b.c : b.r.lo));
}
