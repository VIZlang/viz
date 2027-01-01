// The reader between a log of somebody else and a port with `log on` (docs/spec.md "Logs"; docs/design/log-proof.md, section 9): what it has to do for the rows
// `log_in_order` and `log_gap_told` to hold. One reader, in `Reader` below, is used in all three parts:
//   order     every run of a small log with one key, a component that answers each delivery in its step, in a later one or never, and the runtime as it is. Is what
//             the component meets a run of the broker of the model (docs/design/f9-redelivery-proof.md, section 1)? A set of the states in which the model can be goes along
//             with each run. Each rule that is taken out gives a run that the model does not have
//   gaps      logs with partitions and several keys: no message is counted as done that had no `Ack`, none runs again after it, and no key is stuck
//   runtime   the runtime itself and a log by chance, on two programs that `viz check` proves: no property breaks, no breach is told, and every message has its `Ack`
// This is a search, and not a proof: one key, a few messages, a few deliveries. And R2 of the note, one request of a key at a time, is given here and not searched: a delivery is one moment, so no request is on its way while
// something else happens.
//   tsx test/broker-log-reader.ts [--wide]     (--wide: larger logs)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { check } from "../src/check/oracle.js";
import { Runtime } from "../src/runtime/index.js";

/** The rules of the reader, each of which can be taken out:
 *    R1      the next message of a key only after the `Ack` of the one before, which is handed over again until then
 *    R3      an answer counts only for the last delivery of its message that the component has had: one that the runtime rejected, or deferred, is none
 *    keeps   a message that the component has had is kept until its `Ack`, also when the log removes it
 *    gap     a gap is told only for messages that the component has not had
 *    waits   a reader that starts waits until the answers to the one before it are in, or remembers what the component has, with the number of its last delivery
 *    A11     no message is handed over again while an `Ack` is on its way that was sent in the step of a delivery (`answer_in_time`)
 *    known   the runtime knows each message with its `Ack` that the log can send again */
type Rule = "R1" | "R3" | "keeps" | "gap" | "waits" | "A11" | "known";
/** What a reader has of one key: the message that the component has had and that has no `Ack`, with the number of the last delivery that it has had; and the messages with their `Ack` since its commit */
interface Reader { cur: { m: string; d: number } | null; acked: string[] }
interface Answer { m: string; d: number; ack: boolean; /** sent in the step of its delivery */ inStep: boolean }
/** the messages that it may hand over now, of those of the key that the log has from the commit on, in their order */
function next(r: Reader, log: readonly string[], on: readonly Answer[], without?: Rule): string[] {
  const open = log.filter((m) => !r.acked.includes(m)), first = r.cur?.m ?? open[0], may = first === undefined ? [] : [first];
  if (without === "R1" && r.cur) may.push(...open.slice(open.indexOf(r.cur.m) + 1, open.indexOf(r.cur.m) + 2));
  return may.filter((m) => without === "A11" || !on.some((a) => a.ack && a.inStep && a.m === m));
}
function handed(r: Reader, m: string, d = r.cur?.m === m ? r.cur.d + 1 : 1): number { r.cur = { m, d }; return d; }
/** whether the answer counts: else it settles as `lost`. An `Ack` that counts ends the message */
function answered(r: Reader, a: Answer, without?: Rule): boolean {
  if (r.cur ? r.cur.m !== a.m || (r.cur.d !== a.d && without !== "R3") : without !== "waits") return false;
  if (a.ack) { r.acked.push(a.m); r.cur = null; }
  return true;
}

// ------------------------------------------------------------------ the broker of the model
/** A state of the model for one key, rules 1, 2, 4, 5 and 8 to 11: the message that the broker keeps (`?`: a new one, whose name nobody knows yet) and its mark `l`, the answers on their way, the delivery on
 *  its way, and what the component works on. `g`: what is over at the broker */
