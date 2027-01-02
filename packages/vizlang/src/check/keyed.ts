// The checker for programs that use the 0.1 forms of F1 and F2 (docs/design/0.1-language.md): keys and
// conversations, `per`, `max`, `key exchange`, `dedup`, `new`, `~Refused` events, `for each` and `first`.
//
// It is breadth-first search over the step function (src/run/step.ts), the semantics that `viz run` and the runtime
// run, with two reductions, both exact:
//   - renaming. A program can only move, store and compare opaque values (keys among them) with == and !=, so two
//     states that differ by a one-to-one renaming of their opaque values have the same futures, up to that renaming.
//     Each state is stored in canonical form: its opaque values renamed #1, #2, … in the order a fixed traversal meets
//     them, and the same for the ids of the messages of `dedup` ports. The environment chooses among the values
//     present in the state and one value that is not ("fresh"). Conversations are not sorted: the canonical form is
//     partial, two symmetric states may differ in the order of their conversations, which costs states and never
//     exactness.
//   - one instance. A `per` component is checked as one instance, with key #1: by the per-instance cutoff theorem
//     (docs/design/cutoff-proof.md), it has a violation if and only if the system with any number of instances has one. Two
//     differential tests compare this with 1, 2 and 3 instances (run-keyed.ts and run-instances.ts).
// A `for each k:` property is decided by a monitor that guesses its key: when a value of the key's type enters the
// state for the first time, the search tries both watching it from then on and not; one watched key at a time is
// enough, since a violation of "for every k" is a violation for one k.
//
// Integers are not renamed here: the environment chooses every value of an int field. The result has the shape of
// the 0.x checker's, and its counterexamples are `viz run` traces with `act`.
import { errorCode } from "../codes/index.js";
import { EventSet, eventText } from "../lang/ast.js";
import { RService, RType, Value, typeName } from "../lang/typecheck.js";
import { Clocks, datesOf, format, startBefore } from "../lang/dates.js";
import { gaps, ordOut, orderedIn } from "../lang/ordered.js";
import { Renderer } from "../run/render.js";
import { Action, Conv, Ded, MAX_EXTERNAL_CALLS, Memo, Msg, Semantics, State, StepResult, entryTimersOf, opaqueIn, readLimitText, termText, ticksOf } from "../run/step.js";
import { comesBack, MISSES, realRun } from "./waiting.js";
import { run as runTrace } from "../run/run.js";
import { BeyondExact, EXACT, Zone, ZoneTable, le } from "./dbm.js";
import { Atom, ClockOp, TraceStep, ZoneClock, alarmAllowed, dividable, elapse, handlesOf, normalize, renameHandles, solveTrace, splitDiagonal, storedInstants, timeConstants, timeSlots } from "./timed.js";
import { Acceleration, CheckOptions, CheckResult, DEFAULT_MAX_STATES, MAX_STEP_RUNS, Step, cutResult } from "./explore.js";
import { ComponentImpl, isOwnComponent } from "./impl.js";
import { layerB } from "./brokers.js";
import { Skip, cycleOf, delayOf, jump, periodsOf, sameRun, skipped, tail, worthATail } from "./accelerate.js";
import { Chain, type Place, rounds, wayBack } from "./standing.js";
import { StateStore, encodingHooks, omitted, sameJson } from "./encode.js";
import { ParMerged, ParWorkerApi, StateLimit, parallelSearch, programKey } from "./par.js";
import { Choices, LineOp, LineZoneClock, MAX_CONSTANT, PathStep, canonical as lineCanonical, emptyZones, lineConstants, solveLines, storeZone, zoneOf } from "./lines.js";

type Kind = Extract<CheckResult, { result: "violation" }>["kind"];

/** The ranks of the ordered values of a state, `ow` + 1 apart: not of those it forgot (`fg`), which no stored form has. */
const ranksOf = (s: State, ow: number) => new Map(orderedIn(s.fg ? { ...s, fg: null } : s).map((v, r) => [v, `~${r * (ow + 1)}`]));

/** A state in canonical form: opaque values and message ids renamed by first occurrence. `values` lists the
 *  original values in that order. The entries of a map or a set (F3, `colls`: the names of those variables) are
 *  sorted first, by their content with each opaque value replaced by its canonical name if it has one already, else
 *  by "unnamed"; ties keep their place. The order of a collection changes nothing that can happen next (a `for`
 *  or an aggregate whose body does not commute is explored in every order, and any other
 *  gives the same result in each: docs/spec.md, "What the checker explores with collections"), so a sorted state is
 *  equivalent; ties make the form partial, which costs states and never exactness. */
export function canonical(s: State, colls: ReadonlySet<string> = new Set(), ow = 0, order?: ListOrder): { key: string; values: string[] } {
  const vmap = new Map<string, string>();
  const imap = new Map<number, number>();
  // F6: ordered values renamed by their rank in the state, equal values sharing one, ow + 1 apart so that the
  // environment's new values fit in each gap as integers
  const omap = ranksOf(s, ow);
  const rv = (x: unknown): unknown => {
    if (typeof x === "string" && x.startsWith("~")) return omap.get(x) ?? x;
    if (typeof x !== "string" || !x.startsWith("#")) return x;
    let y = vmap.get(x);
    if (!y) { y = `#${vmap.size + 1}`; vmap.set(x, y); }
    return y;
  };
  const rid = (id: number) => {
    let y = imap.get(id);
    if (y === undefined) { y = imap.size + 1; imap.set(id, y); }
    return y;
  };
  const rm = (m: Msg | null): Msg | null => {
    if (!m) return null;
    const o: Msg = { m: m.m, a: m.a.map(rv) as Value[] };
    if (m.d) o.d = 1;
    if (m.id !== undefined) o.id = rid(m.id);
    if (m.g) o.g = 1;
    if (m.l) o.l = 1;
    return o;
  };
  const v: Record<string, unknown> = {};
  // an own key '__proto__' (only in a state a host's own component builds: the language refuses the name) is
  // defined as data, as JSON.parse makes it; an assignment would set the prototype and leave it out of the key
  const put = (k: string, y: unknown) => { if (k === "__proto__") Object.defineProperty(v, k, { value: y, writable: true, enumerable: true, configurable: true }); else v[k] = y; };
  for (const [k, x] of Object.entries(s.v)) {
    if (!colls.has(k)) { put(k, rv(x)); continue; }
    put(k, sortEntries(x as unknown[], vmap, (y) => omap.get(y), false, order && (order.entries[k] = [])).map((e) => JSON.parse(JSON.stringify(e), (_k, y) => rv(y))));
  }
  const out: State = {
    v,
    mv: s.mv,
    ev: s.ev,
    ci: s.ci.map((q) => q.map((m) => rm(m)!)),
    co: s.co.map((q) => q.map((m) => rm(m)!)),
    last: s.last.map(rm),
    fb: s.fb,
    mon: s.mon.map((m) => (typeof m === "number" ? m : m.map(rv) as Value[])),
    goal: s.goal,
  };
  if (s.cv) {
    out.cv = s.cv.map((cs) => cs.map((c): Conv => ({
      k: rv(c.k) as Value, o: c.o, mv: c.mv, ev: c.ev, ci: c.ci.map((m) => rm(m)!), co: c.co.map((m) => rm(m)!), last: rm(c.last),
      ...(c.te !== undefined ? { te: c.te } : {}),
      ...(c.rd ? { rd: rm(c.rd)! } : {}),
      ...(c.nk !== undefined ? { nk: c.nk } : {}),
      ...(c.gu ? { gu: 1 as const } : {}),
    })));
  }
  if (s.ik !== undefined) out.ik = rv(s.ik) as Value;
  if (s.now !== undefined) { out.now = s.now; out.tm = s.tm; out.tc = s.tc; }
  if (s.dk) out.dk = s.dk;
  // F6b: the timelines; with the checker, their zones
  if (s.tl) out.tl = s.tl;
  if (s.dd) out.dd = s.dd.map((r): Ded => ({ p: r.p, k: rv(r.k) as Value, id: rid(r.id), r: r.r.map((m) => rm(m)!) }));
  // F7: the memo of the pure externals, renamed with the rest of the state and sorted: the order of its entries changes
  // nothing that can happen. A value that only the memo still holds (its conversation closed in this step) gets its name
  // here, in the order of the entries before they are sorted (docs/design/item11-timed.md, 3.3)
  if (s.px) {
    const px = s.px.map((m, i) => ({ i, m: { n: m.n, a: m.a.map(rv) as Value[], r: m.r } })).sort((a, b) => byText(a.m, b.m));
    out.px = px.map((x) => x.m);
    if (order) order.memo = px.map((x) => x.i);
  }
  // item 9, RR-K: the used keys, each elsewhere in the state (the memo included), so named already, and sorted: their order changes nothing
  if (s.uk) out.uk = s.uk.map((ks) => (ks.map(rv) as Value[]).sort());
  if (s.wk) out.wk = s.wk.map((ks) => (ks.map(rv) as Value[]).sort());
  if (s.wl) out.wl = s.wl;
  return { key: JSON.stringify(out), values: [...vmap.keys()] };
}

/** `s` with its `dedup` records in the order of the canonical names of their message ids, for the comparison of two states up to the order of those records. Each
 *  id has its name before the records are read: a record is kept only while its conversation, or its port, has a message of that id. */
function recordsInOrder(s: State, colls: ReadonlySet<string>, ow: number): State {
  if (!s.dd || s.dd.length < 2) return s;
  const named = (JSON.parse(canonical(s, colls, ow).key) as State).dd!;
  return { ...s, dd: s.dd.map((_r, i) => i).sort((a, b) => named[a].p - named[b].p || named[a].id - named[b].id).map((i) => s.dd![i]) };
}

/** The canonical name of the `k`-th opaque value, `#k` (k ≥ 1): the same text as the template. The names up to
 *  `OPAQUE_CACHED` come from a table of those made so far, so that the search does not build the text again (item
 *  11); a larger one, which a host's component can put in a state (any `#` and digits is an opaque value), is
 *  written each time, so the table never grows past that bound. */
const OPAQUE_CACHED = 4096;
const opaqueNames: string[] = [];
export function opaqueName(k: number): string {
  if (k >= OPAQUE_CACHED) return `#${k}`;
  let y = opaqueNames[k];
  if (y === undefined) { for (let j = opaqueNames.length; j <= k; j++) opaqueNames[j] = `#${j}`; y = opaqueNames[k]; }
  return y;
}
/** How many names the table of `opaqueName` holds (for its test). */
export const opaqueNamesCached = (): number => opaqueNames.length;

/** A renaming by first occurrence, emptied at the start of each encoding without being made again (item 11,
 *  docs/design/item11-target.md, 2.3): an entry is stamped with the encoding that numbered it, and an entry of an
 *  earlier encoding is no entry. Within one encoding, `name(x)` gives the number given to `x` before, or else the
 *  next number, `size + 1`; `get(x)` gives the number given to `x`, or 0. That is a `Map` made empty at the
 *  start, with `size + 1` as the next name, as `canonical` has it. */
class Renaming<K> {
  private readonly m = new Map<K, { g: number; y: number }>();
  private g = 0;
  /** the numbers given in this encoding */
  size = 0;
  reset(): void {
    this.g++;
    this.size = 0;
    // entries are kept from one encoding to the next for their values only: bounded
    if (this.m.size > 4096) this.m.clear();
  }
  name(x: K): number {
    let e = this.m.get(x);
    if (e === undefined) { e = { g: -1, y: 0 }; this.m.set(x, e); }
    if (e.g !== this.g) { e.g = this.g; e.y = ++this.size; }
    return e.y;
  }
  get(x: K): number { const e = this.m.get(x); return e !== undefined && e.g === this.g ? e.y : 0; }
}

/** `#1` … `#n`, in a new array. */
function opaqueNames1(n: number): string[] {
  const a: string[] = new Array(n);
  for (let i = 0; i < n; i++) a[i] = opaqueName(i + 1);
  return a;
}

/** The entries of a map or a set in the order of the canonical form: by their text with each opaque value replaced by
 *  its name so far (`vmap`), or "#?" when it has none yet, and each ordered value by its rank (`ord`); ties keep their
 *  place. Shared by `canonical` and `stateEncoder`. */
function sortEntries(xs: unknown[], vmap: { get(x: string): string | undefined }, ord: (y: string) => string | undefined, plain = false, order?: number[]): unknown[] {
  if (xs.length < 2) { if (order && xs.length) order.push(0); return xs.slice(); } // no order to find, so no text of the entry is needed
  const sortKey = plain ? (e: unknown) => entryText(e, vmap, ord) ?? "" : (e: unknown) => JSON.stringify(e, (_k, y) => (typeof y === "string" && y.startsWith("#") ? vmap.get(y) ?? "#?" : typeof y === "string" && y.startsWith("~") ? ord(y) : y));
  const items = xs.map((e, i) => ({ e, i, key: sortKey(e) }));
  items.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.i - b.i));
  if (order) for (const it of items) order.push(it.i);
  return items.map((it) => it.e);
}
/** The text `sortKey` above writes with JSON.stringify and its replacer, for a value of a program of the language (a JSON
 *  value, with undefined or a function where JSON leaves a property out or writes null): without a call per value. The
 *  self-check compares the two, since `canonical` keeps the other. Undefined where JSON.stringify gives undefined. */
function entryText(x: unknown, vmap: { get(x: string): string | undefined }, ord: (y: string) => string | undefined): string | undefined {
  if (typeof x === "string") {
    const c = x.charCodeAt(0);
    if (c === 35 /* # */) return `"${vmap.get(x) ?? "#?"}"`;
    const y = c === 126 /* ~ */ ? ord(x) : x;
    return y === undefined ? undefined : JSON.stringify(y);
  }
  if (typeof x === "number") return Number.isFinite(x) ? String(x) : "null";
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  let t = "";
  if (Array.isArray(x)) {
    for (let i = 0; i < x.length; i++) t += (i ? "," : "") + (entryText(x[i], vmap, ord) ?? "null");
    return `[${t}]`;
  }
  for (const k of Object.keys(x)) {
    const y = entryText((x as Record<string, unknown>)[k], vmap, ord);
    if (y !== undefined) t += `${t ? "," : ""}${JSON.stringify(k)}:${y}`;
  }
  return `{${t}}`;
}
/** Filled by `canonical`: for each collection of the state, and for its memo, the places that the entries had in it, in
 *  the order of the canonical form. */
interface ListOrder { entries: Record<string, number[]>; memo: number[] }
/** The order of the memo's entries (F7): by their text. Shared by `canonical` and `stateEncoder`. */
const byText = (a: unknown, b: unknown) => { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; };

/** The keys of a state in the stored form, and those of each kind of record in it (a conversation, a message, a record of a
 *  `dedup` port, an entry of the memo), in the order `canonical` writes them. */
const STATE_KEYS = ["v", "mv", "ev", "ci", "co", "last", "fb", "mon", "goal", "cv", "ik", "now", "tm", "tc", "dk", "tl", "dd", "px", "uk", "wk", "wl"];
const CONV_KEYS = ["k", "o", "mv", "ev", "ci", "co", "last", "te", "rd", "nk", "gu"];
const MSG_KEYS = ["m", "a", "d", "id", "g", "l"];
const DED_KEYS = ["p", "k", "id", "r"];
const MEMO_KEYS = ["n", "a", "r"];
/** For the self-check: a key of a state, or of a record in it, that its stored form does not keep, or undefined. The rest of
 *  a state is written whole, so no key of it is lost.
 *  `fg` is not kept on purpose (6.12 of item9-proof.md: only the replay of a counterexample notes it). */