interface Model { rd: string | null; l?: 1; q: { ack: boolean; late: boolean; g?: 1 }[]; j: { m: string; g?: 1 } | null; c: { m: string; g?: 1 } | null }
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
function over(s: Model) { s.rd = null; delete s.l; for (const x of [...s.q, s.j, s.c]) if (x) x.g = 1; }
/** the steps of the model that nobody sees */
function silent(s: Model): Model[] {
  const out: Model[] = [], go = (f: (n: Model) => void) => { const n = copy(s); f(n); out.push(n); };
  if (s.rd === null && !s.j) go((n) => { n.rd = "?"; n.j = { m: "?" }; }); // 1: a new message
  if (s.rd !== null && !s.j && !s.q.length) go((n) => { n.j = { m: n.rd! }; }); // 2: the same again
  if (s.q.length) {
    const a = s.q[0];
    if (a.ack && a.late && !a.g) go((n) => { n.q.shift(); n.l = 1; }); // 9: the time of its delivery ends before the broker takes it
    go((n) => { n.q.shift(); if (a.g) return; if (a.ack) over(n); else delete n.l; }); // 4, 5, 8 and 11: the broker takes the answer
  }
  if (s.l && (s.c || s.j)) go(over); // 10: and it takes that one after all
  return out;
}
const unique = (l: Model[]) => [...new Map(l.map((s) => [JSON.stringify(s), s])).values()];
function closed(l: Model[]): Model[] {
  const seen = new Map(l.map((s) => [JSON.stringify(s), s])), todo = [...l];
  while (todo.length) for (const n of silent(todo.pop()!)) { const k = JSON.stringify(n); if (!seen.has(k)) { seen.set(k, n); todo.push(n); } }
  return [...seen.values()].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
}
/** The states after the component has the message `m`, `isNew` or again, and gives this answer in the same step (null: none) */
const delivered = (l: Model[], m: string, isNew: boolean, ack: boolean | null): Model[] => closed(unique(l.flatMap((s) => {
  if (!s.j || (s.j.m === "?" ? !isNew : s.j.m !== m) || (ack !== null && s.c)) return [];
  const n = copy(s), named = (x: { m: string } | null) => { if (x?.m === "?") x.m = m; };
  named(n.j); named(n.c); if (n.rd === "?") n.rd = m;
  if (!n.c) n.c = n.j;
  n.j = null;
  if (ack !== null) { n.q.push({ ack, late: false, ...(n.c!.g ? { g: 1 as const } : {}) }); n.c = null; }
  return [n];
})));
/** The states after the component answers in a later step */
const answers = (l: Model[], ack: boolean): Model[] => closed(unique(l.flatMap((s) => { if (!s.c) return []; const n = copy(s); n.q.push({ ack, late: true, ...(n.c!.g ? { g: 1 as const } : {}) }); n.c = null; return [n]; })));

// ------------------------------------------------------------------ order
interface Size { /** how many messages are sent */ sent: number; /** the deliveries of each, at most */ gives: number; /** how often the reader starts again */ starts: number; /** how many messages the log removes */ removes: number; /** the messages with their `Ack` that the runtime knows */ ids: number; /** whether a reader that starts knows what the one before it had */ remembers: boolean }
interface World {
  log: string[]; /** how many were sent, and how many the log removed */ n: number; gone: number; /** the last one removed that the component has not had: a gap is there up to it */ gap: number; commit: number; starts: number; r: Reader;
  /** the component's */ c: { m: string; d: number } | null; on: Answer[]; gives: Record<string, number>; /** what it has had, and has not had its `Ack` counted */ had: string[]; /** what the runtime knows */ known: string[];
}
/** The first run that the model does not have, or null; and the number of states */
export function order(z: Size, without?: Rule): { states: number; run: string | null } {
  const seen = new Set<string>(), first: World = { log: [], n: 0, gone: 0, gap: -1, commit: 0, starts: 0, r: { cur: null, acked: [] }, c: null, on: [], gives: {}, had: [], known: [] };
  const todo: { w: World; l: Model[]; run: string[] }[] = [{ w: first, l: closed([{ rd: null, q: [], j: null, c: null }]), run: [] }];
  const number = (m: string) => Number(m.replace("gap to ", ""));
  // (breadth first: the run that is told is a shortest one)
  for (let i = 0; i < todo.length; i++) {
    const { w, l, run } = todo[i];
    if (!l.length) return { states: seen.size, run: run.join("; ") };
    const go = (what: string, f: (n: World) => Model[] | void) => { const n = copy(w), to = f(n) ?? l, k = JSON.stringify([n, to]); if (!seen.has(k)) { seen.add(k); todo.push({ w: n, l: to, run: [...run, what] }); } };
    if (w.n < z.sent) go(`${w.n} is sent`, (n) => { n.log.push(String(n.n++)); });
    // (by age, for room, or by hand: the oldest goes. What the reader keeps of it is its own)
    if (w.gone < z.removes && w.log.length) go(`the log removes ${w.log[0]}`, (n) => { const m = n.log.shift()!; n.gone++; if (!n.had.includes(m) && !n.r.acked.includes(m) && number(m) >= n.commit) n.gap = number(m); if (without === "keeps" && n.r.cur?.m === m) n.r.cur = null; });
    if (w.starts < z.starts && (z.remembers || without === "waits" || !w.on.length)) go("the reader starts again", (n) => { n.starts++; n.r = { cur: z.remembers || (n.r.cur && !n.log.includes(n.r.cur.m)) ? n.r.cur : null, acked: [] }; });
    const done = [...w.r.acked].map(number), to = Math.max(w.commit, ...Array.from({ length: w.n + 1 }, (_x, k) => k).filter((k) => Array.from({ length: k }, (_y, j) => j).every((j) => j < w.commit || done.some((d) => d === j) || (j <= w.gap && done.includes(w.gap) && !w.log.includes(String(j))))));
    if (to > w.commit) go(`it commits ${to}`, (n) => { n.commit = to; n.r.acked = n.r.acked.filter((m) => number(m) >= to); });
    // a gap is a message too: it comes in the place of those that are missing
    const gap = w.gap >= w.commit && !w.r.acked.includes(`gap to ${w.gap}`) ? [`gap to ${w.gap}`] : [], there = [...gap, ...w.log.filter((m) => number(m) >= w.commit)];
    const may = new Set(next(w.r, there, w.on, without)); if (without === "gap" && w.r.cur && gap.length === 0 && !w.log.includes(w.r.cur.m)) may.add(`gap to ${number(w.r.cur.m)}`);
    for (const m of may) {
      if (w.known.includes(m)) { go(`${m} comes again after its Ack, and is ignored`, (n) => { n.r.acked.push(m); if (n.r.cur?.m === m) n.r.cur = null; }); continue; }
      if ((w.gives[m] ?? 0) >= z.gives) continue;
      const isNew = !w.had.includes(m), give = (n: World) => { n.gives[m] = (n.gives[m] ?? 0) + 1; const d = handed(n.r, m); if (isNew) n.had.push(m); return d; };
      if (w.c) continue; // (the runtime rejects it, `protocol`: the component has nothing of it, and the reader counts it for none, so nothing has changed)
      go(`${m} is given`, (n) => { n.c = { m, d: give(n) }; return delivered(l, m, isNew, null); });
      for (const ack of [true, false]) go(`${m} is given, and has its ${ack ? "Ack" : "Nack"} at once`, (n) => { n.on.push({ m, d: give(n), ack, inStep: true }); return delivered(l, m, isNew, ack); });
    }
    if (w.c) for (const ack of [true, false]) go(`later the component sends the ${ack ? "Ack" : "Nack"} of ${w.c.m}`, (n) => { n.on.push({ m: n.c!.m, d: n.c!.d, ack, inStep: false }); n.c = null; return answers(l, ack); });
    // the reader takes the first answer. An `Ack` that counts is settled as taken, and from then on the runtime knows the message
    if (w.on.length) { const a = w.on[0]; go(`the reader has the ${a.ack ? "Ack" : "Nack"} of delivery ${a.d} of ${a.m}`, (n) => { n.on.shift(); if (!answered(n.r, a, without) || !a.ack) return; n.had = n.had.filter((m) => m !== a.m); n.known = [...n.known, a.m].slice(-(without === "known" ? 1 : z.ids)); }); }
    if (seen.size > 600_000) throw new Error(`more than 600,000 states (${JSON.stringify(z)})`);
  }
  return { states: seen.size, run: null };
}
const SMALL: Size = { sent: 2, gives: 3, starts: 0, removes: 0, ids: 99, remembers: true };
const ORDER: [name: string, z: Size, wide?: true][] = [
  ["two messages, three deliveries of each", SMALL], ["three messages", { ...SMALL, sent: 3, gives: 2 }], ["a reader that remembers over a restart", { ...SMALL, starts: 1 }], ["a reader that starts at its commit", { ...SMALL, starts: 1, remembers: false }],
  ["the log removes two of three", { ...SMALL, sent: 3, gives: 2, removes: 2 }], ["the log removes one, and a reader that remembers starts again", { ...SMALL, gives: 2, removes: 1, starts: 1 }],
  ["a reader that starts twice at its commit", { ...SMALL, starts: 2, remembers: false }, true], ["four deliveries", { ...SMALL, gives: 4 }, true], ["three messages, three deliveries", { ...SMALL, sent: 3 }, true], ["three messages, two starts, two removed", { sent: 3, gives: 2, starts: 2, removes: 2, ids: 99, remembers: true }, true],
];
/** `place`: a log that removes messages, and a reader that does not know over a restart what the component has had */
const WITHOUT: [rule: Rule | "place", z: Size][] = [["place", { ...SMALL, gives: 2, removes: 1, starts: 1, remembers: false }], ["R1", SMALL], ["R3", SMALL], ["keeps", { ...SMALL, gives: 2, removes: 1 }], ["gap", { ...SMALL, gives: 2, removes: 1 }], ["waits", { ...SMALL, gives: 3, starts: 1, remembers: false }], ["A11", SMALL], ["known", { ...SMALL, sent: 3, gives: 2, starts: 1, remembers: false }]];