function keyNotStored(s: State): string | undefined {
  const other = (xs: readonly (object | null | undefined)[], keys: readonly string[]) => { for (const x of xs) for (const k of Object.keys(x ?? {})) if (!keys.includes(k)) return k; return undefined; };
  const cs = s.cv?.flat() ?? [], ds = s.dd ?? [];
  return other([s], [...STATE_KEYS, "fg"]) ?? other(cs, CONV_KEYS) ?? other(ds, DED_KEYS) ?? other(s.px ?? [], MEMO_KEYS)
    ?? other([...s.ci.flat(), ...s.co.flat(), ...s.last, ...cs.flatMap((c) => [...c.ci, ...c.co, c.last, c.rd]), ...ds.flatMap((r) => r.r)], MSG_KEYS);
}
/** The encoder of the states (item 11, docs/design/item11-encoding.md, 3.2 and 4.3; with time, of their discrete part,
 *  docs/design/item11-timed.md): it writes into `w` the code of the JSON value of the canonical key,
 *  T(JSON.parse(canonical(s, colls, ow).key)), in one walk of `s` without building the renamed copy or its text, and returns the number of opaque values it named.
 *
 *  IT IS BOUND TO `canonical` ABOVE, line for line: the same fields in the same order, `rv` and `rid` called on the
 *  same values in the same order, entries of maps and sets sorted by `sortEntries` and the memo by `byText`, each
 *  value written as JSON.stringify writes it (a property whose value is undefined left out, an undefined element
 *  null). A field added to the state or to `canonical` must be added here too; the self-check of the search
 *  (VIZ_SELFCHECK_ENCODING=1, run on the corpus by test/encode-corpus.ts) and test/encode.ts catch a miss. */
export function stateEncoder(w: StateStore, colls: ReadonlySet<string>, ow: number): (s: State) => number {
  // the shapes, by the bits of the keys present: the state, a message, a conversation, a record of a dedup port
  const TOP = STATE_KEYS;
  const MSG = MSG_KEYS;
  const CONV = CONV_KEYS;
  const DED = DED_KEYS;
  const cache = (names: string[]) => {
    let ids = new Map<number, number>(), ep = w.epoch;
    return (bits: number): number => {
      // a worker of the parallel search takes back its tentative shapes between chunks: the ids cached are stale
      if (w.epoch !== ep) { ids = new Map(); ep = w.epoch; }
      let id = ids.get(bits);
      if (id === undefined) { id = w.shape(names.filter((_n, i) => bits & (1 << i))); ids.set(bits, id); }
      return id;
    };
  };
  const top = cache(TOP), msg = cache(MSG), conv = cache(CONV), ded = cache(DED);
  // sharing (docs/design/item11-sharing.md, 3.1): each field of the state is stored once in the sub-table of its
  // place in TOP, and the record holds its id; each conversation is stored once in sub-table T_CONV, and the field
  // `cv` holds a reference to it. Where to share was chosen by measurement (the note, section 2).
  w.fields(TOP);
  const T_CONV = TOP.length;
  // The state of one call, made once and reset at the start of each call (item 11, docs/design/item11-target.md, 2.3):
  // the renamings of the opaque values (`vn`) and of the message ids (`idn`), emptied, and the ranks `omap`, made
  // again when first needed for the state `cur`. A call runs to its end before the next one starts (nothing it calls
  // encodes a state), so each call sees what a call that made its own maps would see.
  const vn = new Renaming<string>();
  const idn = new Renaming<number>();
  // canonical's `vmap` as `sortEntries` reads it: the name of a value named so far, or undefined
  const vmap = { get: (x: string): string | undefined => { const k = vn.get(x); return k ? opaqueName(k) : undefined; } };
  let cur: State | null = null;
  // the ranks of the ordered values, as canonical's `omap`: made when first needed (orderedIn walks the state)
  let omap: Map<string, string> | null = null;
  const ord = (y: string) => (omap ??= ranksOf(cur!, ow)).get(y);
  const rv = (x: unknown): unknown => {
    if (typeof x === "string" && x.startsWith("~")) return ord(x) ?? x;
    if (typeof x !== "string" || !x.startsWith("#")) return x;
    return opaqueName(vn.name(x));
  };
  const rid = (id: number) => idn.name(id);
  // rm: { m, a: renamed, d: 1 when m.d, id: renamed when m.id is defined, g: 1 when m.g, l: 1 when m.l }, or null
  const rm = (m: Msg | null): void => {
    if (!m) { w.nul(); return; }
    const hasId = m.id !== undefined;
    w.obj(msg((omitted(m.m) ? 0 : 1) | 2 | (m.d ? 4 : 0) | (hasId ? 8 : 0) | (m.g ? 16 : 0) | (m.l ? 32 : 0)));
    if (!omitted(m.m)) w.json(m.m);
    const a = m.a;
    w.arr(a.length);
    for (let i = 0; i < a.length; i++) w.json(rv(a[i]));
    if (m.d) w.num(1);
    if (hasId) w.num(rid(m.id!));
    if (m.g) w.num(1);
    if (m.l) w.num(1);
  };
  const list = (ms: (Msg | null)[]) => { w.arr(ms.length); for (const m of ms) rm(m); };
  const queues = (qs: Msg[][]) => { w.arr(qs.length); for (const q of qs) list(q); };
  return (s: State): number => {
    vn.reset();
    idn.reset();
    cur = s;
    omap = null;
    let a = 0;

    const timedNow = s.now !== undefined;
    w.obj(top(
      1 | (omitted(s.mv) ? 0 : 2) | (omitted(s.ev) ? 0 : 4) | 8 | 16 | 32 | (omitted(s.fb) ? 0 : 64) | 128 | (omitted(s.goal) ? 0 : 256) |
      (s.cv ? 1 << 9 : 0) | (s.ik !== undefined && !omitted(s.ik) ? 1 << 10 : 0) |
      (timedNow && !omitted(s.now) ? 1 << 11 : 0) | (timedNow && !omitted(s.tm) ? 1 << 12 : 0) | (timedNow && !omitted(s.tc) ? 1 << 13 : 0) |
      (s.dk && !omitted(s.dk) ? 1 << 14 : 0) | (s.tl && !omitted(s.tl) ? 1 << 15 : 0) | (s.dd ? 1 << 16 : 0) | (s.px ? 1 << 17 : 0) | (s.uk ? 1 << 18 : 0) | (s.wk ? 1 << 19 : 0) | (s.wl ? 1 << 20 : 0)));
    // v: canonical keeps every own key, '__proto__' as data, so the encoder writes each as it is
    const vs = s.v as Record<string, unknown>;
    const ks = Object.keys(vs);
    a = w.mark();
    w.shapeStart();
    for (const k of ks) if (colls.has(k) || !omitted(vs[k])) w.key(k);
    w.obj(w.shapeId());
    for (const k of ks) {
      const x = vs[k];
      if (!colls.has(k)) { if (!omitted(x)) w.json(rv(x)); continue; }
      const es = sortEntries(x as unknown[], vmap, ord, true);
      w.arr(es.length);
      // JSON.parse(JSON.stringify(e), (_k, y) => rv(y)): rv on each string in the order of the text
      for (const e of es) {
        if (omitted(e)) throw new Error("internal error: an entry of a collection is not a JSON value");
        w.json(e, rv);
      }
    }
    w.field(0, a);
    if (!omitted(s.mv)) { a = w.mark(); w.json(s.mv); w.field(1, a); }
    if (!omitted(s.ev)) { a = w.mark(); w.json(s.ev); w.field(2, a); }
    a = w.mark(); queues(s.ci); w.field(3, a);
    a = w.mark(); queues(s.co); w.field(4, a);
    a = w.mark(); list(s.last); w.field(5, a);
    if (!omitted(s.fb)) { a = w.mark(); w.json(s.fb); w.field(6, a); }
    a = w.mark();
    w.arr(s.mon.length);
    for (const m of s.mon) {
      if (typeof m === "number") { w.num(m); continue; }
      w.arr(m.length);
      for (let i = 0; i < m.length; i++) w.json(rv(m[i]));
    }
    w.field(7, a);
    if (!omitted(s.goal)) { a = w.mark(); w.json(s.goal); w.field(8, a); }
    if (s.cv) {
      a = w.mark();
      w.arr(s.cv.length);
      for (const cs of s.cv) {
        w.arr(cs.length);
        for (const c of cs) {
          const ca = w.mark();
          w.obj(conv((omitted(c.k) ? 0 : 1) | (omitted(c.o) ? 0 : 2) | (omitted(c.mv) ? 0 : 4) | (omitted(c.ev) ? 0 : 8) | 16 | 32 | 64 |
            (!omitted(c.te) ? 128 : 0) | (c.rd ? 256 : 0) | (!omitted(c.nk) ? 512 : 0) | (c.gu ? 1024 : 0)));
          const k = rv(c.k);
          if (!omitted(k)) w.json(k);
          if (!omitted(c.o)) w.json(c.o);
          if (!omitted(c.mv)) w.json(c.mv);
          if (!omitted(c.ev)) w.json(c.ev);
          list(c.ci);
          list(c.co);
          rm(c.last);
          if (!omitted(c.te)) w.json(c.te);
          if (c.rd) rm(c.rd);
          if (!omitted(c.nk)) w.json(c.nk);
          if (c.gu) w.num(1);
          w.share(T_CONV, ca);
        }
      }
      w.field(9, a);
    }
    if (s.ik !== undefined) { const k = rv(s.ik); if (!omitted(k)) { a = w.mark(); w.json(k); w.field(10, a); } }
    if (timedNow) {
      if (!omitted(s.now)) { a = w.mark(); w.json(s.now); w.field(11, a); }
      if (!omitted(s.tm)) { a = w.mark(); w.json(s.tm); w.field(12, a); }
      if (!omitted(s.tc)) { a = w.mark(); w.json(s.tc); w.field(13, a); }
    }
    if (s.dk && !omitted(s.dk)) { a = w.mark(); w.json(s.dk); w.field(14, a); }
    if (s.tl && !omitted(s.tl)) { a = w.mark(); w.json(s.tl); w.field(15, a); }
    if (s.dd) {
      a = w.mark();
      w.arr(s.dd.length);
      for (const r of s.dd) {
        w.obj(ded((omitted(r.p) ? 0 : 1) | (omitted(r.k) ? 0 : 2) | 4 | 8));
        if (!omitted(r.p)) w.json(r.p);
        const k = rv(r.k);
        if (!omitted(k)) w.json(k);
        w.num(rid(r.id));
        list(r.r);
      }
      w.field(16, a);
    }
    if (s.px) {
      const xs = s.px.map((m) => ({ n: m.n, a: m.a.map(rv) as Value[], r: m.r })).sort(byText);
      a = w.mark();
      w.arr(xs.length);
      for (const x of xs) w.json(x);
      w.field(17, a);
    }
    if (s.uk) { a = w.mark(); w.json(s.uk.map((ks) => (ks.map(rv) as Value[]).sort())); w.field(18, a); }
    if (s.wk) { a = w.mark(); w.json(s.wk.map((ks) => (ks.map(rv) as Value[]).sort())); w.field(19, a); }
    if (s.wl) { a = w.mark(); w.json(s.wl); w.field(20, a); }
    return vn.size;
  };
}

/** The values the environment may choose for a field of each type: every value of a bool, an enum or an int range;
 *  for an opaque type, the values present in the state (in canonical order) and `fresh`, the values absent from it:
 *  as many as one action can bring in, so that a message may carry two new values at once. */
function choices(present: string[], fresh: string[], ordered: () => string[] = () => [], ow = 0, avoid: readonly string[] = []): (t: RType) => Value[] {
  const opaque = [...present, ...fresh];
  // F6: a value equal to a present one, or `ow` values in each gap between them. Made at the first field of an
  // ordered type (item 11): `ordered` reads the state expanded, which no step writes into, so it gives what it gave
  // before the expansion, and a program without ordered fields never walks the state for them
  let ordv: string[] | null = null;
  const ord = (): string[] => { if (!ordv) { const o = ordered(); ordv = [...o, ...gaps(o, ow, avoid).flat()]; } return ordv; };
  return (t) => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_, i) => t.lo + i);
      case "opaque": return opaque;
      case "ordered": return ord();
      case "duration": return t.values;
      // a date (F5b): every unit of the range
      case "date": return Array.from({ length: t.n }, (_, i) => i);
      // an instant in a message is chosen at its arrival (F5): in flight it has no value yet
      case "time": return [null];
      // F6b: a timeline field takes its value in its window when the message arrives
      case "timeline": return [null];
      case "map": case "set": return []; // a variable only: no message carries one
    }
  };
}

/** A duration in its largest whole unit: 86400000 is "1d", 1500 is "1500ms". */
/** A counterexample that its replay did not rebuild (an internal error, unless a replay that lists every run past a
 *  cut, or one by pairs, rebuilds it). */
class ReplayMiss extends Error {}
/** `viz run` does not give the rebuilt counterexample, or gives it with other names. */
class NotReproduced extends Error { /** an instant of the trace, as it is written, is read as the tick beside it, or a counter is near 2^53: the numbers may be why */ beside = false; }
/** The code of a failure's runtime_error (item 10), from the violating step's result, or of a read without a value in the state
 *  (item 9). */
function stepCode(g: Failure): ReturnType<typeof errorCode> {
  const r = g.step?.r;
  return r && r.k === "violation" ? errorCode(r) : g.coded ?? {};
}
/** The replay that lists every run past a cut met more cut runs than the state budget. */
class ReplayBudget extends ReplayMiss {}
/** A step has more runs than the search lists (MAX_STEP_RUNS); the message is the action. */
class StepRuns extends ReplayBudget {}
/** Item 7: ends the expansion that asks whether a state is pass-through, at the first other run. */
class OtherRun extends Error {}
/** Item 7: the expansion of the accelerated search's counterexample is past its bound. */
class TooManyPeriods extends Error {}
/** The most firings that the skips of one counterexample expand to, and the most characters of their steps (item7-proof.md,
 *  section 8, "The bound"). */
const MAX_PERIODS = 100_000, MAX_TEXT = 100_000_000;

export function dur(ms: number): string {
  for (const [u, k] of [["d", 86_400_000], ["h", 3_600_000], ["min", 60_000], ["s", 1000]] as const) if (ms !== 0 && ms % k === 0) return `${ms / k}${u}`;
  return `${ms}ms`;
}

const setName = (set: EventSet) => set.map(eventText).join(" or ");

/** The text of a property, as the checker shows it. */
export function describeProperty(pr: RService["properties"][number]): string {
  const p = pr.p;
  const scope = (p.k === "never" || p.k === "at_most") && p.scope
    ? (p.scope.k === "per" ? `per ${setName(p.scope.s)}: ` : p.scope.k === "after_until" ? `after ${setName(p.scope.s)} until ${setName(p.scope.t)}: ` : `after ${setName(p.scope.s)} for ${dur(p.scope.d)}: `)
    : "";
  const within = (p.k === "respond" || p.k === "precedes" || p.k === "at_most") && p.within !== undefined ? ` within ${dur(p.within)}` : "";
  const fe = pr.forEach ? `for each ${pr.forEach.name}: ` : "";
  switch (p.k) {
    case "never": return `${fe}${scope}never ${setName(p.e)}`;
    case "at_most": return `${fe}${scope}at_most ${p.n} ${setName(p.e)}${within}`;
    case "precedes": return `${fe}${p.first ? "first " : ""}${setName(p.a)} precedes ${p.each ? "each " : ""}${setName(p.b)}${within}`;
    case "after_never": return `${fe}after ${setName(p.a)} never ${setName(p.b)}`;
    case "respond": return `${fe}after ${setName(p.a)} respond ${setName(p.b)}${within}`;
    case "always": return `${fe}always ${termText(p.l)} ${p.cmp} ${termText(p.r)}`;
    case "only_if": return `${fe}${setName(p.b)} only if ${setName(p.c)}`;
  }
}

/** A violation met while expanding a state: the step that shows it (none for a check on the state), or, with time,
 *  the bound of a timed property that time passes (`alarm`). */
interface Failure {
  kind: Kind; property?: string; detail: string;
  step: { a: Action; full: Action; ext: boolean[]; tests: boolean[]; r: StepResult; lineOps?: LineOp[][] } | null;
  alarm?: { h: number; b: number };
  /** item 9: a read without a value in this state, its code */
  coded?: ReturnType<typeof errorCode>;
}

/** A successor: the state, the action and choices that make it, and with time its zone (`whole`: before the split on
 *  G*) and clock operations. */