// ------------------------------------------------------------------ gaps
/** What a reader of a log with several keys has to do so that each message comes, and can be taken out:
 *    time      it hands a message over again after a time without an `Ack`, and not only after a `Nack` or a restart
 *    key       a key that waits holds back no other key
 *    commit    it commits an offset only when every message before it has its `Ack`
 *    identity  the id of a message has the topic's own identity in it, and not its name alone
 *    known     the runtime knows each message with its `Ack` that the log can send again
 *    had       it counts a delivery that was rejected for none (R3)
 *    number    where it knows over a restart what the component has, it knows with which delivery */
type Duty = "time" | "key" | "commit" | "identity" | "known" | "had" | "number";
/** `k`: a message of that key is sent; the topic is made `again`, from 0; the reader `starts` again, at its commit, once the answers to the one before it are in */
type Op = { k: string } | "again" | "starts";
interface Shared { /** in this order */ ops: Op[]; /** the places of the port */ max: number; /** a component that answers its messages only once it has two; one whose contract has a timeout; or one whose messages have a value with a window, which ends at any time, and which has no answer but the `Ack` */ kind?: "pairs" | "timeout" | "window" }
interface Many {
  op: number; log: { m: string; k: string; at: number }[]; top: number; life: number; commit: number; r: Record<string, Reader & { asked?: 1 }>; c: Record<string, { m: string; d: number } | null>;
  on: (Answer & { k: string })[]; done: string[]; known: string[]; /** the window of these has ended */ over: string[];
}
/** What goes wrong, each with a shortest run to it: a message is counted as done and had no `Ack` (`lost`); it runs again after it (`twice`); it does not come any more, though its key and a place are free (`stuck`) */
export function gaps(z: Shared, without?: Duty): { states: number; found: Partial<Record<"lost" | "twice" | "stuck", string>> } {
  const keys = [...new Set(z.ops.flatMap((o) => (typeof o === "object" ? [o.k] : [])))], of = <T>(f: () => T) => Object.fromEntries(keys.map((k) => [k, f()])) as Record<string, T>;
  const first: Many = { op: 0, log: [], top: 0, life: 0, commit: 0, r: of(() => ({ cur: null, acked: [] })), c: of(() => null), on: [], done: [], known: [], over: [] };
  const all = [first], from = [-1], said = [""], index = new Map([[JSON.stringify(first), 0]]), into: number[][] = [[]], moves = new Set<number>(), found: ReturnType<typeof gaps>["found"] = {};
  const run = (i: number, last = "") => { const l = last ? [last] : []; for (let j = i; j > 0; j = from[j]) l.unshift(said[j]); return l.join("; "); };
  for (let i = 0; i < all.length; i++) {
    const w = all[i], op = z.ops[w.op];
    if (all.length > 300_000) throw new Error("more than 300,000 states");
    // `duty`: the reader, the runtime, the component or a clock does it by itself, if it has to
    const go = (what: string, f: (n: Many) => void, { duty = true, component = false } = {}) => {
      const n = copy(w); f(n);
      // (only whether an answer names the last delivery matters: 1 is the last one, and 0 any other)
      for (const k of keys) { const d = n.r[k].cur?.d; for (const x of [n.c[k], ...n.on.filter((a) => a.k === k)]) if (x) x.d = Number(x.d === d); if (d) n.r[k].cur!.d = 1; }
      n.on.sort((a, b) => keys.indexOf(a.k) - keys.indexOf(b.k)); // (those of two keys have no order)
      const k = JSON.stringify(n); let at = index.get(k); if (at === i) return;
      if (at === undefined) { at = all.length; index.set(k, at); all.push(n); from.push(i); said.push(what); into.push([]); }
      if (duty) { into[at].push(i); if (component) moves.add(i); }
    };
    const wrong = (kind: "lost" | "twice", what: string) => { found[kind] ??= run(i, what); };
    if (op !== undefined && (op !== "starts" || !w.on.length)) go(typeof op === "object" ? `${op.k} is sent` : op === "again" ? "the topic is made again" : "the reader starts again", (n) => {
      n.op++;
      if (typeof op === "object") n.log.push({ m: `${n.life}:${n.top}`, k: op.k, at: n.top++ });
      else if (op === "again") { n.log = []; n.top = 0; n.life++; n.commit = 0; for (const k of keys) n.r[k].acked = []; } else for (const k of keys) n.r[k] = { cur: z.kind === "window" && n.r[k].cur ? { ...n.r[k].cur!, ...(without === "number" && { d: -1 }) } : null, acked: [] };
    }, { duty: false });
    const ready = (x: { m: string; k: string }) => (without === "commit" ? w.r[x.k].cur?.m === x.m : false) || w.r[x.k].acked.includes(x.m), to = Math.min(w.top, ...w.log.filter((x) => x.at >= w.commit && !ready(x)).map((x) => x.at));
    if (to > w.commit) go(`it commits ${to}`, (n) => { n.commit = to; });
    const roomFor = (k: string) => w.on.filter((a) => a.k === k).length < (keys.length > 1 ? 1 : 2); // (so many answers of a key on their way, at most)
    for (const k of keys) {
      const room = roomFor(k);
      const r = w.r[k], there = w.log.filter((x) => x.k === k && x.at >= w.commit);
      if (r.asked && without !== "time") go(`a time passes without an Ack for ${k}`, (n) => { delete n.r[k].asked; });
      if (!r.asked) for (const m of next(r, there.map((x) => x.m), w.on)) {
        const x = w.log.find((y) => y.m === m), id = without === "identity" ? m.slice(m.indexOf(":")) : m, name = `${m} of ${k}`;
        if (without === "key" && x && w.log.some((y) => y.at >= w.commit && y.at < x.at && !w.r[y.k].acked.includes(y.m))) continue;
        if (w.known.includes(id)) { if (!w.done.includes(m)) wrong("lost", `${name} is ignored, as one that had its Ack`); else go(`${name} comes again after its Ack, and is ignored`, (n) => { n.r[k].acked.push(m); if (n.r[k].cur?.m === m) n.r[k].cur = null; }); continue; }
        if (!w.c[k] && keys.filter((y) => w.c[y]).length >= z.max) { go(`${name} has no place`, (n) => { n.r[k].asked = 1; }); continue; }
        if (w.done.includes(m)) { wrong("twice", `${name} runs again after its Ack`); continue; }
        const give = (n: Many) => { n.r[k].asked = 1; return handed(n.r[k], m); };
        // (a message whose window has ended, and that the component has not had, is a gap: `Truncated` comes in its place, and has its `Ack` as any other)
        if (w.c[k] || (w.over.includes(m) && r.cur)) { go(`${name} comes again, and is rejected`, (n) => { n.r[k].asked = 1; if (without === "had" && n.r[k].cur) n.r[k].cur!.d = -1; }); continue; }
        go(`${name} is given`, (n) => { n.c[k] = { m, d: give(n) }; }, { component: true });
        if (z.kind !== "pairs" && room) for (const ack of z.kind === "window" ? [true] : [true, false]) go(`${name} is given, and has its ${ack ? "Ack" : "Nack"}`, (n) => { n.on.push({ k, m, d: give(n), ack, inStep: true }); }, { component: true });
      }
      const c = w.c[k];
      if (c && z.kind === "timeout") go(`the time of ${c.m} of ${k} is over in the contract`, (n) => { n.c[k] = null; }, { component: true });
      if (c && z.kind === "window" && !w.over.includes(c.m)) go(`the window of ${c.m} of ${k} ends`, (n) => { n.over.push(c.m); });
      if (c && (!z.kind || z.kind === "window") && room) for (const ack of z.kind ? [true] : [true, false]) go(`later ${c.m} of ${k} has its ${ack ? "Ack" : "Nack"}`, (n) => { n.on.push({ k, ...c, ack, inStep: false }); n.c[k] = null; }, { component: true });
    }
    if (z.kind === "pairs" && keys.every((k) => w.c[k] && roomFor(k))) go("it has two, and answers both", (n) => { for (const k of keys) { n.on.push({ k, ...n.c[k]!, ack: true, inStep: false }); n.c[k] = null; } }, { component: true });
    for (const a of keys.flatMap((k) => w.on.filter((x) => x.k === k).slice(0, 1))) go(`the reader has the ${a.ack ? "Ack" : "Nack"} of ${a.m} of ${a.k}`, (n) => {
      n.on.splice(w.on.indexOf(a), 1); const r = n.r[a.k];
      if (!answered(r, a)) return;
      delete r.asked;
      if (a.ack) { n.done.push(a.m); n.known = [...n.known, without === "identity" ? a.m.slice(a.m.indexOf(":")) : a.m].slice(-(without === "known" ? 1 : 99)); }
    });
  }
  const alive = new Set(moves); for (const x of alive) for (const y of into[x]) alive.add(y);
  for (let i = 0; i < all.length && !found.stuck; i++) {
    const w = all[i], m = alive.has(i) || w.op < z.ops.length || w.on.length ? undefined : w.log.find((x) => !w.done.includes(x.m) && !w.c[x.k] && keys.filter((y) => w.c[y]).length < z.max);
    if (m) found.stuck = `${run(i)} => ${m.m} of ${m.k} does not come any more, though its key and a place are free`;
  }
  return { states: all.length, found };
}
const j = { k: "j" }, k = { k: "k" }, GAPS: [name: string, z: Shared][] = [
  ["three messages of a key, and a restart", { ops: [k, k, k, "starts"], max: 1 }], ["two keys, one place", { ops: [j, k, k], max: 1 }], ["two keys, two places, and a restart", { ops: [j, k, "starts"], max: 2 }],
  ["a contract timeout", { ops: [k, k], max: 1, kind: "timeout" }], ["the topic is made again", { ops: [k, k, "again", k], max: 1 }], ["a component that needs two keys", { ops: [j, j, k], max: 2, kind: "pairs" }],
  ["a value with a window, and a restart", { ops: [k, k, "starts"], max: 1, kind: "window" }],
];
const DUTIES: [duty: Duty, z: Shared, finds: "lost" | "twice" | "stuck"][] = [
  ["time", { ops: [k], max: 1, kind: "timeout" }, "stuck"], ["key", { ops: [j, j, k], max: 2, kind: "pairs" }, "stuck"], ["commit", { ops: [k, "starts"], max: 1 }, "stuck"], ["identity", { ops: [k, "again", k], max: 1 }, "lost"], ["known", { ops: [k, k, "starts"], max: 1 }, "twice"],
  ["had", { ops: [k], max: 1, kind: "window" }, "stuck"], ["number", { ops: [k, "starts"], max: 1, kind: "window" }, "stuck"],
];