interface Succ { n: State; a: Action; ext: boolean[]; r: Extract<StepResult, { k: "ok" }>; zone?: Zone; whole?: Zone; ops?: ClockOp[]; atoms?: Atom[]; lp?: PathStep }

/** The limit on the stretches a run with date clocks may start in, told before they are listed, or null. Engine E4 has it
 *  too (check/e4.ts). */
export function stretchesLimit(clocks: Clocks, maxStates: number) {
  const n = clocks.maxSegments();
  return n <= maxStates ? null : {
    result: "inconclusive" as const,
    reason: `a run starts in any of up to ${n} stretches of ${clocks.cs.map((c) => typeName(c as unknown as RType)).join(" and ")}, more than the state budget of ${maxStates} states; ` +
      `this is a resource limit, not a verdict: narrow the range or coarsen the unit, or raise it with --max-states <N> (command line) or the maxStates option (API)`,
    states: 0,
    max_states: maxStates, code: "limit.date_stretches" as const,
  };
}
type Inconclusive = Extract<CheckResult, { result: "inconclusive" }>;

/** The search. `worker`: internal, for a worker of the parallel search (par-worker.ts): the search is not run, and
 *  `worker` receives the store and the expansion of one state instead. `keepWaiting`: internal, the second search of `again`. */