// ------------------------------------------------------------------ runtime
/** Two components, each right only before a broker that keeps a message until its `Ack`. `at once` answers in the step that takes the message: nothing of its key comes between a message that it refused and the same message again. `later` answers in
 *  the step of a message of another port, and there an earlier `Ack` can still be taken while it refuses the message, or while the message is on its way again. But once the message came twice after a `Nack`, another one comes only after another `Ack` */
export const service = `type K = opaque
type B = enum { one, two }
contract Jobs { key m: K  message Job(b: B)  message Truncated  message Ack  message Nack  queue 2
  protocol { initial R  R ? Job -> W  R ? Truncated -> W  W ! Ack -> E  W ! Nack -> R } }
contract Adm { key m: K  message Go(a: B)  queue 1  protocol { initial I  I ? Go -> I } }
contract Bell { key m: K  message Bad  queue 1  protocol { initial I  I ! Bad -> I } }
service S {
  provides jobs: Jobs
  provides adm: Adm
  provides bell: Bell
  property p: never bell!Bad
  faults { log on jobs }
}
`, head = `component C for S per m: K {
  var no: bool = false
  var was: B
`;
export const COMPONENTS: Record<"at once" | "later", string> = {
  "at once": `${head}  var ok: bool = false
  on jobs?Job(b) { if no and b != was { send bell!Bad }  was = b  if ok { no = false  send jobs!Ack } else { no = true  send jobs!Nack } }
  on jobs?Truncated { if no { send bell!Bad }  no = false  send jobs!Ack }
  on adm?Go(a) { ok = a == one }
}
`,
  later: `${head}  var busy: bool = false
  var again: int[0..2] = 0
  on jobs?Job(b) { if again == 2 and b != was { send bell!Bad }  if no and b == was and again < 2 { again = again + 1 }  was = b  busy = true }
  on jobs?Truncated { if again == 2 { send bell!Bad }  no = false  again = 0  send jobs!Ack }
  on adm?Go(a) { if busy { busy = false  if a == one { no = false  again = 0  send jobs!Ack } else { no = true  send jobs!Nack } } }
}
`,
};
interface Out { port: string; msg: string; id: string; ref?: string; answers?: { id?: string; receipt?: string } }
/** Logs by chance, with one key: the reader hands over, answers come, the log removes the oldest, the reader starts again. Then no more of this, until every message has its `Ack`. The first run with a breach, a broken property or a message without
 *  its `Ack`, or null */