export function exploreKeyed(service: RService, impl: ComponentImpl, opts: CheckOptions = {}, worker?: (api: ParWorkerApi) => void, keepWaiting = false): CheckResult {
  const maxStates = opts.maxStates ?? DEFAULT_MAX_STATES;
  const stepRuns = opts.stepRuns ?? Math.max(MAX_STEP_RUNS, opts.maxStates ?? 0);
  const runsReason = (e: StepRuns) => `one step (${e.message}) has more than ${stepRuns} runs, each an order of the entries of its loops and aggregates with a result for each call; ` +
    `this is a resource limit, not a verdict: give the collection a smaller max, or raise it with --max-states <N> above ${stepRuns} (command line) or the maxStates option (API)`;
  const t0 = Date.now();
  const ms = (): { ms?: number } => (opts.timing ? { ms: Date.now() - t0 } : {});
  const decl = impl.declaration();
  const per = decl.per;
  // F6b: in the checker a move is symbolic: forward by any whole amount, or back by 1 to R, on the timeline's zone
  const lined = !!decl.lines?.length;
  const sem = new Semantics(service, impl, { ...(per ? { per: per.type } : {}), timers: decl.timers ?? [], entryTimers: entryTimersOf(impl.variables()), ...(lined ? { moves: { forward: [1], back: [1] } } : {}), brokerSearch: true, keepWaiting });
  /** what makes the steps of `expand`: `sem`, or in the replay of a counterexample with `key fresh` the same semantics
   *  noting what it forgets (item9-proof.md, 6.12) */
  let stepper = sem;
  const lineC = lineConstants(service, decl);
  const lineK = lineC.K;
  const view = new Renderer(sem, impl.variables());
  const ports = service.ports;
  const describe = (name: string) => describeProperty(service.properties.find((x) => x.name === name)!);
  const timed = sem.timed;
  /** where the variables hold instants (time variables, and the instants and timers of map entries) */
  const slots = timeSlots(impl.variables());
  /** the maps and sets (F3), whose entries the canonical form sorts */
  const colls = new Set(impl.variables().filter((v) => v.type.k === "map" || v.type.k === "set").map((v) => v.name));
  const K = timed ? timeConstants(service, decl) : { shift: 0, M: 0, K: [] as number[] };
  // a run with date clocks starts in any stretch between their boundaries (F5b): more than the budget cannot be listed
  const long = sem.clocks && stretchesLimit(sem.clocks, maxStates);
  if (long) return { ...long, ...ms() };
  // a date field of a message the peer sends takes every unit of its range (F5b), in every combination with the
  // message's other date fields: more combinations than the state budget cannot be searched
  for (const p of ports) {
    const sent = new Set<string>();
    for (const tr of p.contract.trans.values()) for (const dm of tr.keys()) if (dm[0] === Semantics.peerSendDir(p)) sent.add(dm.slice(1));
    for (const m of sent) {
      const ds = p.contract.messages.get(m)!.fields.filter((f) => f.type.k === "date");
      const units = ds.reduce((n, f) => n * (f.type as Extract<RType, { k: "date" }>).n, 1);
      if (units > maxStates) {
        return {
          result: "inconclusive",
          reason: `${p.name}.${m} takes every unit of its date field${ds.length > 1 ? "s" : ""} ${ds.map((f) => `'${f.name}' (${typeName(f.type)})`).join(", ")}, ` +
            `${units} ${ds.length > 1 ? "combinations" : "units"}, more than the state budget of ${maxStates} states; ` +
            `this is a resource limit, not a verdict: narrow the range or coarsen the unit, or raise it with --max-states <N> (command line) or the maxStates option (API)`,
          states: 0,
          max_states: maxStates, code: "limit.date_units" as const,
          ...ms(),
        };
      }
    }
  }

  // item 9: every state evaluates each read for every value of its parameters of a fixed set of values: more
  // combinations than the state budget cannot be listed (those of opaque and ordered parameters grow with the values
  // of the state: `stateLimit`)
  const wide = sem.readsFixedOver(maxStates);
  if (wide) return { result: "inconclusive", reason: readLimitText(wide, maxStates), states: 0, max_states: maxStates, code: "limit.read_arguments" as const, ...ms() };

  /** The text of a violation of a step. */
  /** D6 (PO9): the first cut of the search, and the cut met while expanding the current state */
  let firstCut: string | null = null;
  /** The search prunes at a cut, and the counterexample's replay first does the same, so that it lists what the search
   *  listed. With collections the replay keeps their entries in insertion order, not sorted as the search's, so its
   *  runs of an action can come in another order, and the pruning can drop the run the search took. Only then
   *  (`violation`) it replays again listing every run past a cut, each a run of the program, ignoring the violations of
   *  the steps before the last (`others`); the cut runs it lists are bounded by the state budget (`cutRuns`). */
  let pruneCuts = true;
  let cutRuns = 0;
  /** The rebuild follows runs past the 12 results of a search: the last attempt, when the others met a cut. An aggregate whose
   *  body commutes is explored in one order, that of the stored state, where an entry's runtime error can come before the
   *  13th call; in the order of insertion, which `viz run` takes, the calls of the other entries can come first. `viz run`
   *  answers every call, so the violation is there, in a longer run. Those runs count in `cutRuns`. Only the violating step
   *  needs it (`follow`). */
  let uncut = false, metCut = false;
  /** Whether the search explores also the orders of the bodies that commute (`everyOrder`, for tests). A run in such an order is
   *  left out of the rebuild of a counterexample: `viz run` takes no choice for those bodies, and in the collection's order
   *  the same results would go to other entries. The order that it takes is one of those listed */
  let everyOrder = !!opts.everyOrder;
  const others = (): ((f: Failure) => boolean) | undefined => (pruneCuts && !unsures ? undefined : () => false); // (`unsures`: the search went on past a violation)
  let cutHere: string | null = null;
  const cutText = (s: State, a: Action, r: Extract<StepResult, { k: "cut" }>) =>
    `${view.actionText(s, a, r)}: the call ${r.name}(${r.args.map((v) => JSON.stringify(v)).join(", ")}) needs a result beyond the ${MAX_EXTERNAL_CALLS}th of the run`;
  const detailOf = (a: Action, r: Extract<StepResult, { k: "violation" }>): string => {
    const recv = r.events.find((e) => e.dir === "?");
    switch (r.kind) {
      case "property": return `property '${r.property}' (${describe(r.property!)}) was violated${r.message ? `: ${r.message}` : ""}`;
      case "missing_handler": return recv ? `the component received ${view.eventName(recv)}, which the protocol allows, and has no handler for it` : `the component has no handler for ${a.type}`;
      case "runtime_error": return `runtime error in handler ${recv ? `${recv.port}?${recv.msg}` : a.type === "timer" ? a.timer : a.port}${r.where ? ` (${r.where})` : ""}: ${r.message}`;
      case "send_outside_protocol": {
        const at = r.attempted!;
        return `the component sent ${view.eventName(at)}, which the protocol of '${at.port}' does not allow in its state`;
      }
      case "queue_full": {
        const at = r.attempted!;
        return `the component sent ${view.eventName(at)} with the outgoing queue of '${at.port}' full (queue ${service.portByName.get(at.port)!.contract.queue})`;
      }
      case "too_many_conversations": {
        const at = r.attempted!;
        const j = ports.findIndex((p) => p.name === at.port);
        return `the component opened a conversation on '${at.port}'${at.key !== undefined ? ` with key ${JSON.stringify(at.key)}` : ""} while ${sem.max(j)} were open, the port's max`;
      }
    }
    return r.kind;
  };

  /** item 9: what the environment gives with each read a property names */
  const readFieldsOf = () => ports.flatMap((p, i) => sem.readNames[i].map((r) => sem.readSent(p, r)));
  /** The most opaque values one peer's action brings in: the opaque fields of a message, and its key. */
  const width = Math.max(1, ...service.ports.flatMap((p, i) => [...p.contract.messages.values()]
    .filter((m) => p.contract.msgDir.get(m.name) === Semantics.peerSendDir(p))
    .map((m) => m.fields.filter((f) => f.type.k === "opaque").length + (sem.kind[i] === "keyed" ? 1 : 0))),
  ...readFieldsOf().map((fs) => fs.filter((f) => f.type.k === "opaque").length));
  /** F6: the most ordered values one peer's action brings in */
  const owidth = Math.max(0, ...service.ports.flatMap((p) => [...p.contract.messages.values()]
    .filter((m) => p.contract.msgDir.get(m.name) === Semantics.peerSendDir(p))
    .map((m) => m.fields.filter((f) => f.type.k === "ordered").length)),
  ...readFieldsOf().map((fs) => fs.filter((f) => f.type.k === "ordered").length));
  /** the peer messages with ordered fields: port, message, how many */
  const ordMsgs: [string, string, number, read?: true][] = service.ports.flatMap((p) => [...p.contract.messages.values()]
    .filter((m) => p.contract.msgDir.get(m.name) === Semantics.peerSendDir(p))
    .map((m): [string, string, number] => [p.name, m.name, m.fields.filter((f) => f.type.k === "ordered").length])
    .filter((x) => x[2] > 0));
  ports.forEach((p, i) => { for (const r of sem.readNames[i]) { const n = sem.readSent(p, r).filter((f) => f.type.k === "ordered").length; if (n) ordMsgs.push([p.name, r, n, true]); } });
  /** the values the environment may choose in `s` (`fr`: the fresh opaque ones) */
  const valuesOf = (s: State, fr: string[], present: string[] = canonical(s, colls, owidth).values) => choices(present, fr, () => orderedIn(s), owidth, s.fg?.filter((v) => v[0] !== "#"));
  /** `width` values absent from a state whose values are #1 … #top */
  const fresh = (top: number) => { const a: string[] = new Array(width); for (let k = 0; k < width; k++) a[k] = opaqueName(top + 1 + k); return a; };
  /** The `n` values present in the stored state `s`, in the order in which the search gives them to the choices: `#1` … `#n`
   *  without time; with time, and for a host's component, the order in which `canonical` meets them in `s`. The two are the
   *  same but where the memo of the pure externals alone holds two values: `canonical` named those in the order of the
   *  entries, which it then sorted (docs/design/item11-timed.md, 3.3). With at most one such value it is the last one named,
   *  so `canonical` is not needed to know the order. */
  const presentIn = (s: State, n: number): string[] =>
    host || (timed && n > 1 && s.px && s.px.length > 1 && opaqueIn({ ...s, px: null, uk: null, wk: null }).size < n - 1) ? canonical(s, colls, owidth).values : opaqueNames1(n);

  /** The successors of `s` (with zone `z`, with time) in a fixed order, through `sink`; or the first violation. Every
   *  combination of external results, of `for each` choices and of the sides of a guard on time is a separate
   *  successor. `ids` gives the handles of new clocks. */
  /** The successors of `s`, to `sink`, or the first failure. `want`: only a failing step it accepts ends the expansion
   *  (others are skipped), for the replay of a counterexample (see `violation`). */
  // the options of a step without a clock or timelines: one object for every step (Semantics.step only reads them)
  const lateText = (property: string) => `property '${property}' (${describe(property)}) was violated: the time passed without the response`;
  const plainStep = { fork: true } as const;
  /** `still`: what fires at the instant of `z`, before any time passes, and nothing else (`standing`) */
  const expand = (s: State, z: Zone | null, values: (t: RType) => Value[], sink: (x: Succ) => void, ids?: () => number, stop?: () => boolean, want?: (f: Failure) => boolean, still = false): Failure | null => {
    cutHere = null;
    let ze: Zone | null = null;
    if (still) ze = z;
    else if (timed) {
      // with time, a state is checked on arrival, before time passes (as `viz run` does)
      const sc = stateFailure(s);
      if (sc) return sc;
      ze = elapse(sem, s, z!);
      for (const x of sem.alarms(s)) {
        if (alarmAllowed(ze, x.h, x.b)) {
          return { kind: "property", property: x.property, step: null, alarm: { h: x.h, b: x.b }, detail: lateText(x.property) };
        }
      }
    } else if (sem.reads.size) {
      // item 9: with reads a state is checked on arrival too, as in `viz run`: a read is an action with an event, so it could
      // break a property where the run has already ended (and a read that has no value would fail)
      const c = stateFailure(s);
      if (c) return c;
    }
    for (const a of sem.enabled(s, values)) {
      if (still && nameOf(a) < 0) continue;
      const stack: { ext: boolean[]; watch: boolean[]; tests: boolean[]; order: number[] }[] = [{ ext: [], watch: [], tests: [], order: [] }];
      let runs = 0;
      while (stack.length) {
        const { ext, watch, tests, order } = stack.pop()!;
        // the choices, without the trailing false ones (a choice not listed is false) and the trailing 0 orders (a
        // choice not listed is 0)
        let w = watch.length;
        while (w > 0 && !watch[w - 1]) w--;
        let o = order.length;
        while (o > 0 && order[o - 1] === 0) o--;
        // (with no choice listed, a plain copy: spreading an empty object adds nothing; item 11)
        const act: Action = w || o ? { ...a, ...(w ? { watch: watch.slice(0, w) } : {}), ...(o ? { order: order.slice(0, o) } : {}) } : { ...a };
        let clk: ZoneClock | null = null;
        const clock = timed ? (_n: State) => (clk = new ZoneClock(ze!.copy(), tests, ids ?? (() => clk!.zone.freshId()))) : undefined;
        // F6b: the symbolic counter of each timeline, on the zones of the state
        const lc: { clocks: LineZoneClock[] } = { clocks: [] };
        const lines = lined ? (n: State) => {
          const ch = new Choices(tests);
          lc.clocks = sem.lines.map((_l, i) => new LineZoneClock(zoneOf(n, i), ch));
          return Object.fromEntries(sem.lines.map((l, i) => [l.name, lc.clocks[i]]));
        } : undefined;
        // with no choice made yet, the action itself: Semantics.step reads the choices as `a.watch ?? []` and
        // `a.order ?? []` (into Watch and Order, which only read them), an action of `enabled` has neither, and nothing
        // in step.ts writes into the action or the options. A copy of the action (of many shapes) per step was most of
        // the time of `expand` (item 11).
        // (the options as one literal, of one shape: Semantics.step reads each by its name, and one that is undefined or
        // false as one left out)
        const given = watch.length || order.length ? { ...a, watch, order } : a;
        const r = stepper.step(s, given, ext, !clock && !lines && !everyOrder && !uncut ? plainStep : { fork: true, everyOrder, clock, lines, uncut });
        if (r.k === "need_external") { stack.push({ ext: [...ext, true], watch, tests, order }, { ext: [...ext, false], watch, tests, order }); continue; }
        // D6 (PO9): a run that needs a 13th result is cut, and no other run of this action at this state is listed
        if (r.k === "cut") {
          cutHere ??= cutText(s, a, r);
          metCut = true;
          if (pruneCuts) stack.length = 0;
          else if (++cutRuns > maxStates) throw new ReplayBudget(`rebuilding the counterexample past a cut lists more than ${maxStates} cut runs`);
          continue;
        }
        if (r.k === "need_watch") { stack.push({ ext, watch: [...watch, true], tests, order }, { ext, watch: [...watch, false], tests, order }); continue; }
        if (r.k === "need_test") { stack.push({ ext, watch, tests: [...tests, true], order }, { ext, watch, tests: [...tests, false], order }); continue; }
        // every order of a `for` whose body does not commute; the collection's order first
        if (r.k === "need_order") { for (let i = r.n - 1; i >= 0; i--) stack.push({ ext, watch, tests, order: [...order, i] }); continue; }
        if (uncut && ext.length > MAX_EXTERNAL_CALLS && ++cutRuns > maxStates) throw new ReplayBudget(`rebuilding the counterexample past a cut lists more than ${maxStates} runs`);
        if (++runs > stepRuns) throw new StepRuns(a.type === "timer" ? `timer '${a.timer}' fires` : `${a.type}${"port" in a ? ` on '${a.port}'` : ""}`);
        if (r.k === "disabled") continue;
        // `a`: the action for the trace (a choice not listed is false); `full`: with every choice, for a forked rerun
        if (r.k === "violation") {
          const g: Failure = { kind: r.kind, property: r.property, detail: detailOf(act, r), step: { a: act, full: { ...a, watch, order }, ext, tests, r, ...(lined ? { lineOps: lc.clocks.map((x) => x.log) } : {}) } };
          if (want && !want(g)) continue;
          return g;
        }
        const c = clk as ZoneClock | null;
        if (lined) {
          // F6b: the zones after the step, then one successor per canonical piece (split on G*, extrapolated)
          r.state.tl!.z = lc.clocks.map((x) => storeZone(x.zone));
          const ops = lc.clocks.map((x) => x.log);
          for (const piece of lineCanonical(r.state, decl, sem.lines, lineK, !opts.noSplit)) {
            sink({ n: piece.state, a: act, ext, r: { ...r, state: piece.state }, lp: { ops, ren: piece.ren, atoms: piece.atoms } });
            if (stop?.()) break;
          }
          continue;
        }
        if (!c) { sink({ n: r.state, a: act, ext, r }); continue; }
        // with comparisons of two stored instants (D2): one successor per piece of the zone, in a fixed order
        const hs = storedInstants(r.state, slots);
        for (const p of splitDiagonal(c.zone, hs, opts.noSplit ? [] : K.K)) {
          sink({ n: r.state, a: act, ext, r, zone: p.zone, whole: c.zone, ops: c.log, atoms: p.atoms });
          if (stop?.()) break; // the state budget is spent: the result is inconclusive, the other pieces are not made
        }
      }
    }
    return timed ? null : stateFailure(s);
  };

  /** The checks on a state (the reads, obligation, deadlock). */
  const stateFailure = (s: State): Failure | null => {
    const c = sem.checkState(s);
    if (!c) return null;
    if (c.kind === "runtime_error") return { kind: "runtime_error", step: null, detail: `in this state ${c.message}${c.where ? ` (${c.where})` : ""}; a client may read it at any state`, coded: errorCode(c) };
    if (c.kind === "obligation") {
      const pr = service.properties.find((x) => x.name === c.property)!;
      const b = (pr.p as { b: EventSet }).b;
      return {
        kind: "obligation", property: c.property, step: null,
        detail: `property '${c.property}' (${describe(c.property)}) is still owed: with all clients quiet, nothing else can happen and the component has not done ${setName(b)}`,
      };
    }
    const owed = ports.flatMap((p, i) => {
      if (!p.provided) return [];
      const sts = sem.kind[i] === "plain" ? [s.mv[i]] : s.cv![i].filter((x) => x.o === 1).map((x) => x.mv);
      return sts.filter((st) => { const outs = [...p.contract.trans.get(st)!.keys()]; return outs.length && outs.every((k) => k[0] === "!"); })
        .map((st) => `'${p.name}' (state '${st}')`);
    });
    return { kind: "deadlock", step: null, detail: `nothing else can happen and the component still owes a response on ${owed.join(", ")}` };
  };

  /** With time, the normal form of a state: its discrete part (not a record yet) and its zone. */
  type Form = { state: State; zone: Zone };
  const formOf = (n: State, zone: Zone, atoms: Atom[] = []): Form => {
    const c = normalize(n, zone, slots, K, true, atoms);
    return orbit ? { ...c, state: orbit(c.state) } : c;
  };
  /** With time, the stored form of a successor: the record of its discrete part in `store` (docs/design/item11-timed.md;
   *  a new one is added to it: a record is not yet a state) with that part, its zone, both in normal form, and (item 7) the
   *  periods skipped before it. For the search only: the replay of a counterexample adds no record (`isStored`). */
  type Stored = Form & { d: number; skip?: Skip };
  const keyOf = (n: State, zone: Zone, atoms: Atom[] = []): Stored => {
    const c = formOf(n, zone, atoms);
    return { d: internState(c.state, -1, 0), state: c.state, zone: c.zone };
  };

  /** Item 3, layer B (item3-proof.md, 3.2): the state of the orbit of a successor that the search stores; null without */
  const orbit = layerB(service, impl, opts, (s) => canonical(s, colls, owidth));
  /** For tests (VIZ_SELFCHECK_BROKERS=1): Lemma B1 at every state the search expands (gate G4) */
  const selfOrbit = !!orbit && typeof process !== "undefined" && process.env?.VIZ_SELFCHECK_BROKERS === "1";

  // ---- the search: breadth-first; states are numbered in the order they are found
  const start = sem.initial();
  if (start.k !== "ok") return { result: "violation", kind: "runtime_error", detail: "error creating the initial state", steps: [], states: 0, ...ms() };
  const init = start.state;
  if (lined) init.tl!.z = emptyZones(sem.lines.length);
  // F6b: more diagonal constants than G* can split on, or constants beyond the zones' exact range
  if (lineC.tooMany) {
    return {
      result: "inconclusive",
      reason: `${lineC.tooMany}; this is a limit of the timeline zones in 0.1, not a verdict: narrow the int ranges or windows of the comparisons`,
      states: 0,
      max_states: maxStates, code: "limit.timeline_zones" as const,
      ...ms(),
    };
  }
  // a state is a record of `store` (item 11, docs/design/item11-encoding.md): the code of its canonical form, found again
  // by its bytes, decoded to be expanded, with the count of its opaque values, its predecessor and its successor number.
  // With time (docs/design/item11-timed.md) that is its discrete part: state `id` is the record `disc[id]` and the zone
  // `zones[id]`, with its predecessor in `parent` and its successor number in `how`
  const store = new StateStore();
  const disc: number[] = [];
  const zones: Zone[] = [];
  const parent: number[] = [];
  const how: number[] = [];
  /** item 7: the periods skipped on the way to a stored state, for its counterexample */
  const skips = new Map<number, Skip>();
  // for the tests of the parallel search: the store of the last search
  if (!timed && !worker && encodingHooks.keepStore) encodingHooks.lastStore = store;
  // a host's own component (any ComponentImpl the interpreter did not construct itself: a subclass, an object with
  // DslComponent.prototype, an instance whose init or run was replaced) may put in its
  // variables a value JSON writes another way (a Date, a toJSON, a class, a Proxy): for its states the store keeps
  // canonical's key text itself, as one string, so two states are one exactly when their texts are equal (each toJSON
  // called once, by that text, with its key), the state to expand is that text read back, and the values present come
  // from canonical, as before. The one-walk encoder and lemma 4.5 are for the programs of the language, whose states
  // hold JSON values only (checkValue on what enters a variable or a message, the checker's own choices for the rest).
  // Nothing of a host's component is inspected to tell it (isOwnComponent looks it up in a WeakSet first)
  const host = !isOwnComponent(impl);
  let hostKey: { key: string; values: string[] } | null = null;
  const encode = host ? (n: State): number => { hostKey = canonical(n, colls, owidth); store.json(hostKey.key); return 0; }
    : stateEncoder(store, colls, owidth);
  /** The stored record `r` (without time, state `r`), to expand. */
  const stored = (r: number): State => (host ? JSON.parse(store.decode(r) as string) : store.decode(r)) as State;
  const recordOf = (id: number) => (timed ? disc[id] : id);
  const count = () => (timed ? disc.length : store.size);
  const parentOf = (id: number) => (timed ? parent[id] : store.parent(id));
  const howOf = (id: number) => (timed ? how[id] : store.how(id));
  /** For tests (VIZ_SELFCHECK_ENCODING=1): the search keeps the canonical keys beside the store, and stops at the
   *  first decision where the two differ (membership, id, decoded text, count of values, expanded code, replay; with
   *  time, also the states added and their ids). `selfKeys`: the text of each record, `selfIndex` its inverse. */
  const selfCheck = typeof process !== "undefined" && process.env?.VIZ_SELFCHECK_ENCODING === "1";
  const selfKeys: string[] = [];
  const selfIndex = new Map<string, number>();
  const observe = encodingHooks.observe;
  const selfFail = (what: string, id: number): never => {
    throw new Error(`internal error: the encoding of states disagrees with the canonical keys (${what}, state ${id})`);
  };
  /** Without time, the state that is stored for `n`: `n`, or with layer B the one of its orbit (with time, `formOf` takes it).
   *  It may throw `OrbitBound`, so it is made before the store is written to. */
  const stands = (n: State): State => (orbit ? orbit(n) : n);
  /** The record of `n` in the store: an equal one, or a new one (`store.added`) with the predecessor `from` and the
   *  successor number `h`. */
  const internState = (n: State, from: number, h: number): number => {
    observe?.(n, colls, owidth);
    store.begin();
    const nv = encode(n);
    const id = store.intern(nv, from, h);
    if (selfCheck) checkRecord(n, nv, id);
    return id;
  };
  const checkRecord = (n: State, nv: number, id: number): void => {
    const extra = keyNotStored(n);
    if (extra !== undefined) selfFail(`a state has the key '${extra}', which its stored form leaves out`, id);
    // a host's state: the canonical result its encoding was made from (a toJSON may give another value if called again)
    const c = host ? hostKey! : canonical(n, colls, owidth);
    const known = selfIndex.get(c.key);
    if ((known === undefined) !== store.added) selfFail("membership", id);
    if (known !== undefined && known !== id) selfFail("id", id);
    if (!store.added) return;
    if (id !== selfKeys.length) selfFail("id", id);
    selfIndex.set(c.key, id);
    selfKeys.push(c.key);
    if (host ? store.decode(id) !== c.key : !sameJson(store.decode(id), JSON.parse(c.key))) selfFail("decoded text", id);
    if (!host && c.values.length !== nv) selfFail("count of values", id);
    // sharing (docs/design/item11-sharing.md): the stored form with each reference replaced by its sub-record is the
    // code of the key's JSON value (of the key text itself for a host's state), byte for byte
    const x = store.expand(id);
    store.begin();
    store.json(host ? c.key : JSON.parse(c.key));
    const t = store.written();
    if (x.length !== t.length || x.some((b, i) => b !== t[i])) selfFail("expanded code", id);
  };
  /** Whether `n` has the stored form of record `r` (equal codes, 4.4). */
  const sameAs = (n: State, r: number): boolean => {
    store.begin();
    encode(n);
    const same = store.equals(r);
    if (selfCheck && same !== ((host ? hostKey! : canonical(n, colls, owidth)).key === selfKeys[r])) selfFail("replay", r);
    return same;
  };
  /** with time: per record, the states with that discrete part, for inclusion (D3, decided for 0.1 on 2026-12-08): a zone
   *  inside a stored zone of the same discrete state adds nothing, since every successor of it is inside a
   *  successor of the stored one */
  const byRecord: number[][] = [];
  /** and the states of a record that has more than a few, found by their record and zone: a successor is most often a state
   *  already stored, and the scan for a zone around it is for the others */
  const exact = new ZoneTable(disc, zones, encodingHooks.constantHash);
  /** the zones that the scan compared (for the test of what it costs) */
  let scanned = 0;
  /** for the self-check, what the text keys kept: the keys of the states, and the states of each discrete text */
  const selfStates = new Set<string>(), selfDiscrete = new Map<string, number[]>();
  /** With time: adds a successor unless its zone is inside a stored zone of its discrete part (so also when the state
   *  is stored: a zone is inside an equal one). Returns the state that has it. */
  const add = (k: Stored, from: number, h: number): number => {
    const same = (byRecord[k.d] ??= []), id = disc.length;
    // (tests: offered for each successor that is not the same state as one stored)
    if (opts.discrete && !same.some((i) => zones[i].encode() === k.zone.encode())) opts.discrete.add(host ? store.decode(k.d) as string : JSON.stringify(store.decode(k.d)));
    let at = same.length > ZoneTable.FEW ? exact.find(k.d, k.zone) : -1;
    for (let i = 0; i < same.length && at < 0; i++) { scanned++; if (k.zone.within(zones[same[i]])) at = same[i]; }
    const known = at >= 0;
    if (selfCheck) {
      const text = selfKeys[k.d], key = `${text}|${k.zone.encode()}`, ids = selfDiscrete.get(text) ?? [];
      // what the text keys decided: a state with this key, or a zone around it among those with its discrete text
      if (known !== (selfStates.has(key) || ids.some((i) => k.zone.within(zones[i])))) selfFail("states of a discrete part", id);
      if (!known) { selfStates.add(key); ids.push(id); selfDiscrete.set(text, ids); }
    }
    if (known) return at;
    if (k.skip) skips.set(id, k.skip);
    same.push(id);
    disc.push(k.d);
    zones.push(k.zone);
    parent.push(from);
    how.push(h);
    if (same.length > ZoneTable.FEW) for (const i of same.length === ZoneTable.FEW + 1 ? same : [id]) exact.add(i);
    return id;
  };
  let transitions = 0;

  // ---- item 7 (docs/design/item7-proof.md): acceleration of periodic timers, with `opts.accelerate` only
  const accelerate = !!opts.accelerate && timed;
  /** the chains skipped (Theorem B), the firings of a cycle followed by a tail (Theorem A), and those taken as without
   *  acceleration (no tail: no lag, another deadline cuts it, or it starts beyond the constants) */
  let jumps = 0, tails = 0, stepped = 0;
  /** What stands for the successor `x` of state `id` (`s`, whose choices are `values`; `k`: its stored form) in the
   *  accelerated search, in order (section 7): `k` itself, unless `x` is a periodic cycle. Then, if its successor is
   *  pass-through, the first iterate where something else can happen, or nothing if there is none; otherwise `k` and,
   *  with a lag, the tail right after it, if the other deadlines leave room for it. */
  const accelerated = (id: number, s: State, values: (t: RType) => Value[], x: Succ, k: Stored): Stored[] => {
    const c = cycleOf({ a: x.a, ops: x.ops!, n: x.n, whole: x.whole! }, slots, opts.noSplit ? [] : K.K);
    // C1: the successor's discrete part is the state's
    if (!c || disc[id] !== k.d) return [k];
    /** pass-through: from the elapsed zone, no alarm can pass and the only run of any action is the cycle's */
    const pass = (z: Zone): boolean => {
      const outer = cutHere; // the expansion of `s` this one runs inside
      try {
        const f = expand(s, z, values, (y) => { if (!sameRun(y.a, y.ext, x.a, x.ext)) throw new OtherRun(); });
        return !f && cutHere === null;
      } catch (e) {
        if (e instanceof OtherRun) return false;
        throw e;
      } finally { cutHere = outer; }
    };
    const inv = sem.invariants(s).filter((y) => y.h !== c.h);
    // the new zone is normalized as every successor is (its handles are in canonical order already)
    const as = (z: Zone, m: number | null = null): Stored => ({ ...keyOf(k.state, z, x.atoms), skip: { c, m } });
    if (!pass(k.zone)) {
      // Theorem A needs a lag: without one the periods never meet (item7-proof.md O4)
      if (!(sem.lag > 0)) { stepped++; return [k]; }
      const t = worthATail(k.zone, c, sem.lag, K, inv) ? tail(k.zone, c, sem.lag, K, inv) : null;
      const next = t ? [k, as(t)] : [k];
      if (next.length > 1) tails++; else stepped++;
      return next;
    }
    const j = jump(k.zone, c, sem.lag, K.M, inv, pass);
    jumps++;
    return j ? [as(j.zone, j.m)] : [];
  };
  /** with acceleration, the key it adds to a result that is not a counterexample, when the search met a periodic cycle */
  const acceleration = (): { acceleration?: Acceleration } => (jumps || tails || stepped ? {
    acceleration: {
      jumps, tails, stepped,
      ...(stepped ? { note: `${sem.lag > 0
        ? "a period of a timer in which something else can happen (a message, a fault, another timer or timeout, the bound of a property) is not accelerated yet when another deadline comes before enough later periods to take together, or when they would start after every duration of the program"
        : "with a timer lag of 0 ms, a period of a timer in which something else can happen (a message, a fault, another timer or timeout, the bound of a property) is not accelerated yet"}: each such firing is explored one at a time, as without --accelerate` } : {}),
    },
  } : {});
  /** Q2 (b): once a chain was skipped or a tail was taken, a violation is reported by the search without
   *  acceleration, so that it is the one, and the counterexample, of that search (and by the reference search of brokers:
   *  NB fails for a search that accelerates, and `search` in the result says so). If that search stops at a limit first,
   *  the counterexample is the accelerated search's, marked so; past the bound of its periods there is none. */
  const plainViolation = (id: number, f: Failure, count: number): CheckResult => {
    const r: CheckResult = opts.ownTrace ? { result: "inconclusive", reason: "not run (ownTrace)", states: 0, max_states: maxStates }
      : exploreKeyed(service, impl, { ...opts, accelerate: false, brokers: undefined, discrete: undefined, stats: undefined });
    if (r.result === "violation" && r.kind !== "unreachable_goal") return opts.timing ? { ...r, ...ms() } : r;
    if (r.result !== "inconclusive" && mayMiss) return opts.timing ? { ...r, ...ms() } : r; // (no run gives the one of the accelerated search)
    if (r.result !== "inconclusive") throw new Error(`internal error: the accelerated search finds a violation (${f.kind}${f.property !== undefined ? ` of ${f.property}` : ""}) that the search without acceleration does not`);
    let why = "";
    try {
      const own = violation(id, f, count);
      if (own.result === "violation") {
        const a = acceleration().acceleration!;
        const note = `the counterexample is the one of the accelerated search, and a shorter one may exist: the search without acceleration, which gives the shortest, stopped first: ${r.reason}`;
        return { ...own, acceleration: { ...a, counterexample: "accelerated", note: a.note === undefined ? note : `${note}; ${a.note}` } };
      }
      if (own.result === "inconclusive") why = own.reason;
    } catch (e) {
      if (!(e instanceof TooManyPeriods)) throw e;
      why = e.message;
    }
    return {
      result: "inconclusive",
      reason: `the accelerated search found a violation (${f.kind}${f.property !== undefined ? ` of ${f.property}` : ""}) and gives no counterexample of it: ${why}; and the search without acceleration, which would give one, stopped before it: ${r.reason}`,
      states: count,
      max_states: maxStates, code: "limit.accelerated_trace" as const,
      ...ms(),
      ...acceleration(),
    };
  };
  /** The result when the search stops at a limit (`own`). After a jump or a tail, the search without acceleration may
   *  conclude with the same budget, so it runs then, and the result is its own; when it is `inconclusive` too,
   *  `acceleration` says what this search did and why it stopped (item7-proof.md, section 8, Proposition D). */
  /** The search is over: its tables are not kept beside those of the next one */
  const letGo = (): void => {
    const lists = [disc, zones, parent, how, byRecord, selfKeys], maps = [skips, selfIndex, selfStates, selfDiscrete];
    for (const x of lists) x.length = 0;
    for (const x of maps) x.clear();
    store.release();
    exact.release();
    if (opts.stats) opts.stats.kept = lists.reduce((a, x) => a + x.length, 0) + maps.reduce((a, x) => a + x.size, 0) + store.held() + exact.held();
  };
  const stopped = (own: Inconclusive): CheckResult => {
    if (!jumps && !tails) return own;
    if (opts.stats) opts.stats.again = true;
    letGo();
    const r: CheckResult = exploreKeyed(service, impl, { ...opts, accelerate: false, brokers: undefined, stats: undefined });
    const plain = opts.timing ? { ...r, ...ms() } : r;
    if (plain.result !== "inconclusive") return plain;
    const a = acceleration().acceleration!;
    const note = `the accelerated search stopped first, and this is the result of the search without acceleration, which ran then: ${own.reason}`;
    return { ...plain, acceleration: { ...a, note: a.note === undefined ? note : `${note}; ${a.note}` } };
  };
  const goalReached = service.goals.map(() => false);
  /** the first states with each goal reached */
  const goalAt: number[][] = service.goals.map(() => []);
  /** with time, the states whose way from the initial one has a message that comes back without its key */
  const byReturn = new Set<number>();
  /** how many violations no run gave (`real`): the search goes on past them, and claims no proof (`again`) */
  let unsures = 0;
  /** Where the search found a violation or a goal that no run gives (a broker delivers again a message whose key the search had forgotten):
   *  the search that forgets no such message, with the states left. What it finds is a run, and when it ends, it has seen every one. */
  const again = (): CheckResult => {
    const spent = count(), budget = budgetResult();
    if (spent >= maxStates) return budget;
    letGo();
    const r = exploreKeyed(service, impl, { ...opts, maxStates: maxStates - spent, workers: undefined }, undefined, true);
    if (opts.stats) opts.stats.second = [spent, r.states];
    // the states of both: with their number as the limit the result is the same
    if (r.result !== "inconclusive") return { ...r, ...("states" in r ? { states: spent + r.states } : {}), ...ms() };
    return r.code === "limit.state_budget" ? { ...budget, states: spent + r.states, ...ms() } : { ...r, max_states: maxStates, ...ms() };
  };
  /** whether a trace may have a return: a port with a broker forgets messages (without `dead_letter` too: R7) */
  const mayMiss = Object.values(service.broker ?? {}).some((b) => b.redeliver || b.deadLetter !== undefined);

  /** The chain of states from the initial one to `id`. */
  const chainTo = (id: number) => {
    const chain: number[] = [];
    for (let k = id; k >= 0; k = parentOf(k)) chain.push(k);
    return chain.reverse();
  };

  /** The numbered names of a state that a later value may not take: its values, and those it forgot (6.12) */
  const namesIn = (s: State): string[] => [...canonical(s, colls, owidth).values, ...forgottenIn(s)];
  /** Those it forgot, from the `k`-th on: the list only grows, so a build reads each once */
  const forgottenIn = (s: State, k = 0): string[] => (s.fg ?? []).slice(k).filter((x) => x[0] === "#");
  /** With time: whether `c` is state `id`: the code of its record, and its zone. Nothing is added to the store. */
  const isStored = (c: Form, id: number): boolean => {
    const same = sameAs(c.state, disc[id]) && c.zone.encode() === zones[id].encode();
    // two zones are the same bounds exactly when each is inside the other
    if (selfCheck && same !== (sameAs(c.state, disc[id]) && c.zone.within(zones[id]) && zones[id].within(c.zone))) selfFail("replay with time", id);
    return same;
  };
  /** Whether `x`, a successor of `from`, leads to state `id`: has its stored form or, where periods were skipped (item 7),
   *  is the firing before them. Any other successor may not have the timer that `landing` moves. */
  const reaches = (x: Succ, id: number, from: State): boolean => {
    if (!timed) return sameAs(stands(x.n), id);
    const own = formOf(x.n, x.zone!, x.atoms), k = skips.get(id);
    if (!k) return isStored(own, id);
    const arm = x.ops!.length === 2 ? x.ops![1] : null, was = handlesOf(from, slots);
    if (x.a.type !== "timer" || arm?.k !== "make" || arm.lo !== k.c.P || arm.hi !== k.c.P || !sameAs(own.state, disc[id])) return false;
    if (!handlesOf(x.n, slots).every((h, i) => h === (i + 1 === k.c.h ? arm.h : was[i]))) return false;
    return isStored(landing(own, k, x, parentOf(id)), id);
  };
  /** The replay follows the search by the pairs of 9.1 (item3-proof.md), and not by the stored forms alone */
  let paired = false;
  /** The replay keeps the memo of the pure externals in the order of the stored form, as the state that the search expands has
   *  it (docs/design/item11-timed.md, 3.4). The names of the values that the memo alone holds follow that order (`asStored`) */
  let memoAsStored = false;
  /** The state that the search stored for the successor `n` of the step `x` (or for `n` with its zone `x.zone`): the one that
   *  `add` and `internState` encode. It has the lists of `n`, each in the order of `n`, but for the conversations of layer B */
  const formed = (n: State, x: Pick<Succ, "zone" | "atoms">): State => (timed ? formOf(n, x.zone!, x.atoms).state : stands(n));
  /** `n`, a state of the replay, with its lists in the order of the record that the search made of it: the entries of the
   *  collections, when `entries`, and those of the memo, when it is kept as stored. `form` is `formed` of `n`: the order is the one that
   *  `canonical` finds on that state, whose clocks are numbered as the search numbered them, and it is found on no other: with
   *  the run's own handles, or after a first sort, the texts of two entries may compare the other way */
  const asStored = (n: State, form: State, entries: boolean): State => {
    const order: ListOrder = { entries: {}, memo: [] }, v = { ...n.v } as Record<string, unknown>;
    canonical(form, colls, owidth, order);
    if (entries) for (const c of colls) v[c] = order.entries[c].map((i) => (v[c] as unknown[])[i]);
    return { ...n, v: v as State["v"], ...(memoAsStored && n.px ? { px: order.memo.map((i) => n.px![i]) } : {}) };
  };
  /** The values that the environment may choose in the state `s` of the replay, in the search's order when no collection has
   *  two entries (`raw`: `s` with its memo as the step left it, which names the values without time). With a collection or layer B any
   *  order does, since the replay then takes the first successor that has the stored form, whatever its number */
  const choicesIn = (s: State, top: number, raw = s): ((t: RType) => Value[]) => valuesOf(s, fresh(top), canonical(timed || host ? s : raw, colls, owidth).values);
  /** The maps, whose entries are pairs of a key and a record; an entry of a set is its key */
  const maps = new Set(impl.variables().filter((v) => v.type.k === "map").map((v) => v.name));
  /** The memo `px` with its entries in the order of `by`, which has the same calls; null when it does not */
  const memoAs = (px: State["px"], by: State["px"]): State["px"] | null => {
    if (!px || !by) return px === by || !px?.length && !by?.length ? px : null;
    const key = (m: Memo) => JSON.stringify([m.n, m.a]), of = new Map(px.map((m) => [key(m), m]));
    return px.length === by.length && by.every((m) => of.has(key(m))) ? by.map((m) => of.get(key(m))!) : null;
  };
  /** `s` with the entries of each collection in the order that `by` has their keys, and those of the memo when it is kept as
   *  the stored form has it (its values take their names from that order); null when their keys differ */
  const orderedAs = (s: State, by: State): State | null => {
    const v = { ...s.v } as Record<string, unknown>;
    for (const c of colls) {
      const key = (e: unknown) => JSON.stringify(maps.has(c) ? (e as unknown[])[0] : e), xs = v[c] as unknown[], ys = by.v[c] as unknown[];
      const of = new Map(xs.map((e) => [key(e), e]));
      if (xs.length !== ys.length || !ys.every((e) => of.has(key(e)))) return null;
      v[c] = ys.map((e) => of.get(key(e)));
    }
    if (!memoAsStored) return { ...s, v: v as State["v"] };
    const px = memoAs(s.px, by.px);
    return px === null ? null : { ...s, v: v as State["v"], ...(px ? { px } : {}) };
  };
  /** The replay's way from one state of the chain to the next: given the state `cur` of the run and its zone, its successor
   *  with the stored form of state `id`: the one of the same number, or with collections (whose entries the stored state has
   *  sorted, so that the successors may come in another order) or layer B (whose conversations it has sorted) the first one. The stored form leaves two entries with no
   *  name yet in the order they have, which in the run may not be the search's: the forms of the two then differ. `paired`
   *  keeps beside `cur` its `mate`, the same state with the entries in the search's order, whose successors are the search's */
  const follower = () => {
    /** `n`, a successor of `s` up to the order of the conversations, with those in the order of `s`: each is found by its key, or by the id
     *  of its message when the step took its key away, and a new one comes last, as a step puts it */
    const inOrderOf = (n: State, s: State): State => ({ ...n, cv: n.cv!.map((cs, i) => {
      const place = new Map(cs.map((c) => { const j = s.cv![i].findIndex((o) => (c.k !== null && o.k === c.k) || (!!c.rd && o.rd?.id === c.rd.id)); return [c, j < 0 ? s.cv![i].length : j]; }));
      return [...cs].sort((a, b) => place.get(a)! - place.get(b)!);
    }) });
    let cur = init, raw = init, mate = init;
    /** The replay stands at state `id` of the chain, in `n`, a state as its steps left it (`beside`: with its entries in the order of
     *  the search's successor, for the mate). This is the only place where the states that it goes on from are given, so that they
     *  always have their entries and their memo in the places of the stored form, whatever led there: the start, a step, or
     *  the periods of a skip (docs/design/item11-timed.md, 3.4) */
    const stand = (id: number, n: State, x: Pick<Succ, "zone" | "atoms">, beside: State = n): void => {
      raw = n;
      cur = memoAsStored ? asStored(n, formed(n, x), false) : n;
      if (paired) mate = asStored(beside, formed(beside, x), true);
      if (selfCheck && !inPlaces(paired ? mate : cur, id)) selfFail("the places of the replay", id);
    };
    stand(0, init, { zone: new Zone() });
    type Followed = { got: Succ | null; fl: Failure | null; pair: { from: State; to: State } };
    const once = (zone: Zone | null, id: number, values: (t: RType) => Value[], ids?: () => number): Followed => {
      const want = howOf(id);
      const find = (s: State, is: (x: Succ) => boolean, others?: (f: Failure) => boolean) => {
        let k = 0, got: Succ | null = null;
        // a step before the last comes from a run without an error, which the search listed with at most 12 results. It makes
        // as many in every order: a body that commutes makes no `new`, each of its entries the calls that it made there (of a
        // `pure` external, the same lists of arguments ask), and of the other bodies the search tried every order. So the runs
        // past the 12 are not looked at here: they lead elsewhere, and could take the whole budget
        const was = uncut;
        uncut = false;
        try {
          const fl = expand(s, zone, values, (x) => {
            const mine = k++ === want;
            if (!got && (mine || colls.size || orbit) && is(x)) got = x;
          }, ids, lined ? () => got !== null : undefined, others); // (the pieces after the one taken are not made)
          return { got: got as Succ | null, fl };
        } finally { uncut = was; }
      };
      if (!paired) {
        const from = cur, r = find(from, (x) => reaches(x, id, from), others());
        if (r.got) stand(id, r.got.n, r.got);
        return { ...r, pair: { from, to: r.got?.n ?? from } };
      }
      const was = pruneCuts;
      pruneCuts = true; // as the search listed them
      const from = mate, to = find(from, (x) => reaches(x, id, from)).got;
      pruneCuts = was;
      if (!to) return { got: null, fl: null, pair: { from, to: from } };
      let n: State | null = null;
      const r = find(cur, (x) => { const y = orderedAs(x.n, to.n); if (!y || !reaches({ ...x, n: y }, id, from)) return false; n = y; return true; }, others());
      if (n && r.got) stand(id, r.got.n, r.got, n);
      return { ...r, pair: { from, to: n ?? from } };
    };
    /** With layer B the run has its conversations in another order than the stored state. When a step forgets the fourth message of a kind, that order
     *  says which one goes, and so which `dedup` records are left and in what order; the stored form has that order, so no successor may have it. The
     *  conversations then take the order of the stored state for that one step, and the successors are the search's. After it they go back to the
     *  order that the run had, which its later steps show as `viz run` does (docs/design/item3-proof.md, 9.2) */
    const follow: typeof once = (...at) => {
      const r = once(...at);
      if (r.got || !orbit || !cur.dd?.length) return r;
      if (opts.stats) opts.stats.looks = (opts.stats.looks ?? 0) + 1; // (for the tests: a step that is wrong in one order of the conversations would be taken in the other)
      const [ran, beside] = [cur, mate];
      cur = stands(cur);
      if (paired) mate = stands(mate);
      const s = once(...at);
      if (!s.got) { [cur, mate] = [ran, beside]; return s; }
      cur = inOrderOf(cur, ran);
      raw = inOrderOf(raw, ran);
      if (paired) mate = inOrderOf(mate, beside);
      return { ...s, got: { ...s.got, n: inOrderOf(s.got.n, ran) } };
    };
    return {
      follow, stand,
      /** the state of the run: read it again after each `follow` and `stand` */
      cur: () => cur,
      /** the values that the environment may choose in it (`choicesIn`) */
      choices: (top: number) => choicesIn(cur, top, raw),
    };
  };
  /** For the self-check: whether `s`, a state of the replay, has its lists in the places of the record of state `id`: the
   *  entries of the collections and the memo when it is kept as stored. (The run's own state is looked at only when the program has no
   *  collection: with one and no pair, neither its entries nor its memo is.) The two are then one, up to a
   *  one-to-one renaming of the values, the message ids and the clocks. The conversations are left aside, since layer B orders them */
  const inPlaces = (s: State, id: number): boolean => {
    const r = stored(timed ? disc[id] : id), there = new Map<unknown, unknown>(), back = new Map<unknown, unknown>();
    const one = (a: unknown, b: unknown): boolean => {
      if (!there.has(a) && !back.has(b)) { there.set(a, b); back.set(b, a); return true; }
      return there.get(a) === b && back.get(b) === a;
    };
    // (a clock is a number like an integer: both states get theirs in the order in which they are met)
    const plain = (x: State): State => (timed ? renameHandles(x, slots, new Map(handlesOf(x, slots).map((h, i) => [h, i + 1]))) : x);
    const alike = (a: unknown, b: unknown): boolean => {
      if (typeof a === "string" && typeof b === "string" && /^[#~]/.test(a) && a[0] === b[0]) return one(a, b);
      if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
      const ks = Object.keys(a);
      return ks.length === Object.keys(b).length && ks.every((k) => k in b && alike((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
    };
    const own = colls.size > 0 && !paired, x = plain(host ? (JSON.parse(JSON.stringify(s)) as State) : s), y = plain(r);
    return own || alike(x.v, y.v) && (!memoAsStored || alike(x.px ?? [], y.px ?? []));
  };
  /** The trace to state `id`, with real values: from the initial state, the successor that led to each state of the
   *  chain. A value the environment brings in is one the trace never used before. */
  const replay = (id: number): { state: State; steps: Step[]; values: (t: RType) => Value[] } => {
    const chain = chainTo(id);
    let top = 0;
    const saw = (s: State) => { for (const v of namesIn(s)) { const n = Number(v.slice(1)); if (Number.isInteger(n)) top = Math.max(top, n); } };
    const run = follower();
    saw(run.cur());
    const steps: Step[] = [view.step(run.cur(), 0, "initial state")];
    for (let j = 1; j < chain.length; j++) {
      const from = run.cur(), { got, fl } = run.follow(null, chain[j], run.choices(top));
      if (!got && fl) throw new ReplayMiss(`internal error: the counterexample cannot be replayed at step ${j}`);
      if (!got) throw new ReplayMiss(`internal error: the replayed state at step ${j} differs from the state found by the search`);
      steps.push(view.step(got.n, j, view.actionText(from, got.a, got.r), got.a, view.eventNames(got.r), got.r.calls));
      saw(run.cur());
    }
    return { state: run.cur(), steps, values: run.choices(top) };
  };
  /** The replayed state has the stored form of the search's, but its collections may keep their entries in another
   *  order (the search sorts them), so that its steps, and their `for` orders, come in another sequence: the first
   *  failing step may then be another. The replay looks for one of the search's kind and property, which the
   *  equivalence of the two states guarantees. */
  const same = (f: Failure) => (g: Failure) => g.kind === f.kind && g.property === f.property;
  const violation = (id: number, f: Failure, count: number): CheckResult => {
    try { return violationIn(id, f, count); } catch (e) {
      if (!(e instanceof BeyondExact || (e instanceof NotReproduced && e.beside))) throw e;
      return beyond(`the search found a violation (${f.kind}${f.property !== undefined ? ` of ${f.property}` : ""}), and ${timed ? "an instant of its counterexample, with the decimals of ms that it needs," : "a counter of a timeline in its counterexample"} is beyond the numbers that are exact (2^53)`, count);
    }
  };
  /** The result where a number would leave the exact integers (`exact` in dbm.ts; docs/design/at14-proof.md, 4.2) */
  const beyond = (what: string, count: number): Inconclusive => ({
    result: "inconclusive",
    reason: `${what}; this is a limit of the numbers, not a verdict: ` +
      (!timed ? "make the windows and the offsets of the timelines smaller, or hold fewer of their values at once"
        : dividable(decl) ? "make the durations of the program smaller (all of them, the timer lag included, divided by a common factor give the same result), or hold fewer instants and timers at once"
          : "hold fewer instants and timers at once (the dates of the program stay as they are, so with its durations divided by a common factor the result can be another)"),
    states: count,
    max_states: maxStates, code: "limit.beyond_exact" as const,
    ...ms(),
  });
  const violationIn = (id: number, f: Failure, count: number): CheckResult => {
    everyOrder = false;
    try {
      return violationAs(id, f, count, !sem.pure.size);
    } catch (e) {
      // two values that the memo alone holds: the run's memo has its entries in the order of the calls, the search's sorted,
      // so the replay may have taken another successor. It follows the search's order now, and not at once, so that a
      // counterexample found without it stays the one it was
      if (!(e instanceof ReplayMiss) || !sem.pure.size) throw e;
    }
    memoAsStored = true;
    cutRuns = 0;
    try { return violationAs(id, f, count, true); } finally { memoAsStored = false; }
  };
  const violationAs = (id: number, f: Failure, count: number, last: boolean): CheckResult => {
    metCut = false;
    cutRuns = 0;
    pruneCuts = true;
    paired = false;
    let cut = false;
    try {
      return violationOnce(id, f, count);
    } catch (e) {
      if (!(e instanceof ReplayMiss) || !colls.size) throw e;
      cut = firstCut !== null || cutHere !== null;
    }
    pruneCuts = false;
    for (;;) {
      paired = !cut;
      cutRuns = 0;
      try {
        const r = violationOnce(id, f, count);
        if (opts.stats) opts.stats.pairs = paired;
        return r;
      } catch (e2) {
        if (cut && e2 instanceof ReplayMiss && !(e2 instanceof ReplayBudget)) { cut = false; continue; }
        if (last && metCut && !uncut && e2 instanceof ReplayMiss && !(e2 instanceof ReplayBudget)) {
          uncut = true;
          try { return violationAs(id, f, count, false); } finally { uncut = false; }
        }
        if (!(e2 instanceof ReplayBudget)) throw e2;
        // the violation is one of the program, but its trace is not rebuilt within the budget: a resource limit
        return {
          result: "inconclusive",
          reason: `the search found a violation (${f.kind}${f.property !== undefined ? ` of ${f.property}` : ""}), and rebuilding its trace stops at a limit: ${e2 instanceof StepRuns ? runsReason(e2) : `it lists more than ${maxStates} runs past a cut (D6); this is a resource limit, not a verdict: raise it with --max-states <N> (command line) or the maxStates option (API)`}`,
          states: count,
          max_states: maxStates, code: "limit.trace_rebuild" as const,
          ...ms(),
        };
      }
    }
  };
  const violationOnce = (id: number, f: Failure, count: number): CheckResult => {
    const from = timed ? violationTimed : lined ? violationLines : violationPlain;
    const build: typeof from = (...at) => {
      const records = store.size, r = from(...at);
      if (selfCheck && store.size !== records) selfFail("a replay added a record", records);
      return r;
    };
    if (!forgets) return build(id, f, count);
    // `viz run` keeps every used key and every answer of a pure external, and its `new` takes no name that they hold: the
    // steps then note the values that the search forgets (Lemma K, the counterexample). With a pure external alone the
    // names are the search's own as long as `viz run` gives the counterexample with them. Either way `viz run` replays it
    // before it is given: with time and timelines the build does so itself
    const checked = (): CheckResult => {
      const r = build(id, f, count);
      if (timed || lined || r.result !== "violation") return r;
      if (r.steps.some((x) => comesBack(x.act))) return real(r, r.steps, {}, (steps, named) => ({ ...r, detail: named(r.detail), steps }));
      const ran = runTrace(service, impl, { trace: r.steps, maxStates, ends: atRest(r) });
      if (ran.result === "violation" && ran.kind === r.kind && ran.property === r.property && r.steps.every((x, i) => JSON.stringify(x) === JSON.stringify(ran.steps[i])) && (ran.steps.length === r.steps.length || atRest(r))) return { ...r, steps: ran.steps };
      throw new NotReproduced(`internal error: viz run does not reproduce the counterexample step for step (${ran.result === "violation" ? `${ran.kind} ${ran.property ?? ""}` : ran.result === "error" ? ran.message : ran.reason}) ${JSON.stringify(r.steps.map((x) => x.act))}`);
    };
    if (!ports.some((p) => p.contract.key?.fresh)) {
      stepper = sem;
      try { return checked(); } catch (e) { if (!(e instanceof NotReproduced)) throw e; }
      // the runs past a cut that the first build listed are not the second one's
      cutRuns = 0;
    }
    stepper = new Semantics(service, impl, { ...sem.opts, noteForgotten: true });
    return checked();
  };
  /** Whether the violation is that nothing is still to come: an open obligation, or a deadlock (where every place is held, no new message is to come either). The others are of a step, and need no end. The search forgets a message whose end nobody sees, and
   *  `viz run` does not: its run has these ends too, after the search's last step (Lemma Q) */
  const atRest = (f: { kind: string }): boolean => f.kind === "obligation" || f.kind === "deadlock";
  /** A counterexample in which a message comes back that the search kept without its key: `made` of the steps of a run in which it
   *  is a message sent before. The search may give a violation that no such run has (it does not say which message it is): then
   *  nothing is claimed. */
  const real = (f: { kind: string; property?: string }, acts: readonly unknown[], how: object, made: (steps: Step[], named: (text: string) => string) => CheckResult): CheckResult => {
    // (with the names of the forgotten messages noted, a new one never takes the name of one that the run still has)
    if (!stepper.opts.noteForgotten) throw new NotReproduced("a message comes back that the search kept without its key");
    const ran = realRun(service, impl, acts, { ...how, maxStates, ends: atRest(f) }, (x) => x.result === "violation" && x.kind === f.kind && x.property === f.property);
    if (ran) return made(ran.steps, ran.named);
    unsures++;
    return budgetResult(); // (nobody reads it: `stepSerial` goes on, or `again` searches)
  };
  /** The action with its dates and ordered values as `viz run` reads them (F5b, F6): those of a new message, of a read, and of a
   *  message of a broker that comes back with the values that the search gave it (`comesBack`) */
  const written = (a: Action): Action => {
    const fs = a.type === "read" ? sem.readSent(service.portByName.get(a.port)!, a.read)
      : a.type === "env_send" || comesBack(a) ? service.portByName.get(a.port)!.contract.messages.get(a.msg!)!.fields : [];
    return fs.some((f) => f.type.k === "date" || f.type.k === "ordered") ? { ...a, values: datesOf(fs, (a as { values: Value[] }).values, "out") as Value[] } as Action : a;
  };
  /** whether the search forgets a value that `viz run` keeps: a used key, or an answer of a pure external */
  const forgets = sem.pure.size > 0 || ports.some((p) => p.contract.key?.fresh) || !!service.broker;
  /** The numbered names of a step, in its order. The steps of a counterexample with time are `viz run`'s, and the text of
   *  what it breaks is the build's: the two must name each value alike */
  const numbered = (x: Step): string => (JSON.stringify([x.variables, x.protocol, x.timers, x.events, x.externals, x.in_flight]).match(/#\d+/g) ?? []).join();
  const namedIn = (s: State, r: StepResult): string => (forgets ? numbered(view.step(s, 0, "", undefined, r.k === "ok" || r.k === "violation" ? view.eventNames(r) : [], r.k === "ok" || r.k === "violation" ? r.calls : [])) : "");
  /** `names[j]`: the names of the build after its j-th action (null: none to compare) */
  const sameNames = (steps: Step[], names: (string | null)[]): void => {
    if (!forgets) return;
    const j = names.findIndex((x, k) => x !== null && x !== numbered(steps[k + 1]));
    if (j >= 0) throw new NotReproduced(`internal error: viz run gives the counterexample with other names at step ${j + 1}: ${numbered(steps[j + 1])}, not ${names[j]}`);
  };
  const violationPlain = (id: number, f: Failure, count: number): CheckResult => {
    const { state, steps, values } = replay(id);
    const g = expand(state, null, values, () => {}, undefined, undefined, colls.size || orbit ? same(f) : undefined);
    if (!g || g.kind !== f.kind || g.property !== f.property) throw new ReplayMiss("internal error: the replay does not reproduce the violation");
    if (g.step) {
      const { a, r } = g.step;
      if (r.k === "violation") steps.push(view.step(r.state, steps.length, view.actionText(state, a, r), a, view.eventNames(r), r.calls));
    }
    return { result: "violation", kind: g.kind, detail: g.detail, ...(g.property !== undefined ? { property: g.property } : {}), steps, states: count, ...ms(), ...stepCode(g) };
  };

  /** F6b: the symbolic trace to state `id` and its violation, made concrete by `solveLines`: the amount of each move
   *  and the offset of each window field. Then `viz run` replays it. */
  const violationLines = (id: number, f: Failure, count: number): CheckResult => {
    const chain = chainTo(id);
    let top = 0;
    const saw = (s: State) => { for (const v of namesIn(s)) { const n = Number(v.slice(1)); if (Number.isInteger(n)) top = Math.max(top, n); } };
    const run = follower();
    saw(run.cur());
    const path: { a: Action; ext: boolean[]; lp: PathStep; names: string }[] = [];
    for (let j = 1; j < chain.length; j++) {
      const { got } = run.follow(null, chain[j], run.choices(top));
      if (!got) throw new ReplayMiss(`internal error: the counterexample cannot be replayed at step ${j}`);
      path.push({ a: got.a, ext: got.ext, lp: got.lp!, names: namedIn(got.n, got.r) });
      saw(run.cur());
    }
    // only the violating step matters: one piece of each other successor is enough
    const g = expand(run.cur(), null, run.choices(top), () => {}, undefined, () => true, colls.size || orbit ? same(f) : undefined);
    if (!g || g.kind !== f.kind || g.property !== f.property) throw new ReplayMiss("internal error: the replay does not reproduce the violation");
    if (g.step) path.push({ a: g.step.a, ext: g.step.ext, lp: { ops: g.step.lineOps ?? [] }, names: g.step.r.k === "violation" ? namedIn(g.step.r.state, g.step.r) : "" });
    const sol = solveLines(path.map((p) => p.lp), sem.lines.length);
    if (!sol) throw new Error("internal error: no concrete run for the counterexample on the timelines");
    const acts = path.map((p, j) => {
      let act: Action = p.a;
      if (act.type === "move") {
        const li = sem.lines.findIndex((l) => l.name === (act as { line: string }).line);
        act = { ...act, delta: sol[j].delta[li]! };
      } else if (act.type === "deliver" && sol[j].lines.length) act = { ...act, lines: sol[j].lines } as Action;
      else act = written(act);
      return { act, externals: p.ext.map((result) => ({ result })) };
    });
    if (acts.some((x) => comesBack(x.act))) return real({ ...f }, acts, {}, (steps, named) => ({ result: "violation", kind: g.kind, detail: named(g.detail), ...(g.property !== undefined ? { property: g.property } : {}), steps, states: count, ...ms(), ...stepCode(g) }));
    const r = runTrace(service, impl, { trace: acts, maxStates, ends: atRest(f) });
    const kindOk = r.result === "violation" && r.kind === g.kind && (r.property ?? undefined) === (g.property ?? undefined);
    /** a counter of the run, or a value beside it, may be beyond the exact integers */
    const far = sem.lines.some((_l, i) => { let at = 0; return sol.some((x) => Math.abs(at += x.delta[i] ?? 0) >= EXACT - MAX_CONSTANT); });
    if (!kindOk) throw Object.assign(new NotReproduced(`internal error: viz run does not reproduce the counterexample on the timelines (${r.result === "violation" ? `${r.kind} ${r.property ?? ""}` : r.result === "error" ? r.message : r.reason}) ${JSON.stringify(acts)}`), { beside: far });
    sameNames(r.steps, path.map((p) => p.names));
    return { result: "violation", kind: g.kind, detail: g.detail, ...(g.property !== undefined ? { property: g.property } : {}), steps: r.steps, states: count, ...ms(), ...stepCode(g) };
  };

  /** Item 7: the stored form of what the skip `k` leads to, from the successor `x` of the stored state `from` (`own`: the
   *  stored form of `x` itself), as `accelerated` made it. */
  const landing = (own: Form, k: Skip, x: Succ, from: number): Form => {
    const z = skipped(own.zone, k, sem.lag, K, sem.invariants(stored(disc[from])).filter((y) => y.h !== k.c.h));
    if (!z) return own;
    // the atoms are on the handles of `x`; the stored form counts them 1, 2, … in canonical order
    const pos = new Map(handlesOf(x.n, slots).map((h, i) => [h, i + 1]));
    return formOf(own.state, z, (x.atoms ?? []).flatMap(([a, b, bd]): Atom[] => (pos.has(a) && pos.has(b) ? [[pos.get(a)!, pos.get(b)!, bd]] : [])));
  };

  /** Item 7 (item7-proof.md, section 8, "The same firing"): the firing `got` of a cycle, from the state `x0` with zone `z0`,
   *  carried to the states after it, each with the stored form `form` that `x0` has. The renaming takes the k-th name of the
   *  stored form in `x0` to the k-th in the other state (an ordered value by its rank), and the k-th value that the firing
   *  makes to the k-th made there. The key of the timer and the entries that each `for` visits are carried by it; the
   *  external results and the watches are in the order of the calls, which is the same. `pair`: x0 and the state that `got`
   *  leads to, with their entries in the order that gives the stored form. */
  const carry = (x0: State, z0: Zone, got: Succ, pair: { from: State; to: State }, form: string) => {
    /** the names of a state in the order of its stored form, and that form (`pair.from` is sorted already; its clocks, numbered
     *  again, keep their numbers, since a cycle has each clock in its canonical place: item11-timed.md, 3.4) */
    const textOf = (s: State, z: Zone) => {
      const c = canonical(normalize(s, z, slots, K, true).state, colls, owidth);
      return { form: c.key, values: c.values, ordered: orderedIn({ ...s, fg: null }) };
    };
    /** a step with the choices of `got`: `order` gives the index of the entry that a `for` visits next, among the keys `left`;
     *  `made`, the values that `new` made before */
    const run = (s: State, z: Zone, a: Action, handles: () => number, order: (left: readonly Value[], made: readonly Value[]) => number) => {
      let clk: ZoneClock | null = null;
      const made: Value[] = [];
      const r = stepper.step(s, a, got.ext, { ...plainStep, fork: false, clock: () => (clk = new ZoneClock(elapse(sem, s, z), [], handles)), follow: { order: (left) => order(left, made), made: (v) => { made.push(v); } } });
      if (r.k !== "ok") throw new Error(`internal error: a period of the counterexample cannot be replayed (${r.k})`);
      const { log, zone } = clk as unknown as ZoneClock;
      return { r, made, ops: log, zone };
    };
    // the firing itself, run again for the keys of the entries it visits and the values it makes (nothing reads its clocks)
    let aside = Number.MAX_SAFE_INTEGER;
    const { order: own = [], ...bare } = got.a, visited: Value[] = [];
    const { made: made0 } = run(x0, z0, got.a, () => aside--, (left) => { const i = own[visited.length] ?? 0; visited.push(left[i]); return i; });
    const base = textOf(pair.from, z0), at = new Map(base.values.map((v, i) => [v, i])), rank = new Map(base.ordered.map((v, i) => [v, i])), new0 = new Map(made0.map((v, i) => [v as string, i]));
    // the run's own state may have another form after a skip before this one, or a tie of 9.1: the build by the pairs starts
    // from the stored one (item7-proof.md, section 8, "When the run is another one"). Past this line Lemma 3 holds
    if (base.form !== form) throw new ReplayMiss("internal error: a skip of the counterexample starts from another state");
    /** the entries of `s`, which is the image of pair.to, in the order of that image: the state then has the stored form, which
     *  two entries of the same text in another order need not have */
    const inOrder = (s: State, to: (v: Value) => Value): State => {
      const v = { ...s.v } as Record<string, unknown>;
      for (const c of colls) {
        const key = (e: unknown) => (maps.has(c) ? (e as Value[])[0] : (e as Value)), of = new Map((v[c] as unknown[]).map((e) => [key(e), e]));
        v[c] = (pair.to.v[c] as unknown[]).map((e) => of.get(to(key(e))));
      }
      return { ...s, v: v as State["v"] };
    };
    let mate: State | null = null, now = textOf(pair.to, got.zone!);
    return {
      /** the last state, with the entries in the order of the successor whose form is the stored one */
      mate: (s: State): State => mate ?? s,
      next: (s: State, z: Zone, handles: () => number) => {
        const { values, ordered } = now;
        const to = (v: Value, made: readonly Value[]): Value => {
          if (typeof v !== "string" || (v[0] !== "#" && v[0] !== "~")) return v;
          const i = v[0] === "#" ? at.get(v) : rank.get(v);
          return i === undefined ? made[new0.get(v)!] : v[0] === "#" ? values[i] : ordered[i];
        };
        const a = { ...bare, ...(bare.key !== undefined ? { key: to(bare.key, []) } : {}) } as Action;
        const order: number[] = [];
        const x = run(s, z, a, handles, (left, made) => {
          const i = left.indexOf(to(visited[order.length], made));
          if (i < 0) throw new Error("internal error: a period of the counterexample visits another entry");
          order.push(i);
          return i;
        });
        while (order.length && order[order.length - 1] === 0) order.pop();
        const after = normalize(x.r.state, x.zone, slots, K, false);
        mate = colls.size ? inOrder(after.state, (v) => to(v, x.made)) : null;
        now = textOf(mate ?? after.state, after.zone);
        if (now.form !== form) throw new Error("internal error: the periods of the counterexample lead to another state");
        return { a: (order.length ? { ...a, order } : a) as Action, r: x.r, ops: x.ops, state: after.state, zone: after.zone, values: now.values };
      },
    };
  };

  /** With time: the symbolic trace to state `id` and its violation, solved for concrete instants (timed.ts), then
   *  replayed by `viz run`, whose steps are the counterexample. */
  const violationTimed = (id: number, f: Failure, count: number): CheckResult => {
    const chain = chainTo(id);
    // item 7: the periods of each skip of the chain. Those of a tail follow from its delay, which the build gives: it is
    // built again until they are those it was built with (at once, but for a delay past the first periods of the tail)
    let periods = chain.flatMap((x) => { const k = skips.get(x); return k ? [periodsOf(k, sem.lag, 0, 1)] : []; });
    for (let round = 0; round < 10; round++) {
      if (periods.reduce((a, b) => a + b, 0) > MAX_PERIODS) throw new TooManyPeriods(`its own has more than ${MAX_PERIODS} periods of its timers`);
      const r = buildTimed(chain, periods, f, count);
      if (!Array.isArray(r)) {
        if (opts.stats) opts.stats.periods = periods.reduce((a, b) => a + b, 0);
        return r;
      }
      periods = r;
    }
    throw new TooManyPeriods("its periods are not found in 10 rounds");
  };
  /** The counterexample along `chain`, with `periods` firings in the skips; or the periods that its skips need. */
  const buildTimed = (chain: number[], periods: number[], f: Failure, count: number): CheckResult | number[] => {
    // item 9: viz run keeps every used key, and its `new` takes no name that it holds (Lemma K, the counterexample)
    let next = 0;
    const ids = () => ++next;
    let zone = new Zone();
    let top = 0;
    // (`fg` only grows: the names in it before were seen)
    let past = 0;
    const saw = (s: State, values: readonly string[] = canonical(s, colls, owidth).values) => {
      for (const v of [...values, ...forgottenIn(s, past)]) { const n = Number(v.slice(1)); if (Number.isInteger(n)) top = Math.max(top, n); }
      past = s.fg?.length ?? 0;
    };
    const run = follower();
    saw(run.cur());
    const trace: { act: Action; ext: boolean[]; windows: number[]; names: string }[] = [];
    const tsteps: TraceStep[] = [];
    // item 7: the same steps with one for all the periods of a skip, which has their delay (section 8), and where they are
    const compact: TraceStep[] = [], at: { step: number; k: Skip }[] = [];
    /** the characters that the steps of the skipped periods take */
    let text = 0;
    const windowsOf = (ops: ClockOp[]) => ops.filter((o): o is Extract<ClockOp, { k: "make" }> => o.k === "make" && !!o.w).map((o) => o.h);
    for (let j = 1; j < chain.length; j++) {
      const from = run.cur(), fromZone = zone;
      const inv = sem.invariants(from).map((x) => ({ h: x.h, b: x.b }));
      const skip = skips.get(chain[j]);
      const { got, fl, pair } = run.follow(zone, chain[j], run.choices(top), ids);
      if (!got) throw new ReplayMiss(`internal error: the counterexample cannot be replayed at step ${j}${fl ? ` (${fl.kind})` : ""}`);
      const c = normalize(got.n, got.zone!, slots, K, false, got.atoms);
      tsteps.push({ inv, ops: got.ops! });
      compact.push({ inv, ops: got.ops! });
      trace.push({ act: got.a, ext: got.ext, windows: windowsOf(got.ops!), names: namedIn(got.n, got.r) });
      zone = c.zone;
      // (the state of the run through the periods, which carry their steps by the names and not by the places)
      let cur = run.cur();
      saw(cur);
      if (!skip) continue;
      // the periods: each the firing `got` carried to the state it starts from (section 8, "The same firing"), then the zone
      // of the stored state, on the clocks of the last one
      const carried = carry(from, fromZone, got, pair, canonical(formOf(pair.to, got.zone!, got.atoms).state, colls, owidth).key);
      // (C1: each period's two steps, the time passing and the firing, are as long as these, but for the digits of a number)
      text += 2 * periods[at.length] * JSON.stringify({ steps: [view.step(cur, tsteps.length, view.actionText(from, got.a, got.r), got.a, view.eventNames(got.r), got.r.calls)] }, null, 2).length;
      if (text > MAX_TEXT) throw new TooManyPeriods(`the steps of its own take about ${text} characters, and the most is ${MAX_TEXT}`);
      const due = handlesOf(pair.to, slots)[skip.c.h - 1], others2 = sem.invariants(cur).filter((x) => x.h !== due).map((x) => ({ h: x.h, b: x.b }));
      for (let n = periods[at.length]; n > 0; n--) {
        const bounds = sem.invariants(cur).map((x) => ({ h: x.h, b: x.b }));
        const x = carried.next(cur, zone, ids);
        tsteps.push({ inv: bounds, ops: x.ops });
        trace.push({ act: x.a, ext: got.ext, windows: [], names: namedIn(x.r.state, x.r) });
        cur = x.state;
        zone = x.zone;
        saw(cur, x.values);
      }
      const live = handlesOf(carried.mate(cur), slots), { lo, hi } = delayOf(skip, sem.lag), P = skip.c.P;
      zone = zones[chain[j]]!.copy();
      zone.ids = [0, ...live];
      run.stand(chain[j], cur, { zone }, carried.mate(cur));
      at.push({ step: compact.length, k: skip });
      compact.push({ inv: others2, ops: [
        // the clock of T's deadline is the delay less P
        { k: "bound", a: 0, b: due, bound: le(P - lo) },
        ...(hi === null ? [] : [{ k: "bound", a: due, b: 0, bound: le(hi - P) } as const]),
        { k: "make", h: live[skip.c.h - 1], lo: P, hi: P },
      ] });
    }
    const cur = run.cur(), inv = sem.invariants(cur).map((x) => ({ h: x.h, b: x.b }));
    const g = expand(cur, zone, run.choices(top), () => {}, ids, undefined, colls.size || orbit ? same(f) : undefined);
    if (!g || g.kind !== f.kind || g.property !== f.property) throw new ReplayMiss("internal error: the replay does not reproduce the violation");
    let last: { h: number; b: number; inv: { h: number; b: number }[] } | null = null;
    if (g.alarm) last = { ...g.alarm, inv };
    else if (g.step) {
      // the violating step needs its clock operations: run it again with a recording clock
      let clk: ZoneClock | null = null;
      const r = stepper.step(cur, g.step.full, g.step.ext, { fork: true, clock: () => (clk = new ZoneClock(elapse(sem, cur, zone), g.step!.tests, ids)) });
      if (r.k !== "violation") throw new Error("internal error: the violating step does not violate again");
      const c = clk as ZoneClock | null;
      tsteps.push({ inv, ops: c ? c.log : [] });
      compact.push({ inv, ops: c ? c.log : [] });
      trace.push({ act: g.step.a, ext: g.step.ext, windows: c ? windowsOf(c.log) : [], names: namedIn(r.state, r) });
    }
    if (at.length) {
      const short = solveTrace(compact, last);
      if (!short) throw new Error("internal error: no concrete instants for the counterexample with its periods skipped");
      const need = at.map((x) => periodsOf(x.k, sem.lag, short.at[x.step] - short.at[x.step - 1], short.scale));
      if (need.some((x, i) => x !== periods[i])) return need;
    }
    const sol = solveTrace(tsteps, last);
    if (!sol) throw new Error("internal error: no concrete instants for the counterexample");
    const T = [0, ...sol.at];
    // from 2^52 ticks on, a decimal of ms may be read as the tick beside it: `viz run` says whether the counterexample is still one
    let beside = false;
    const ms2 = (ticks: number) => { const ms = Number((ticks / sol.scale).toFixed(sol.digits)); beside ||= ticksOf(ms, sol.scale) !== ticks; return ms; };
    const acts: unknown[] = [], names: (string | null)[] = [];
    // F5b: the model starts a run with a date clock by `begin`, and ends its units by `tick`; viz run starts at the
    // run's first instant, and a unit ends as time passes
    let start: string | undefined;
    trace.forEach((x, j) => {
      if (x.act.type === "begin") {
        // the first window is the time left in the start's segment
        const left = sol.clock.get(x.windows[0])! - T[j + 1];
        start = sem.clocks!.startText(startBefore(sem.clocks!.segment(x.act.unit).hi, left, sol.digits));
        return;
      }
      const d = T[j + 1] - T[j];
      if (d > 0) names.push(null), acts.push({ act: { type: "advance", ms: ms2(d) } });
      if (x.act.type === "tick") return;
      x = { ...x, act: written(x.act) };
      const act: Action = x.windows.length ? { ...x.act, times: x.windows.map((h) => ms2(sol.clock.get(h)! - T[j + 1])) } as Action : x.act;
      names.push(x.names);
      acts.push({ act, externals: x.ext.map((result) => ({ result })) });
    });
    if (last) acts.push({ act: { type: "advance", ms: ms2(T[T.length - 1] - T[T.length - 2]) } });
    const how = { scale: sol.scale, ...(start !== undefined ? { start } : {}) };
    if (acts.some((x) => comesBack((x as { act: Action }).act))) return real({ ...f }, acts, how, (steps, named) => ({ result: "violation", kind: g.kind, detail: named(g.detail), ...(g.property !== undefined ? { property: g.property } : {}), steps, states: count, ...ms(), ...stepCode(g) }));
    const r = runTrace(service, impl, { trace: acts, maxStates, ...how, ends: atRest(f) });
    // in the periods of a tail the bound of a property may pass before the violation that the search found: the run then
    // ends there, at a violation of the program too (section 8, "The alarms")
    if (at.length && r.result === "violation" && r.kind === "property" && r.steps[r.steps.length - 1].act?.type === "advance") {
      sameNames(r.steps, names.slice(0, r.steps.length - 1));
      return { result: "violation", kind: "property", detail: lateText(r.property!), property: r.property!, steps: r.steps, states: count, ...ms() };
    }
    const kindOk = r.result === "violation" && r.kind === g.kind && (r.property ?? undefined) === (g.property ?? undefined);
    if (!kindOk) throw Object.assign(new NotReproduced(`internal error: viz run does not reproduce the counterexample (${r.result === "violation" ? `${r.kind} ${r.property ?? ""}` : r.result === "error" ? r.message : r.reason}; the checker: ${g.kind} ${g.property ?? ""}) ${JSON.stringify(acts)}`), { beside });
    sameNames(r.steps, names);
    return { result: "violation", kind: g.kind, detail: g.detail, ...(g.property !== undefined ? { property: g.property } : {}), steps: r.steps, states: count, ...ms(), ...stepCode(g) };
  };

  /** F6: a peer message takes every combination of the candidates of its ordered fields, which grow with the values
   *  present; more combinations than the state budget are not listed: the limit, or null. So does a
   *  read a property or a goal names (item 9). */
  const orderedLimit = (s: State): StateLimit | null => {
    if (!owidth) return null;
    const ord = orderedIn(s);
    const cands = ord.length + (ord.length + 1) * owidth;
    for (const [p, m, n, read] of ordMsgs) {
      const combos = cands ** n;
      if (combos > maxStates) {
        if (read) return { code: "limit.read_arguments", reason: readLimitText({ read: m, count: combos }, maxStates) };
        return {
          code: "limit.ordered_combinations",
          reason: `${p}.${m} takes every order of its ${n} ordered fields against the ${ord.length} values present, ${combos} combinations, more than the state budget of ${maxStates} states; ` +
            `this is a resource limit, not a verdict: raise it with --max-states <N> (command line) or the maxStates option (API)`,
        };
      }
    }
    return null;
  };
  /** The combinations the expansion of `s` would list and the state budget does not cover: of the ordered fields of a
   *  message, of the arguments of a read with opaque or ordered parameters (item 9), or of the choices of a client that
   *  makes a read a property or a goal names. */
  const stateLimit = (s: State, values: (t: RType) => Value[]): StateLimit | null => {
    const ordered = orderedLimit(s);
    if (ordered) return ordered;
    const over = sem.readsOver(s, maxStates) ?? sem.readChoicesOver(values, maxStates);
    return over && { code: "limit.read_arguments", reason: readLimitText(over, maxStates) };
  };
  const limitResult = (l: StateLimit): Inconclusive => ({
    result: "inconclusive", reason: l.reason, states: count(), max_states: maxStates, code: l.code, ...ms(), ...acceleration(),
  });
  const budgetResult = (): Inconclusive => ({
    result: "inconclusive",
    reason: `state budget of ${maxStates} states exhausted before the search ended; this is a resource limit, not a verdict: ` +
      `raise it with --max-states <N> (command line) or the maxStates option (API)`,
    states: count(),
    max_states: maxStates, code: "limit.state_budget" as const,
    ...ms(),
    ...acceleration(),
  });

  // a worker of the parallel search (par.ts): it expands states of the main store as `stepSerial` does, and writes
  // the stored forms of their successors with its own encoder, into its replica of the main store's tables
  if (worker) {
    if (timed || host) throw new Error("internal error: a worker of the parallel search for a search with time or a host's component");
    const enc = encode;
    worker({
      store,
      initKey: canonical(init, colls, owidth).key,
      programKey: programKey(service, impl.declaration(), orbit ? ["B"] : []),
      expandOne: (s, nv, emit) => {
        const goals: number[] = [];
        service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) goals.push(i); });
        const present = opaqueNames1(nv), values = valuesOf(s, fresh(nv), present);
        const lim = stateLimit(s, values);
        if (lim) return { goals, limit: lim, failure: null, cut: null, redo: false };
        const inl = store.inlined;
        const f = expand(s, null, values, (x) => { const n = stands(x.n); store.begin(); emit(enc(n)); });
        // (a violation that no run gives does not end the search: `stepSerial` knows how to go on past it, `merge` does not)
        return {
          goals, limit: null, cut: cutHere, redo: store.inlined !== inl || (!!f && !!service.broker),
          failure: f ? { kind: f.kind, ...(f.property !== undefined ? { property: f.property } : {}) } : null,
        };
      },
    });
    return { result: "inconclusive", reason: "a worker of the parallel search", states: 0, max_states: maxStates };
  }

  if (!timed) internState(stands(init), -1, 0);
  else add(keyOf(init, new Zone()), -1, 0);

  /** `warning.time_stands_still` (src/check/standing.ts): the deadlines that can come due for ever at one instant, by the text, and the graph of their firings in the search */
  const atOnce = timed && opts.still ? rounds(service, decl, !host) : null, chain = atOnce && new Chain(atOnce.starts);
  const nameOf = (a: Action): number => (!atOnce ? -1 : atOnce.names.indexOf(a.type === "timer" ? a.timer : a.type === "timeout" ? `${a.port}?${a.msg}` : ""));
  /** those of them that are due in a state at the instant where it was reached */
  const dueNow = (s: State, z: Zone): number[] => {
    const out: number[] = [], see = (name: string, h: number): void => { const k = atOnce!.names.indexOf(name); if (k >= 0 && z.allows(0, z.pos(h), le(0))) out.push(k); };
    s.tm!.forEach((h, k) => { if (h !== null) see(sem.timers[k], h); });
    for (const x of sem.armedEntries(s)) see(`${x.map}.${x.field}`, x.h);
    s.cv?.forEach((cs, i) => { for (const c of cs) if (c.te !== undefined && c.te !== null) for (const x of sem.cto[i].get(c.mv)!) if (x.d === 0) see(`${sem.ports[i].name}?${x.msg}`, c.te); });
    return out;
  };
  /** The timers and timeouts that can fire for ever at one instant, in a state that the search found */
  const standing = (): string[] | null => {
    const ids = chain ? [...chain.loops()].sort((a, b) => a - b) : [], on = new Set(ids.map((id) => disc[id]));
    if (!ids.length) return null;
    try { return wayBack(ids.map((id) => ({ d: disc[id], zone: zones[id] })), (p) => {
      const out: { name: string; to: Place }[] = [];
      if (opts.stats) opts.stats.still = (opts.stats.still ?? 0) + 1;
      expand(stored(p.d), p.zone, () => [], (x) => {
        const to = keyOf(x.n, x.zone!, x.atoms);
        if (on.has(to.d)) out.push({ name: atOnce!.names[nameOf(x.a)], to });
      }, undefined, undefined, () => false, true);
      return out;
    }); } catch (e) {
      // the search is over, and its result stands: a number that is not exact here, or too many runs, gives no warning
      if (e instanceof BeyondExact || e instanceof StepRuns) return null;
      throw e;
    }
  };

  /** One step of the search: expands state `id`, adding its successors; a result ends the search. */
  const stepSerial = (id: number): CheckResult | null => {
    const r = recordOf(id), s = stored(r);
    const keepCut: string | null = firstCut;
    service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) { goalReached[i] = true; if (goalAt[i].length < MISSES) goalAt[i].push(id); } });
    const before = count();
    // #1 … #n in some order: the state is in canonical form, and n is the count stored with it (4.5)
    const present = presentIn(s, host ? 0 : store.count(r));
    if (selfCheck) {
      const own = canonical(s, colls, owidth).values;
      if (timed || host ? own.join() !== present.join() : own.length !== present.length || !present.every((v) => own.includes(v))) selfFail("values present", id);
    }
    // the state expanded is the state stored, read again now (not only when it was added)
    if (selfCheck && (host ? store.decode(r) !== selfKeys[r] : !sameJson(s, JSON.parse(selfKeys[r])))) selfFail("decoded text at expansion", id);
    // F6 and item 9: a peer message takes every combination of the candidates of its ordered fields, and a read those of
    // its opaque and ordered parameters, which grow with the values present; more than the state budget are not listed
    const values = valuesOf(s, fresh(present.length), present);
    const lim = stateLimit(s, values);
    if (lim) return stopped(limitResult(lim));
    const due = atOnce ? dueNow(s, zones[id]) : [];
    if (selfOrbit) {
      const list = (t: State): string[] => {
        const out: string[] = [];
        const g = expand(t, timed ? zones[id] : null, valuesOf(t, fresh(present.length)), (x) => {
          const c = timed ? formOf(x.n, x.zone!, x.atoms) : null; // (a form, and no record: the store has the search's only)
          const text = (n: State) => canonical(recordsInOrder(n, colls, owidth), colls, owidth).key;
          out.push(c ? `${text(c.state)}|${c.zone.encode()}` : text(stands(x.n)));
        }, undefined, undefined,
          (h) => { out.push(`step ${h.kind} ${h.property}`); return false; });
        return [...out, `state ${g?.kind} ${g?.property}`, `cut ${cutHere !== null}`];
      };
      let d: string | null = null;
      // (a step past the limit of runs, or a number beyond the exact ones: this state is not compared, and the search meets the
      // limit in it below)
      try { d = orbit!.selfCheck(s, list); } catch (e) { if (!(e instanceof StepRuns || e instanceof BeyondExact)) throw e; }
      if (d) throw new Error(`internal error: two orders of the conversations of state ${id} have other futures: ${d}`);
    }
    let k = 0, over = false;
    const listed = (f: () => Failure | null): Failure | null | StepRuns | BeyondExact => {
      try { return f(); } catch (e) { if (e instanceof StepRuns || e instanceof BeyondExact) return e; throw e; }
    };
    const add1 = (x: Succ): void => {
      transitions++;
      if (over) { k++; return; }
      if (!timed) internState(stands(x.n), id, k++);
      else {
        const own = keyOf(x.n, x.zone!, x.atoms);
        const name = due.length ? nameOf(x.a) : -1, after = due.includes(name) ? dueNow(x.n, x.zone!) : [];
        const known = count();
        for (const next of accelerate ? accelerated(id, s, values, x, own) : [own]) {
          const at = add(next, id, k);
          // (a successor with a deadline due at once is never skipped: its firing is another thing that can happen)
          if (after.length && next === own) chain!.step(id, due, name, at, after);
        }
        if (mayMiss && (byReturn.has(id) || comesBack(x.a))) for (let j = known; j < count(); j++) byReturn.add(j);
        k++;
      }
      if (count() > maxStates) over = true;
    };
    const was = transitions, f = listed(() => expand(s, timed ? zones[id] : null, values, add1, undefined, () => over));
    firstCut = keepCut ?? cutHere;
    const tooMany = (e: StepRuns | BeyondExact) => stopped(e instanceof BeyondExact
      ? beyond(`after a step from state ${id + 1} of the search, a bound between two ${timed ? "instants" : "values of a timeline"} is a number at or beyond 2^53, where whole numbers are not exact any more`, before)
      : { result: "inconclusive", reason: runsReason(e), states: before, max_states: maxStates, code: "limit.step_runs" as const, ...ms() });
    if (f instanceof StepRuns || f instanceof BeyondExact) return tooMany(f);
    if (opts.stats) { opts.stats.jumps = jumps; opts.stats.tails = tails; opts.stats.stepped = stepped; if (timed) opts.stats.compared = scanned + exact.compared; }
    if (f) {
      const known = unsures, r = jumps || tails ? plainViolation(id, f, before) : violation(id, f, before);
      if (unsures === known) return r;
      if (unsures >= MISSES) return again();
      // on with the other steps of the state
      transitions = was; k = 0; everyOrder = !!opts.everyOrder;
      const rest = listed(() => expand(s, timed ? zones[id] : null, values, add1, undefined, () => over, () => false));
      firstCut = keepCut ?? cutHere;
      if (rest instanceof StepRuns || rest instanceof BeyondExact) return tooMany(rest);
    }
    if (over) return stopped(budgetResult());
    return null;
  };

  // the parallel search (docs/design/item11-parallel.md): off with time, with a host's own component, with the
  // self-check and with the encoder's observer; it gives what the loop below gives, byte for byte
  const par = !timed && !host && !selfCheck && !selfOrbit && !observe && opts.workers !== undefined && opts.workers >= 1 && opts.sources
    ? parallelSearch(opts.workers, opts.sources, opts) : null;
  if (par) {
    const r = par.run({
      store,
      initKey: canonical(init, colls, owidth).key,
      programKey: programKey(service, impl.declaration(), orbit ? ["B"] : []),
      maxStates,
      stepSerial,
      count,
      /** what `stepSerial(id)` does with the outcome of a worker's expansion of state `id` */
      merge: (id: number, o: ParMerged): CheckResult | null => {
        for (const g of o.goals) { goalReached[g] = true; if (goalAt[g].length < MISSES) goalAt[g].push(id); }
        if (o.limit) return limitResult(o.limit);
        const before = count();
        let over = false;
        for (let k = 0; k < o.nSucc; k++) {
          transitions++;
          if (over) continue;
          o.add(k, id);
          if (count() > maxStates) over = true;
        }
        const keepCut = firstCut;
        cutHere = o.cut;
        firstCut = keepCut ?? cutHere;
        if (o.failure) return violation(id, { kind: o.failure.kind as Kind, ...(o.failure.property !== undefined ? { property: o.failure.property } : {}), detail: "", step: null }, before);
        if (over) return budgetResult();
        return null;
      },
    });
    if (r) return r;
  } else {
    for (let id = 0; id < count(); id++) {
      const r = stepSerial(id);
      if (r) return r;
    }
  }

  if (unsures) return again();
  // D6 (PO9): past a cut, neither a proof nor an unreachable goal is claimed
  if (firstCut) return { ...cutResult(firstCut, count(), maxStates, ms()), ...acceleration() };
  opts.still?.(standing());
  const missing = service.goals.filter((_, i) => !goalReached[i]);
  if (missing.length) {
    const g = missing[0];
    return {
      result: "violation",
      kind: "unreachable_goal",
      detail: `no trace reaches the goal '${g.name}' (reach ${g.seq.map((e) => `${e.port}${e.dir}${e.msg}${e.from ? ` from ${e.from.name}` : ""}`).join(", ")})`,
      steps: [],
      states: count(),
      ...ms(),
      ...acceleration(),
    };
  }
  // a goal that the search reached where a message came back without its key: some run reaches it, or nothing is claimed
  for (const [i, g] of service.goals.entries()) {
    if (!mayMiss) break;
    if (timed) { if (goalAt[i].every((id) => byReturn.has(id))) return again(); continue; }
    let got = false;
    stepper = new Semantics(service, impl, { ...sem.opts, noteForgotten: true });
    const sure = goalAt[i].some((id) => {
      const { steps } = replay(id);
      return !steps.some((x) => comesBack(x.act)) ||
        !!realRun(service, impl, steps, { maxStates, atEnd: (s) => { got = s.goal[i] >= g.seq.length; } }, (x) => x.result === "stopped" && got);
    });
    if (!sure) return again();
  }
  return {
    result: "proved",
    states: count(),
    transitions,
    ...ms(),
    properties: service.properties.map((p) => `${p.name}: ${describeProperty(p)}`),
    goals: service.goals.map((g) => g.name),
    // F5b: runs stop at the end of the date clock's range
    ...(sem.clocks ? { range: sem.clocks.proofText() } : {}),
    ...acceleration(),
  };
}