export async function real(answersAt: keyof typeof COMPONENTS, seeds: number, without?: Rule): Promise<{ jobs: number; again: number; gaps: number; lost: number; rejected: number; bad: string | null }> {
  const comp = COMPONENTS[answersAt], v = check(service, comp, { maxStates: 20_000 }), met = { jobs: 0, again: 0, gaps: 0, lost: 0, rejected: 0 };
  if (v.result !== "proved") throw new Error(`the program is ${v.result}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-reader-"));
  try {
    const gen = await loadGenerated(load(service, comp), dir, "reader"), N = 6;
    for (let seed = 1; seed <= seeds; seed++) {
      let x = seed; const of = (n: number) => { x = (x + 0x6d2b79f5) | 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
      const told: string[] = [], out: Out[] = [], trail: string[] = [], done = new Set<string>(), step = new Map<string, boolean>();
      const rt = new Runtime(gen as never, { clock: () => 1000, externals: {}, output: (o) => { out.push(o as Out); }, onBreach: (_e, b) => { told.push(...b); }, onViolation: (_e, y) => { told.push(JSON.stringify(y)); } });
      let log = Array.from({ length: N }, (_y, n) => String(n)), commit = 0, gap = -1, go = 0, sends = 0, r: Reader = { cur: null, acked: [] };
      const number = (m: string) => Number(m.replace("gap to ", "")), on = (): Answer[] => out.filter((o) => o.port === "jobs").map((o) => { const [m, d] = o.answers!.receipt!.split("#"); return { m, d: Number(d), ack: o.msg === "Ack", inStep: step.get(o.id)! }; });
      const hand = () => {
        const missing = `gap to ${gap}`, there = [...(gap >= commit && !r.acked.includes(missing) ? [missing] : []), ...log.filter((m) => number(m) >= commit)], may = next(r, there, on(), without), m = may[of(may.length || 1)];
        if (m === undefined) return;
        const d = ++sends, before = new Set(out), g = rt.receive("#k", "jobs", m.startsWith("gap") ? "Truncated" : "Job", m.startsWith("gap") ? [] : [number(m) % 2 ? "one" : "two"], { id: `t/0/${m}`, key: "#k", receipt: `${m}#${d}` });
        for (const o of out) if (!before.has(o)) step.set(o.id, true);
        trail.push(`${m}: ${g.outcome}`);
        if (g.outcome === "received") handed(r, m, d); else if (g.outcome === "rejected") met.rejected++;
        if (g.outcome === "received") { if (m.startsWith("gap")) met.gaps++; else met.jobs++; if (done.has(m)) told.push(`${m} runs again after its Ack`); }
        if (g.outcome === "ignored") { if (!done.has(m)) told.push(`${m} is ignored, and had no Ack`); met.again++; r.acked.push(m); r.cur = null; }
      };
      const settle = () => {
        const a = on()[0], o = out.find((y) => y.port === "jobs"); if (!o) return;
        out.splice(out.indexOf(o), 1); const counts = answered(r, a, without); if (!counts) met.lost++; else if (a.ack) done.add(a.m);
        rt.settle("#k", "jobs", o.ref ?? o.id, counts ? "taken" : "lost"); trail.push(`${o.msg} of delivery ${a.d} of ${a.m}: ${counts ? "taken" : "lost"}`);
      };
      const say = (a: "one" | "two") => { const before = new Set(out), g = rt.receive("#k", "adm", "Go", [a], { id: `g${++go}`, key: "#k" }); for (const o of out) if (!before.has(o)) step.set(o.id, false); trail.push(`Go ${a}: ${g.outcome}`); };
      for (let t = 0; t < 150 && !told.length; t++) {
        const what = of(14);
        if (what < 5) hand(); else if (what < 8) say(of(3) ? "two" : "one"); else if (what < 11) settle();
        else if (what === 11) { while (r.acked.includes(String(commit)) || (commit <= gap && r.acked.includes(`gap to ${gap}`) && !log.includes(String(commit)))) commit++; }
        else if (what === 12 && of(4) === 0 && log.length) { const m = log.shift()!; if (r.cur?.m !== m && !r.acked.includes(m) && !done.has(m)) gap = number(m); if (without === "keeps" && r.cur?.m === m) r.cur = null; trail.push(`the log removes ${m}`); }
        else if (what === 13 && of(3) === 0) { r = { cur: r.cur, acked: [] }; trail.push("the reader starts again"); }
      }
      for (let t = 0; t < 200 && !told.length; t++) { hand(); say("one"); while (out.some((o) => o.port === "jobs")) settle(); }
      const left = log.filter((m) => !done.has(m)); if (!told.length && left.length) told.push(`${left.join(", ")} had no Ack`);
      if (told.length) return { ...met, bad: `seed ${seed}: ${trail.slice(-10).join("; ")} => ${told[0]}` };
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return { ...met, bad: null };
}

/** The runtime itself, and a message with a window whose `Ack` comes in a later step (`warning.window_ack_later`): the reader hands it over again each `time` minutes, and the `Ack` comes after 50, or, in the step that takes it, at once. When it is done, and what the
 *  next message of the key gets. `had`: R3, which counts no delivery that was rejected */
export async function windowed(time: number, had: boolean, later = true): Promise<string> {
  const MIN = 60_000, dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-window-"));
  const svc = `type K = opaque
contract Timed { key m: K  message Job(by: time[0s..1h])  message Truncated  message Ack  queue 1  protocol { initial R  R ? Job -> W  R ? Truncated -> W  W ! Ack -> E } }
service S { provides jobs: Timed  time { timer lag 1s }  faults { log on jobs } }
`, comp = `component C for S per m: K {
  timer work
  on jobs?Job(by) { start work after 50min${later ? "" : "  send jobs!Ack"} }
  on jobs?Truncated { send jobs!Ack }
  on work { ${later ? "send jobs!Ack" : ""} }
}
`;
  try {
    const gen = await loadGenerated(load(svc, comp), dir, "window"), out: Out[] = [], due: { timer: string; generation: number }[] = [], told: string[] = [], r: Reader = { cur: null, acked: [] };
    let now = 0, sends = 0;
    const rt = new Runtime(gen as never, { clock: () => now, output: (o) => { out.push(o as Out); }, schedule: (t) => { due.push(t as never); }, onBreach: (_e, b) => { told.push(...b); }, onViolation: (_e, y) => { told.push(JSON.stringify(y)); } });
    const give = () => { const d = ++sends, g = rt.receive("#k", "jobs", "Job", [60 * MIN], { id: "t/0/0", key: "#k", receipt: `0#${d}` }); if (g.outcome === "received" || !had) handed(r, "0", d); return `${g.outcome} ${g.reason ?? ""}`.trim(); };
    const settle = () => { for (const o of out.splice(0)) { const a = { m: "0", d: Number(o.answers!.receipt!.split("#")[1]), ack: true, inStep: !later }; rt.settle("#k", "jobs", o.ref ?? o.id, answered(r, a) ? "taken" : "lost"); } };
    const says = [give()]; settle();
    for (let t = time; r.cur && t < 50 * time; t += time) {
      if (now < 50 * MIN && t >= 50) { now = 50 * MIN; for (const x of due.splice(0)) rt.fire("#k", x.timer, x.generation); if (t > 50 && time < 50) settle(); if (!r.cur) break; }
      now = t * MIN; says.push(give()); settle();
    }
    const at = now / MIN, next = r.cur ? null : rt.receive("#k", "jobs", "Job", [now + 30 * MIN], { id: "t/0/1", key: "#k", receipt: "1#1" }).outcome;
    return `${[...new Set(says)].join(", ")}; ${next ? `done after ${at} min, the next one ${next}` : "never done"}${told.length ? `; told ${told[0]}` : ""}`;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("test/broker-log-reader.ts")) {
  let failures = 0; const line = (ok: boolean, t: string) => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${t}`); }, wide = process.argv.includes("--wide");
  console.log("order");
  for (const [name, z, w] of ORDER) { if (w && !wide) continue; const r = order(z); line(r.run === null, `${name}: ${r.states} states; ${r.run ?? "each run is one of the model"}`); }
  for (const [rule, z] of WITHOUT) { const r = order(z, rule === "place" ? undefined : rule); line(r.run !== null, `without ${rule}: ${r.run ?? "NOT FOUND"}`); }
  console.log("gaps");
  for (const [name, z] of GAPS) { const r = gaps(z), l = Object.values(r.found); line(!l.length, `${name}: ${r.states} states; ${l.join("\n         ") || "nothing lost, twice or stuck"}`); }
  for (const [duty, z, finds] of DUTIES) { const r = gaps(z, duty); line(!!r.found[finds], `without ${duty}: ${finds}: ${r.found[finds] ?? `NOT FOUND, but ${JSON.stringify(r.found)}`}`); }
  console.log("runtime");
  for (const at of ["at once", "later"] as const) { const r = await real(at, wide ? 1500 : 150); line(!r.bad && r.jobs > 1000 && r.again > 0 && r.gaps > 0 && (at === "at once" || (r.lost > 0 && r.rejected > 0)), `a component that answers ${at}: ${r.jobs} messages and ${r.gaps} gaps ran, ${r.again} came again after their Ack and did not, ${r.lost} answers were lost, ${r.rejected} deliveries rejected${r.bad ? `: ${r.bad}` : ""}`); }
  // (the time of the reader: before the `Ack` is sent, and with the `Ack` on its way)
  for (const time of [40, 61]) for (const [had, later, want] of [[true, true, /; done after (50|61) min, the next one received$/], [false, true, /rejected late; never done$/], [false, false, /^received; done after 0 min, the next one received$/]] as const) {
    const got = await windowed(time, had, later); line(want.test(got), `a value with a window, a reader with a time of ${time} min ${had ? "that counts no rejected delivery" : "that counts each delivery"}, the Ack ${later ? "after 50 min" : "at once"}: ${got}`);
  }
  for (const [rule, at] of [["R1", "at once"], ["R3", "later"], ["keeps", "at once"]] as const) { const r = await real(at, 300, rule); line(!!r.bad, `without ${rule}: ${r.bad ?? "NOT FOUND"}`); }
  console.log(`broker-log-reader: ${failures ? `${failures} failed` : "all ok"}`);
  if (failures) process.exit(1);
}
