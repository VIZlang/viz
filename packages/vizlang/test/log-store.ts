// The logs of a store (docs/design/log-store.md), on the reference model of the store: src/runtime/store/logs.ts and what memory.ts, rule.ts and faulty.ts have of it.
// The engine is tested against this model in test/log-engine.ts.
//
//   model   random frames, with and without an instance, on two logs of one store, against a log written a second time here, from the definition, on plain lists: after each
//           frame the state is the same in all that it has, and so are its sum, its bodies, its account and the places of its appends; and a frame that cannot apply (each kind) says
//           so and leaves everything as it was;
//   sum     what a store that breaks its promises can do with a log (log-store.md 3, Lemma S): each thing of a log that is another, or gone, or there again shows in the sum; the cases
//           of the table in log-proof.md 1.7, each of which passes without one part of the rule; and random runs in which any operation of any commit applies late, twice or
//           never, and a run is killed at any time: at each check that passes, an instance and its logs have what a chain of whole commits leaves, no answered commit is missing,
//           and a step is in both or in neither;
//   fence   a commit with appends of an older run, and a change of one: refused, and nothing applied; the components of one store are one fence and one stop record;
//   clock   the clock on record, the closings, and that no time goes back.
//
//   tsx test/log-store.ts [--quick] [--gate NAME] [--mutant NAME | --no-mutants] [--shard K/N]
// --shard: the K-th of N parts of the seeds of `model` and of `sum`, and of the mutations; the parts run side by side.
// The exit code is 1 when a gate fails on the code, or a mutation passes the gate that its row names, or cannot run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkArgs, partOf, passed } from "./durable-args.js";
import { checkNames } from "./names.js";
import { hashText, plain } from "./texts.js";
import type * as Real from "../src/runtime/store/index.js";
import type { Thing } from "../src/runtime/store/logs.js";
import type { Change, CommitId, FrameName, GroupRecord, Json, Key, LogPart, LogState, LogTxn, Position, Row, Snapshot, StepSpec, Txn } from "../src/runtime/store/index.js";

type M = typeof Real;
const here = path.dirname(fileURLToPath(import.meta.url)), storeDir = path.join(here, "..", "src", "runtime", "store");
const quick = process.argv.includes("--quick");
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
/** the part of the seeds, and of the other cases that a gate has many of, that this process runs: of --shard, and every one of a mutated store */
let spread: readonly number[] | null = null;
const mine = (i: number): boolean => !spread || i % spread[1]! === spread[0]! - 1;

interface Mutation { name: string; gate: string; what: string; file: string; from: string; to: string }
const MUTATIONS: Mutation[] = [
  // what a list of changes means
  { name: "append-start-moves", gate: "model", what: "an append moves the start of its piece", file: "logs.ts", from: "value: [end + 1, start] });", to: "value: [end + 1, end] });" },
  { name: "leave-start-stays", gate: "model", what: "a record leaves, and the start of its piece stays", file: "logs.ts", from: "Math.max(start, c.at[3] + 1)", to: "start" },
  { name: "remove-set-forgotten", gate: "model", what: "a group is removed, and its set of instances is not in `past`", file: "logs.ts", from: "past: [...s.past, g.set]", to: "past: s.past" },
  { name: "rest-stays", gate: "model", what: "another identity keeps what the restore before it had to do", file: "logs.ts", from: "const { rest: _, ...s } = self(); set(", to: "const s = self(); set(" },
  { name: "remove-rows-of-frame", gate: "model", what: "a group is removed, and what the same frame gave it stays in the plan", file: "logs.ts", from: "t.group === c.group) things.delete(name);", to: "t.group === c.group && false) things.delete(name);" },
  { name: "remove-weight-of-group", gate: "model", what: "a group is removed, and its rows stay in the sum", file: "logs.ts", from: "t.of === \"group\" && !t.value ? on.weightOf(t.id) : on.weight(t, name)", to: "on.weight(t, name)" },
  { name: "row-takes-kept", gate: "model", what: "a change of a row takes away the body that is kept aside for it", file: "logs.ts", from: "...(kept && { kept }) })); return;", to: "...(kept && !t && { kept }) })); return;" },
  { name: "kept-not-counted", gate: "model", what: "the bytes of the bodies that are kept aside are not counted", file: "logs.ts", from: "this.kept += t.value.size;", to: "" },
  { name: "kept-of-frame", gate: "model", what: "a body that is kept aside is looked for in the log, also when its record came in the same frame", file: "logs.ts", from: "own?.body ?? c.at", to: "c.at" },
  { name: "kept-first-gone", gate: "model", what: "of two bodies kept aside from one place, the first one's end is the other's too", file: "logs.ts", from: ".filter((o) => o !== e);", to: ".filter(() => false);" },
  { name: "floor-back", gate: "model", what: "a floor goes back", file: "logs.ts", from: "|| c.to < was) throw", to: ") throw" },
  { name: "make-again", gate: "model", what: "a log is made that is there", file: "logs.ts", from: "if (now({ of: \"log\" })) throw", to: "if (false) throw" },
  { name: "make-many", gate: "model", what: "a log of several pieces is made, which this version does not serve", file: "logs.ts", from: "if (c.layouts.length !== 1 || c.layouts[0]!.pieces !== 1) throw", to: "if (false) throw" },
  { name: "register-again", gate: "model", what: "a group is registered that is there", file: "logs.ts", from: "if (now({ of: \"group\", id: g.id })) throw", to: "if (false) throw" },
  { name: "size-any", gate: "model", what: "an append with a size that is not its record's", file: "logs.ts", from: "if (c.do === \"append\" && c.size !== sizeIn(c.key, text)) throw", to: "if (false) throw" },
  { name: "sender-taken", gate: "model", what: "an append of a registered sender is taken, and this version registers none", file: "logs.ts", from: "if (\"from\" in c) throw", to: "if (false) throw" },
  { name: "two-parts", gate: "model", what: "two parts of one log in one transaction", file: "logs.ts", from: "if (names.has(log)) throw", to: "if (false) throw" },
  { name: "sum-any", gate: "model", what: "a part whose sum is not that of its changes is applied", file: "memory.ts", from: "if (made.sum !== p.sum) throw", to: "if (false) throw" },
  { name: "count-unasked", gate: "model", what: "a part that was computed before the last frame of its log is applied", file: "memory.ts", from: "?.seen ?? 0) !== p.seen)", to: "?.seen ?? 0) < p.seen)" },
  { name: "keys-from-start", gate: "model", what: "the records of a key from an offset on are all of them", file: "logs.ts", from: "place(k.list, k.head, from)", to: "k.head" },
  { name: "records-cut-wrong", gate: "model", what: "what left from the start of a piece is let go, and the places of the others stay as they were", file: "logs.ts", from: "this.base += this.head; this.head = 0;", to: "this.head = 0;" },
  { name: "logged-lost", gate: "model", what: "the commit record does not say what its commit did to the logs", file: "rule.ts", from: "...(parts.length ? { logs: parts.map((p) => p.logged) } : {}),", to: "" },
  { name: "names-not-kept", gate: "model", what: "a commit that leaves a log alone forgets the last frame of its instance there", file: "rule.ts", from: "const logs = { ...read?.man.logs, ", to: "const logs = { " },
  // the sum and the check
  { name: "sum-unasked", gate: "sum", what: "what is there is not compared with the sum on record", file: "logs.ts", from: "if (log && log.found() !== log.sum) failed", to: "if (false) failed" },
  { name: "sum-of-log-alone", gate: "sum", what: "the sum has the names of the things, and not their values", file: "logs.ts", from: "sha256([name, value])", to: "sha256([name, value === null])" },
  { name: "last-by-count", gate: "sum", what: "the last frame of an instance is compared by its count alone", file: "logs.ts", from: "p?.seen !== q?.seen || p?.c !== q?.c;", to: "p?.seen !== q?.seen;" },
  { name: "last-unasked", gate: "sum", what: "an instance and a log are not compared", file: "logs.ts", from: "if (other(its, last)) failed", to: "if (false) failed" },
  { name: "last-missing-log", gate: "sum", what: "a log that an instance names and that is not there is not missed", file: "logs.ts", from: "last = D && log?.last(D);", to: "last = log ? log.last(D!) : its;" },
  { name: "expect-unasked", gate: "sum", what: "the frame that the executor expects is not asked for", file: "logs.ts", from: "if (expect !== undefined && other(log, expect)) failed", to: "if (false) failed" },
  { name: "frame-by-count", gate: "sum", what: "the row of a frame has the count alone in its name", file: "logs.ts", from: "return canonical([\"frame\", t.seen, t.c]);", to: "return canonical([\"frame\", t.seen]);" },
  { name: "one-frame-row", gate: "sum", what: "only the last frame has a row (as without D1)", file: "logs.ts", from: "if (f.seen !== on.seen || f.c !== on.c) set(", to: "set(" },
  { name: "one-log-named", gate: "sum", what: "the state of an instance names the first log alone that a step changed", file: "rule.ts", from: "...Object.fromEntries(parts.map(", to: "...Object.fromEntries(parts.slice(0, 1).map(" },
  { name: "change-two-logs", gate: "sum", what: "a commit without an instance on two logs is taken for one on the first", file: "memory.ts", from: "if (\"logs\" in T) throw", to: "if (false) throw" },
  // the fence
  { name: "change-unfenced", gate: "fence", what: "a change of a fenced run is applied", file: "memory.ts", from: "(g < this.F ? \"fenced\" : g !== this.F ? \"conflict\" : null), no", to: "(g < this.F && false ? \"fenced\" : null), no" },
  { name: "change-asked-once", gate: "fence", what: "a fence that an accessor of a change made while it was read is not seen", file: "memory.ts", from: "since = refuses();", to: "since = null as CommitResult | null;" },
  { name: "component-joins-twice", gate: "fence", what: "a component fences twice with one generation", file: "memory.ts", from: "all.served.size > 0 && !all.served.has(this.component) &&", to: "all.served.size > 0 &&" },
  { name: "component-stops-all", gate: "fence", what: "the stop record of a run is written when one of its components has stopped", file: "memory.ts", from: "if ([...served.values()].every((n) => n !== null)) stopRecs", to: "if ([...served.values()].some((n) => n !== null)) stopRecs" },
  { name: "component-one-name", gate: "fence", what: "two instances of one name, of two components, are one for a log", file: "logs.ts", from: "canonical([by.of ?? \"\", by.x]);", to: "canonical([by.x]);" },
  // the clock
  { name: "clock-back", gate: "clock", what: "the clock on record goes back", file: "logs.ts", from: "if (now! < least) throw", to: "if (false) throw" },
  { name: "clock-not-of-record", gate: "clock", what: "an append with another time than its frame", file: "logs.ts", from: "a.time !== now) throw", to: "a.time > now! + 60_000) throw" },
  { name: "clock-of-logs", gate: "clock", what: "a clock that the disk lost is not made up for by the times of the records", file: "memory.ts", from: "...[...this.logs.values()].map((l) => l.time)", to: "0" },
  { name: "clock-none", gate: "clock", what: "a commit without a clock on a store that has a log", file: "memory.ts", from: "if (!t?.parts.length && !this.all.logs.size) {", to: "if (!t?.parts.length && !t?.clock) {" },
  { name: "closing-open-run", gate: "clock", what: "a clock that is put on while the run goes on is no closing", file: "logs.ts", from: "if (this.clock && (this.fresh || shut !== undefined))", to: "if (this.clock && this.fresh)" },
  { name: "closing-before-record", gate: "clock", what: "a closing may begin before the clock that is on record", file: "logs.ts", from: "shut < (this.clock?.now ?? 0) || ", to: "" },
  { name: "closing-twice", gate: "clock", what: "the closing of a run that goes on stays with the clock", file: "logs.ts", from: "    this.clock = { now, next };\n", to: "    this.clock = { now, next, ...(shut !== undefined && { shut }) };\n" },
  { name: "closing-open-long", gate: "clock", what: "after a crash the store takes itself to have been open until the next opening", file: "../log/rules.ts", from: "shut: Math.min(clock.next, open), open }]", to: "shut: open, open }]" },
  { name: "closing-each-frame", gate: "clock", what: "each frame of a run tells of a closing", file: "logs.ts", from: "    this.fresh = false;\n", to: "" },
  { name: "closing-for-ever", gate: "clock", what: "a closing stays on record for ever", file: "../log/rules.ts", from: "i >= 0 && counted < GRACE; i--) { out", to: "i >= 0; i--) { out" },
];

let tmpRoot: string | null = null; // made at the first mutation, removed in main's finally
async function load(mu?: Mutation): Promise<M> {
  if (!mu) return await import("../src/runtime/store/index.js");
  tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-store-"));
  const dir = path.join(tmpRoot, mu.name, "store");
  fs.cpSync(storeDir, dir, { recursive: true });
  fs.cpSync(path.join(storeDir, "..", "log"), path.join(dir, "..", "log"), { recursive: true });
  const f = path.join(dir, mu.file), src = fs.readFileSync(f, "utf8"), n = src.split(mu.from).length - 1;
  if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${mu.file}`);
  checkNames(mu.name, mu.file, src, src.replace(mu.from, () => mu.to));
  fs.writeFileSync(f, src.replace(mu.from, () => mu.to));
  return await import(pathToFileURL(path.join(dir, "index.ts")).href) as M;
}
class Fails {
  list: string[] = [];
  ok(cond: boolean, what: string) { if (!cond && this.list.length < 5) this.list.push(what); return cond; }
}
/** what came of a call: its answer, or what it threw */
const said = (fn: () => unknown): string => { try { return String(fn()); } catch (e) { return `throws ${(e as Error).message}`; } };

// ---------------------------------------------------------------------------------------------------------------
// A log, written a second time: lists, and the definition of each change (log-proof.md 1.3)

interface Rec { at: Position; key: Key; size: number; time: number; hash: string; gen: number; c: CommitId; by?: { of?: string; x: string; v: number }; text: string }
type GroupOf = { rec: GroupRecord; rows: Record<Key, Pick<Row, "c" | "h" | "m">>; kept: Record<Key, { at: Position; size: number; hash: string; text: string }> };
interface Plain { self: { id: string; life: number; layouts: unknown[]; limits: unknown; past: string[]; rest?: unknown }; end: number; start: number; recs: Rec[]; groups: GroupOf[]; frames: FrameName[]; last: Record<string, FrameName>; seen: number; c: string; /** what left, which the log does not know */ left: Rec[] }
type Who = { gen: number; c: CommitId; by?: { of?: string; x: string; v: number } };
const copy = <T>(v: T): T => structuredClone(v);

/** the log after a frame, and where its appends are; none before its first one */
function after(was: Plain | undefined, changes: readonly Change[], who: Who): { log: Plain; at: { at: Position; hash: string }[] } {
  const l = was ? copy(was) : { end: 0, start: 0, recs: [], groups: [], frames: [], last: {}, seen: 0, c: "", left: [] } as unknown as Plain, at: { at: Position; hash: string }[] = [];
  const g = (id: string) => l.groups.find((x) => x.rec.id === id)!, sameAt = (p: Position, q: Position) => p.join() === q.join();
  for (const c of copy(changes) as Change[]) {
    if (c.do === "make") l.self = { id: c.id, life: 0, layouts: c.layouts, limits: c.limits, past: [] };
    else if (c.do === "append") { const here = [0, 0, 0, l.end++] as const, text = plain(c.body); l.recs.push({ at: here, key: c.key, size: c.size, time: c.time, hash: hashText(text), ...who, text }); at.push({ at: here, hash: hashText(text) }); }
    else if (c.do === "leave") { l.left.push(l.recs.find((r) => sameAt(r.at, c.at))!); l.recs = l.recs.filter((r) => !sameAt(r.at, c.at)); l.start = Math.max(l.start, c.at[3] + 1); }
    else if (c.do === "row") { if (c.row && Object.keys(c.row).length) g(c.group).rows[c.key] = c.row; else delete g(c.group).rows[c.key]; }
    else if (c.do === "keep") { const text = c.body === undefined ? l.recs.find((r) => sameAt(r.at, c.at))!.text : plain(c.body); g(c.group).kept[c.key] = { at: c.at, size: c.size, hash: hashText(text), text }; }
    else if (c.do === "unkeep") delete g(c.group).kept[c.key];
    else if (c.do === "floor") g(c.group).rec.floors[c.piece] = c.to;
    else if (c.do === "register") l.groups.push({ rec: c.group, rows: {}, kept: {} });
    else if (c.do === "remove") { l.self.past.push(g(c.group).rec.set); l.groups = l.groups.filter((x) => x.rec.id !== c.group); }
    else if (c.do === "limits") l.self.limits = c.limits;
    else if (c.do === "type") (l.self.layouts.at(-1) as { type: Json }).type = c.type;
    else { l.self.id = c.id; if (c.rest) l.self.rest = c.rest; else delete l.self.rest; }
  }
  l.frames = [...l.frames.filter((f) => f.seen === l.seen && f.c === l.c), { seen: l.seen + 1, c: who.c }];
  l.seen++; l.c = who.c;
  if (who.by) l.last[plain([who.by.of ?? "", who.by.x])] = { seen: l.seen, c: who.c };
  return { log: l, at };
}
/** the sum of a log (log-store.md 3): of every thing that it has, by its name */
function sumOf(l: Plain): string {
  const of: [unknown[], unknown][] = [[["log"], l.self], [["piece", 0, 0, 0], [l.end, l.start]], ...l.recs.map(({ text: _, ...r }): [unknown[], unknown] => [["record", ...r.at], r]), ...l.frames.map((f): [unknown[], unknown] => [["frame", f.seen, f.c], true]),
    ...Object.entries(l.last).map(([x, f]): [unknown[], unknown] => [["last", x], [f.seen, f.c]]),
    ...l.groups.flatMap((g): [unknown[], unknown][] => [[["group", g.rec.id], g.rec], ...Object.entries(g.rows).map(([k, r]): [unknown[], unknown] => [["row", g.rec.id, k], r]), ...Object.entries(g.kept).map(([k, { text: _, ...r }]): [unknown[], unknown] => [["kept", g.rec.id, k], r])])];
  let n = 0n;
  for (const [name, v] of of) n += BigInt(`0x${hashText(plain([plain(name), v]))}`);
  return (n % (1n << 256n)).toString(16).padStart(64, "0");
}
const sortedKeys = <T>(o: Iterable<[string, T]>): [string, T][] => [...o].sort(([a], [b]) => (a < b ? -1 : 1));
/** all that a log says, as one text: of the code's, and of the one above */
const shown = (l: LogState, body: (at: Position) => unknown): string => plain({
  name: l.name, self: { id: l.id, life: l.life, layouts: l.layouts, limits: l.limits, past: l.past, ...(l.rest && { rest: l.rest }) }, seen: l.seen, c: l.c, kept: l.kept, sum: l.sum, found: l.found(),
  pieces: l.pieces.map((p) => ({ layout: p.layout, piece: p.piece, end: p.end, start: p.start, count: p.records.count, bytes: p.records.bytes, recs: [...p.records].map((e) => [e, body(e.at)]), keys: sortedKeys([...new Set([...p.records].map((e) => e.key))].map((k) => [k, [...p.records.of(k)].map((e) => e.at[3])])) })),
  groups: l.groups.map(({ rows, ...rec }) => ({ rec, rows: sortedKeys(rows).map(([k, r]) => [k, r, r.kept ? body(r.kept.at) : null]) })),
});
const shownPlain = (name: string, l: Plain): string => plain({
  name, self: l.self, seen: l.seen, c: l.c, kept: l.groups.flatMap((g) => Object.values(g.kept)).reduce((n, k) => n + k.size, 0), sum: sumOf(l), found: sumOf(l),
  pieces: [{ layout: 0, piece: 0, end: l.end, start: l.start, count: l.recs.length, bytes: l.recs.reduce((n, r) => n + r.size, 0), recs: l.recs.map(({ text, ...e }) => [e, JSON.parse(text)]), keys: sortedKeys([...new Set(l.recs.map((r) => r.key))].map((k) => [k, l.recs.filter((r) => r.key === k).map((r) => r.at[3])])) }],
  groups: l.groups.map((g) => ({ rec: g.rec, rows: sortedKeys([...new Set([...Object.keys(g.rows), ...Object.keys(g.kept)])].map((k): [string, unknown] => { const kept = g.kept[k]; return [k, { ...g.rows[k], ...(kept && { kept: { at: kept.at, size: kept.size, hash: kept.hash } }) }]; })).map(([k, r]) => [k, r, g.kept[k] ? JSON.parse(g.kept[k]!.text) : null]) })),
});

/** numbers below `n`, the same for one seed */
function numbers(seed: number): (n: number) => number { let s = seed >>> 0 || 1; return (n) => { s = (Math.imul(s, 48271) + 11) >>> 0; s ^= s >>> 15; return (s >>> 3) % n; }; }

const group = (id: string): GroupRecord => ({ name: `g-${id}`, id, component: "K", set: `set-${id}`, by: "key", tells: true, began: { place: "left", from: [0], gone: 0 }, floors: [0] });
const LIMITS = { age: 1000, room: { bytes: 10_000, policy: "oldest" as const }, largest: 4000 };
/** changes that apply to a log as it is (none: they make it). The rules make other lists; the store takes every one that means something */
function changes(M: M, l: Plain | undefined, rnd: (n: number) => number, now: number, n: number): Change[] {
  const out: Change[] = [], BODIES: Json[] = [null, "a text, \u00e9 \ud83d\udca1", { z: 1, a: ["x\"y", -3] }, { text: "t".repeat(300) }], KEYS = ['"k1"', '"k2"', "7", '{"a":1}'];
  const w = { ...(l ? copy(l) : { groups: [], recs: [], left: [], end: 0, self: { past: [] } } as unknown as Plain) };
  const some = <T>(list: readonly T[]): T => list[rnd(list.length)]!, key = () => some(KEYS), put = (c: Change) => { out.push(c); };
  if (!l) put({ do: "make", id: `log-${rnd(9999)}`, layouts: [{ pieces: 1, type: { ok: "text" } }], limits: LIMITS });
  for (let i = 0; i < n; i++) {
    const g = w.groups.length ? some(w.groups) : undefined, r = w.recs.length ? w.recs[rnd(Math.min(3, w.recs.length))] : undefined, what = rnd(20);
    if (what < 7) { const k = key(), body = some(BODIES), size = M.sizeOf(k, body); put({ do: "append", key: k, size, time: now, body }); w.recs.push({ at: [0, 0, 0, w.end++], key: k, size } as unknown as Rec); }
    else if (what < 9 && r) { put({ do: "leave", at: r.at, why: "age" }); w.recs = w.recs.filter((x) => x !== r); }
    else if (what < 12 && g) { const k = key(), p: Position = [0, 0, 0, rnd(w.end + 1)]; put({ do: "row", group: g.rec.id, key: k, ...(rnd(4) && { row: { ...(rnd(2) && { c: p }), ...(rnd(2) && { h: { at: p, by: rnd(2) ? "x" : "y", ...(rnd(2) && { mark: true as const }), ...(rnd(2) && { again: now }) } }), ...(!rnd(3) && { m: p }) } }) }); }
    else if (what < 15 && g) { const k = key(), e = w.left.at(-1 - rnd(3)); if (r && rnd(3)) put({ do: "keep", group: g.rec.id, key: k, at: r.at, size: r.size }); else if (e) put({ do: "keep", group: g.rec.id, key: k, at: e.at, size: e.size, body: JSON.parse(e.text) as Json }); else continue; g.kept[k] = {} as never; if (!rnd(3)) { put({ do: "unkeep", group: g.rec.id, key: k }); delete g.kept[k]; } }
    else if (what === 15 && g) { const to = g.rec.floors[0]! + rnd(3); put({ do: "floor", group: g.rec.id, piece: 0, to }); g.rec.floors[0] = to; }
    else if (what === 16 && w.groups.length < 3) { const r = group(`${w.self.past.length + w.groups.length}-${rnd(1e6)}`); put({ do: "register", group: r }); w.groups.push({ rec: copy(r), rows: {}, kept: {} }); }
    else if (what === 17 && g && !rnd(4)) { put({ do: "remove", group: g.rec.id }); w.groups = w.groups.filter((x) => x !== g); w.self.past.push(""); }
    else if (what === 18) put(rnd(2) ? { do: "limits", limits: { ...LIMITS, age: rnd(99) } } : { do: "type", type: { n: rnd(9) } });
    else if (what === 19 && !rnd(5)) put({ do: "identity", id: `log-${rnd(9999)}`, ...(rnd(2) && { rest: [{ name: "other", id: "an old one" }] }) });
  }
  return out;
}

const specOf = (D: Snapshot, c: CommitId, g: number, over: Partial<StepSpec> = {}): StepSpec => ({ read: D, c, g, payload: { c }, step: "in", index: new Set(), acked: new Set(), firstOfRun: false, ...over });

// ---------------------------------------------------------------------------------------------------------------
// gate model

function gateModel(M: M, f: Fails): void {
  for (let seed = 1; seed <= (quick ? 12 : 60); seed++) {
    if (!mine(seed)) continue;
    const rnd = numbers(seed), s = new M.MemoryStore({ id: "S" }), model = new Map<string, Plain>(), g = 1, vs = new Map<string, number>(), K = s.view("K");
    s.fence(g); K.fence(g);
    let now = 1000;
    const all = (): string => plain([[...model.keys()].sort().map((n) => { const l = s.log(n)!; return shown(l, (at) => s.body(n, at)); }), s.logs(), s.times().clock, ["x", "y"].map((x) => [s.version(x), K.version(x)])]);
    for (let n = 1; n <= (quick ? 60 : 120); n++) {
      const c = M.commitId("r", n), names = rnd(4) ? [rnd(2) ? "L" : "other"] : ["L", "other"], x = rnd(2) ? "x" : "y", at = rnd(3) ? s : K, own = rnd(3) > 0;
      now += rnd(20);
      const clock = { now, next: now + 60_000 }, D = at.read(x), v = (D.state?.v ?? 0) + 1;
      const who: Who = { gen: g, c, ...(own && { by: { ...(at === K && { of: "K" }), x, v } }) };
      const parts = (own ? names : names.slice(0, 1)).map((name) => {
        const list = changes(M, model.get(name), rnd, now, 1 + rnd(6)), want = after(model.get(name), list, who), p = M.partOf(name, s.log(name), list, who);
        f.ok(plain(p.logged) === plain({ log: name, seen: want.log.seen, at: want.at }) && plain(p.frame) === plain({ seen: want.log.seen, c }), `seed ${seed}, frame ${n}: where its appends are, ${plain(p.logged)}, is not ${plain(want.at)}`);
        return { ...p, name, want: want.log };
      });
      let got: string;
      if (own) {
        const T = M.prepare(specOf(D, c, g, { logs: parts, clock }));
        f.ok(plain(T.commit.logs) === plain(parts.map((p) => p.logged)) && plain(T.state.man.logs) === plain({ ...D.state?.man.logs, ...Object.fromEntries(parts.map((p) => [p.name, p.frame])) }), `seed ${seed}, frame ${n}: the commit record, or the manifest, does not say what the commit did to the logs`);
        got = said(() => at.commit(x, v - 1, g, T));
        if (rnd(3) === 0 && got === "ok") { const E = at.read(x), T2 = M.prepare(specOf(E, `${c}.own`, g, { clock })); got = said(() => at.commit(x, v, g, T2)); f.ok(plain(T2.state.man.logs) === plain(T.state.man.logs) && !T2.commit.logs, `seed ${seed}, frame ${n}: the next commit, which leaves the logs alone, does not name the last frames`); }
      } else got = said(() => s.change(g, { c, clock, log: parts[0]!.part }));
      if (!f.ok(got === "ok", `seed ${seed}, frame ${n}: it is refused: ${got}`)) return;
      for (const p of parts) {
        model.set(p.name, p.want);
        const l = s.log(p.name)!, one = shown(l, (q) => s.body(p.name, q)), two = shownPlain(p.name, p.want);
        if (!f.ok(one === two, `seed ${seed}, frame ${n}, the log ${p.name}: ${plain(parts.map((q) => q.part.changes)).slice(0, 300)}: it is\n${one}\nand not\n${two}`)) return;
        const r = l.pieces[0]!.records, from = rnd(p.want.end + 1), recs = p.want.recs.filter((e) => e.at[3] >= from), k = recs[0]?.key ?? "7";
        f.ok([...r.from(from)].map((e) => e.at[3]).join() === recs.map((e) => e.at[3]).join() && [...r.of(k, from)].map((e) => e.at[3]).join() === recs.filter((e) => e.key === k).map((e) => e.at[3]).join() && r.get(from)?.at[3] === recs.find((e) => e.at[3] === from)?.at[3], `seed ${seed}, frame ${n}: the records from ${from} on, of all keys or of ${k}, are others`);
      }
      vs.set(x, v);
      for (const [view, of] of [[s, undefined], [K, "K"]] as const) for (const y of ["x", "y"]) for (const name of s.logs()) {
        const bad = M.checkLog(name, s.log(name), parts.find((p) => p.name === name)?.frame, { ...view.read(y), x: y, ...(of && { of }) });
        if (!f.ok(!bad.length, `seed ${seed}, frame ${n}: a check of an honest store: ${bad.join("; ")}`)) return;
      }
      if (n % 6 === 0) refusals(M, f, s, model, now, `seed ${seed}, after frame ${n}`, all);
      if (f.list.length) return;
    }
  }
  // another identity (a restore) says what the other stores have to do, and one that says nothing of them has nothing to do
  {
    const s = new M.MemoryStore(); s.fence(1);
    const rests = ([[{ name: "N", id: "old" }], undefined] as const).map((rest, i) => {
      const c = `r.${i}`, list: Change[] = [...(i ? [] : [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: LIMITS }] as Change[]), { do: "identity", id: `i${i}`, ...(rest && { rest: [...rest] }) }];
      const r = s.change(1, { c, clock: { now: 1, next: 1 }, log: M.partOf("L", s.log("L"), list, { gen: 1, c }).part }), l = s.log("L")!;
      return [r, l.id, l.rest ?? null, l.found() === l.sum];
    });
    f.ok(plain(rests) === plain([["ok", "i0", [{ name: "N", id: "old" }], true], ["ok", "i1", null, true]]), `what a restore has to do: ${plain(rests)}`);
  }
  // the records of one key among many, when most of what was there has left
  const s = new M.MemoryStore(); s.fence(1);
  const many = (list: Change[], n: number) => { const { part } = M.partOf("L", s.log("L"), list, { gen: 1, c: `m.${n}` }); return said(() => s.change(1, { c: `m.${n}`, clock: { now: 5, next: 5 }, log: part })); };
  many([{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: LIMITS }], 0);
  for (let n = 0; n < 40; n++) many(Array.from({ length: 100 }, (_, i): Change => ({ do: "append", key: `${i % 7}`, size: M.sizeOf(`${i % 7}`, i), time: 5, body: i })), 1 + n);
  for (let n = 0; n < 39; n++) many(Array.from({ length: 100 }, (_, i): Change => ({ do: "leave", at: [0, 0, 0, 100 * n + i], why: "room" })), 50 + n);
  const r = s.log("L")!.pieces[0]!.records;
  f.ok(r.count === 100 && [...r].map((e) => e.at[3]).join() === Array.from({ length: 100 }, (_, i) => 3900 + i).join() && [...r.of("3", 3950)].map((e) => e.at[3]).join() === Array.from({ length: 100 }, (_, i) => i).filter((i) => i % 7 === 3 && i >= 50).map((i) => 3900 + i).join() && r.get(3899) === undefined && r.get(3900)?.key === "0" && s.body("L", [0, 0, 0, 3950]) === 50, `of 4,000 records 3,900 left: the others are ${[...r].map((e) => e.at[3]).join().slice(0, 100)}`);
}

/** each kind of frame that does not apply: it says so, and everything is as it was */
function refusals(M: M, f: Fails, s: Real.MemoryStore, model: Map<string, Plain>, now: number, at: string, all: () => string): void {
  const l = model.get("L");
  if (!l) return;
  const was = all(), clock = { now, next: now }, one: Change = { do: "append", key: "7", size: M.sizeOf("7", 1), time: now, body: 1 }, who = { gen: 1, c: "no.1" };
  const ok = M.partOf("L", s.log("L"), [one], who).part, G = l.groups[0]?.rec;
  const bad: [string, () => unknown, string][] = [
    ["a part of a count before", () => s.change(1, { c: "no.1", clock, log: { ...ok, seen: ok.seen - 1 } }), "conflict"],
    ["a part of a count after", () => s.change(1, { c: "no.1", clock, log: { ...ok, seen: ok.seen + 1 } }), "conflict"],
    ["a part whose sum is not its own", () => s.change(1, { c: "no.1", clock, log: { ...ok, sum: "0".repeat(64) } }), "throws the log L: the sum"],
    ["a part whose sum is no sum", () => s.change(1, { c: "no.1", clock, log: { ...ok, sum: "0" } }), "throws a part of a log with a sum"],
    ["a part without a name", () => s.change(1, { c: "no.1", clock, log: { ...ok, log: "" } }), "throws a part of a log with a name"],
    ["a part with a count that is none", () => s.change(1, { c: "no.1", clock, log: { ...ok, seen: 1.5 } }), "throws a part of a log with a count"],
    ["a commit without an id", () => s.change(1, { clock, log: ok } as unknown as LogTxn), "throws a transaction with a commit id of type undefined"],
    ["two parts of one log", () => s.commit("z", 0, 1, { ...M.prepare(specOf(s.read("z"), "no.1", 1)), logs: [ok, ok], clock }), "throws two parts of the log L"],
    ["a step whose second part is of a count before", () => s.commit("z", 0, 1, { ...M.prepare(specOf(s.read("z"), "no.1", 1)), logs: [{ ...ok, log: "new", seen: 0 }, { ...ok, seen: ok.seen - 1 }], clock }), "conflict"],
    ["a step without a clock", () => s.commit("z", 0, 1, M.prepare(specOf(s.read("z"), "no.1", 1))), "throws a commit of a store that has a log"],
  ];
  const nope: [string, Change[], string][] = [
    ["a log made again", [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: LIMITS }], "there is one of this name"],
    ["a record that is not there leaves", [{ do: "leave", at: [0, 0, 0, l.end], why: "age" }], "a record is to leave"],
    ["a record leaves twice", [one, { do: "leave", at: [0, 0, 0, l.end], why: "age" }, { do: "leave", at: [0, 0, 0, l.end], why: "age" }], "a record is to leave"],
    ["a row of a group that is not there", [{ do: "row", group: "none", key: "7", row: {} }], "it has no group none"],
    ["a group that is not there is removed", [{ do: "remove", group: "none" }], "it has no group none"],
    ["an append with another size", [{ ...one, size: 3 } as Change], "an append of the size 3"],
    ["an append of a registered sender", [{ ...one, from: { registration: "r", incarnation: "i", n: 1 } } as Change], "an append of a registered sender"],
    ["a change that is not known", [{ do: "sing" } as unknown as Change], "a change that this version does not know (sing)"],
    ["a body that is no JSON", [{ ...one, body: 1.5 } as Change], "canonical JSON"],
    ...(G ? [["a group registered again", [{ do: "register", group: G }], "it has the group"], ["a floor that goes back", [{ do: "floor", group: G.id, piece: 0, to: G.floors[0]! - 1 }], "the floor 0 of"], ["a floor of another piece", [{ do: "floor", group: G.id, piece: 1, to: 5 }], "the floor 1 of"], ["a body kept aside from where none is", [{ do: "keep", group: G.id, key: "7", at: [0, 0, 0, l.end + 5], size: 1 }], "a body is to be kept aside"],
      ["a body that is not kept is let go", [{ do: "unkeep", group: G.id, key: "no such key" }], "no body is kept aside"], ["a row of a group that the same frame removes", [{ do: "remove", group: G.id }, { do: "row", group: G.id, key: "7", row: {} }], "it has no group"]] as [string, Change[], string][] : []),
  ];
  for (const [what, list, why] of nope) {
    // (the one who computes the part is told, and so is the one who gives the store a part of its own making)
    const own = said(() => M.partOf("L", s.log("L"), list, who));
    f.ok(own.startsWith("throws ") && own.includes(why), `${at}: ${what}: the part ${own.slice(0, 200)}`);
    bad.push([what, () => s.change(1, { c: "no.1", clock, log: { log: "L", seen: l.seen, sum: "0".repeat(64), changes: [one, ...list] } }), `throws`]);
  }
  bad.push(["a log of two pieces", () => s.change(1, { c: "no.1", clock, log: M.partOf("new", undefined, [{ do: "make", id: "i", layouts: [{ pieces: 2, type: null }], limits: LIMITS }], who).part }), "throws the log new: 1 layouts, of 2 pieces"]);
  bad.push(["a log that is not made", () => s.change(1, { c: "no.1", clock, log: { log: "new", seen: 0, sum: "0".repeat(64), changes: [one] } }), "throws the log new: there is none of this name"]);
  for (const [what, call, want] of bad) {
    const got = said(call);
    f.ok(got.startsWith(want) && all() === was, `${at}: ${what}: ${got.slice(0, 200)}${all() === was ? "" : ", and the store is not as it was"}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// gate sum: a store that breaks its promises

interface Node { k: "step" | "out" | "own"; px: number; pl: Record<string, number>; v: number; /** the instance, and each log, as it is after this commit */ x?: string; l: Record<string, string>; on: string[] }
type Put = { now: number[]; later: number[] };
/** One instance and up to two logs on the faulty store. `submit` computes a commit from what the last pass saw, gives it to the store, which does `put` of it, and remembers what it means. `pass` is the check */
class World {
  readonly s: Real.FaultyStore;
  readonly nodes: Node[] = [{ k: "own", px: 0, pl: {}, v: 0, x: "", l: {}, on: [] }];
  g = 0; x = 0; l: Record<string, number> = {}; n = 0; now = 1000;
  expect: { x: CommitId | null; l: Record<string, FrameName | null> } | undefined;
  answered: number[] = [];
  constructor(readonly M: M, readonly logs: string[]) { this.s = new M.FaultyStore(new M.MemoryStore({ id: "S" })); this.s.anyGen = true; }
  /** a run begins: it knows nothing of what is there */
  open(): void { this.s.fence(++this.g); this.expect = undefined; }
  submit(k: "step" | "out" | "own", put: (ops: number) => Put | "all", on: string[] = k === "own" ? [] : this.logs.slice(0, 1), list?: (name: string) => Change[]): number {
    const { M, s, g } = this, c = M.commitId(`c${g}`, ++this.n), D = s.read("x"), v = this.nodes[this.x]!.v + 1, who: Who = { gen: g, c, ...(k === "step" && { by: { x: "x", v } }) }, clock = { now: ++this.now, next: this.now };
    const node: Node = { k, px: this.x, pl: { ...this.l }, v: k === "out" ? 0 : v, l: {}, on };
    const parts = on.map((name) => {
      const l = s.log(name), had = l && l.seen ? l : undefined;
      const p = M.partOf(name, had, list?.(name) ?? [...(had ? [] : [{ do: "make", id: `i-${name}`, layouts: [{ pieces: 1, type: null }], limits: LIMITS }] as Change[]), { do: "append", key: "1", size: M.sizeOf("1", c), time: this.now, body: c }], who);
      // (what the commit means: a copy of the store as it is, and the commit applied to that)
      node.l[name] = `${p.frame.seen}/${p.frame.c}/${p.part.sum}`;
      return p;
    });
    const plan = (ops: unknown[]): Real.Plan => { const w = put(ops.length); return w === "all" ? { kind: "honest" } : { kind: "ops", now: w.now, later: w.later, answer: "ok" }; };
    s.plan = (q) => plan(q.ops); s.planLog = (q) => plan(q.ops);
    const E = (this.expect ?? { x: D.state?.c ?? null, l: Object.fromEntries(this.logs.map((n) => [n, s.log(n)?.seen ? { seen: s.log(n)!.seen, c: s.log(n)!.c } : null])) });
    this.expect = { x: k === "out" ? E.x : c, l: { ...E.l, ...Object.fromEntries(parts.map((p) => [p.part.log, p.frame])) } };
    const any = s.logs().length > 0 || on.length > 0, a = k === "out" ? s.change(g, { c, clock, log: parts[0]!.part }) : (() => { const T = M.prepare(specOf(D, c, g, { logs: parts, ...(any && { clock }) })); node.x = plain([T.state, [T.commit]]); return s.commit("x", v - 1, g, T); })();
    if (a !== "ok") throw new Error(`a commit is refused: ${a}`);
    return this.nodes.push(node) - 1;
  }
  /** what is wrong, by the check of the instance and of each log; if it passes: what the pass claims, and is not so */
  pass(acks = 0): { failed: string[]; lie?: string } {
    const { M, s } = this, D = s.read("x"), K = M.check(D, { g: this.g, ...(this.expect && { expect: this.expect.x }) });
    const failed = [...(K.verdict === "breach" ? K.failed : K.verdict === "pass" ? [] : ["fenced"]), ...this.logs.flatMap((n) => M.checkLog(n, s.log(n), this.expect?.l[n], { ...D, x: "x" }))];
    if (failed.length) return { failed };
    const is = (text: string, get: (n: Node) => string | undefined): number => (text === "" ? 0 : this.nodes.findIndex((n, i) => i > 0 && get(n) === text)), lies: string[] = [];
    const x = is(D.state ? plain([D.state, [...D.records.values()].filter((r) => r.v === D.state!.v)]) : "", (n) => n.x), l = Object.fromEntries(this.logs.map((name) => { const L = s.log(name); return [name, is(L?.seen ? `${L.seen}/${L.c}/${L.found()}` : "", (n) => n.l[name])]; }));
    if (x < 0 || Object.values(l).includes(-1)) return { failed, lie: `what is there is not what a commit left (the instance ${x}, the logs ${plain(l)})` };
    const chain = (at: number, next: (n: Node) => number): Set<number> => { const out = new Set<number>(); for (let i = at; i; i = next(this.nodes[i]!)) out.add(i); return out; };
    const cx = chain(x, (n) => n.px), cl = Object.fromEntries(this.logs.map((name) => [name, chain(l[name]!, (n) => n.pl[name] ?? 0)]));
    if (acks && !this.answered.includes(acks)) this.answered.push(acks);
    for (const i of this.answered) { const n = this.nodes[i]!; if (n.k !== "out" && !cx.has(i)) lies.push(`the answered commit ${i} (${n.k}) is not in the instance`); for (const name of n.on) if (!cl[name]!.has(i)) lies.push(`the answered commit ${i} (${n.k}) is not in the log ${name}`); }
    this.nodes.forEach((n, i) => { const is = [...(n.k === "out" ? [] : [cx.has(i)]), ...n.on.map((name) => cl[name]!.has(i))]; if (i && new Set(is).size > 1) lies.push(`of the commit ${i} (${n.k} on ${n.on.join(" and ")}) a part is there, and a part is not`); });
    this.x = x; this.l = l;
    return { failed, ...(lies.length && { lie: lies.join("; ") }) };
  }
  /** pending operations apply: those of a commit that `which` names */
  land(which: (op: string, call: number) => boolean): void { for (const p of [...this.s.pending]) if (which(this.M.opLabel(p.op), p.call)) this.s.land(p.id); }
}
const NOTHING = (): Put => ({ now: [], later: [] }), LATER = (n: number): Put => ({ now: [], later: Array.from({ length: n }, (_, i) => i) });
const limits = (age: number) => (): Change[] => [{ do: "limits", limits: { ...LIMITS, age } }];

function gateSum(M: M, f: Fails): void {
  // each thing of a log that is another, or gone, or there again
  {
    const s = new M.MemoryStore(); s.fence(1);
    const list: Change[] = [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: LIMITS }, { do: "register", group: group("1") }, ...[1, 2].map((b): Change => ({ do: "append", key: "1", size: M.sizeOf("1", b), time: 5, body: b })), { do: "row", group: "1", key: "1", row: { c: [0, 0, 0, 0], h: { at: [0, 0, 0, 1], by: "x" } } }, { do: "keep", group: "1", key: "1", at: [0, 0, 0, 1], size: 9 }];
    const D = s.read("x"), p = M.partOf("L", undefined, list, { gen: 1, c: "a.1", by: { x: "x", v: 1 } });
    s.commit("x", 0, 1, M.prepare(specOf(D, "a.1", 1, { logs: [p], clock: { now: 5, next: 5 } })));
    const l = s.made("L"), things = [...l.things()].map(({ t, place }) => ({ t, place })), kinds = new Set(things.map(({ t }) => t.of));
    const ok = () => M.checkLog("L", l, p.frame, { ...s.read("x"), x: "x" });
    f.ok(kinds.size === 8 && things.length === 9 && !ok().length, `a log with one thing of each kind: ${[...kinds].join()} (${things.length}), and its check says ${ok().join("; ")}`);
    for (const { t, place } of things) {
      const name = plain({ ...t, value: null });
      if (t.of !== "log" && t.of !== "piece" && t.of !== "last") { l.set({ ...t, value: null } as typeof t); f.ok(ok().some((w) => w.startsWith("L1")), `${name} is gone: the check says ${ok().join("; ")}`); if (t.of === "group") for (const u of things) if (u.t.of === "row" || u.t.of === "kept") l.set(t, place); }
      // (back as it was: the sum is what it was, whatever way led there)
      for (const u of things) l.set(u.t, u.place);
      f.ok(!ok().length, `${name} is back: the check says ${ok().join("; ")}`);
      const other = copy(t) as typeof t, v = other.value as Record<string, unknown>;
      if (t.of === "frame") continue;
      if (Array.isArray(v)) v[0] = 7; else if (t.of === "row") v.c = [0, 0, 0, 1]; else v[t.of === "log" ? "limits" : t.of === "group" ? "floors" : "size"] = 77 as never;
      l.set(other, place);
      f.ok(ok().some((w) => w.startsWith("L1")), `${name} is another: the check says ${ok().join("; ")}`);
      l.set(t, place);
    }
    for (const h of [{ by: "y" }, { mark: true as const }, { again: 9 }]) {
      const row = things.find(({ t }) => t.of === "row")!.t as Thing & { of: "row" };
      l.set({ ...row, value: { ...row.value, h: { ...row.value!.h!, ...h } } });
      f.ok(ok().some((w) => w.startsWith("L1")), `what a key holds is another, ${plain(h)}: the check says ${ok().join("; ")}`);
      l.set(row);
    }
    l.set({ of: "frame", seen: 9, c: "zz", value: true });
    f.ok(ok().some((w) => w.startsWith("L1")), "a frame that is no longer there is back: the check passes");
  }
  // what passes without one part of the rule (log-proof.md 1.7). `w` opens; each ends in a check that has to fail
  const scene = (what: string, logs: string[], play: (w: World) => void, why: RegExp): void => {
    const w = new World(M, logs);
    w.open();
    play(w);
    const { failed, lie } = w.pass();
    f.ok(failed.some((x) => why.test(x)), `${what}: the check ${failed.length ? `says ${failed.join("; ")}` : `passes${lie ? `, and ${lie}` : ""}`}`);
  };
  const base = (w: World): void => { const c = w.submit("out", () => "all"); f.ok(!w.pass(c).failed.length, "a log is made"); };
  const killed = (w: World): void => { w.open(); const p = w.pass(); f.ok(!p.failed.length && !p.lie, `the next run: ${[...p.failed, p.lie].join()}`); };
  scene("two runs submit a step each on one state, and the store applies the instance's part of one and the log's part of the other", ["L"], (w) => {
    base(w);
    const a = w.submit("step", LATER); killed(w);
    const b = w.submit("step", LATER);
    w.land((op, n) => (n === a ? /^[WID]/.test(op) : n === b && /^[RL]/.test(op)));
    w.open();
  }, /^L2/);
  scene("the store applies the state of a step, and not its log", ["L"], (w) => { base(w); w.submit("step", (n) => ({ now: [0, 1].filter((i) => i < n), later: [] })); w.open(); }, /^L2/);
  scene("the store applies the state of the first step on a log that it makes, and not the log", ["L"], (w) => { w.submit("step", () => ({ now: [0, 1], later: [] })); w.open(); }, /^L2/);
  scene("the store applies the log of a step, and not its state", ["L"], (w) => { base(w); const a = w.submit("step", LATER); w.land((op, n) => n === a && /^[RL]/.test(op)); w.open(); }, /^L2/);
  scene("a step on two logs, of which the store applies one", ["L", "N"], (w) => { base(w); const a = w.submit("step", LATER, ["L", "N"]); w.land((op, n) => n === a && !op.startsWith("R(N") && !op.startsWith("L(N")); w.open(); }, /^L2.*N/);
  scene("an append that was answered, and an older frame of the same count that comes after it", ["L"], (w) => {
    base(w);
    const a = w.submit("out", LATER); killed(w);
    const b = w.submit("out", () => "all"); f.ok(!w.pass(b).failed.length, "the second append is there");
    w.land((_, n) => n === a);
    w.open();
  }, /^L1/);
  scene("an append that the store left out, and another one of the same count in its place, in one run", ["L"], (w) => {
    base(w);
    const a = w.submit("out", LATER); killed(w);
    w.submit("out", NOTHING);
    w.land((_, n) => n === a);
  }, /^L0/);
  scene("a change that the store left out", ["L"], (w) => { base(w); w.submit("out", NOTHING); }, /^L0/);
  scene("an older frame that comes over two answered ones, when all that is left of a later one is what it took away", ["L"], (w) => {
    base(w);
    const a = w.submit("out", LATER, ["L"], limits(1)); killed(w);
    for (const age of [2, 3]) { const b = w.submit("out", () => "all", ["L"], limits(age)); f.ok(!w.pass(b).failed.length, "an answered change is there"); }
    const d = w.submit("out", LATER, ["L"], limits(4));
    w.land((op, n) => n === d && op.includes("gone"));
    w.land((_, n) => n === a);
    w.open();
  }, /^L1/);
  // a commit from outside on two logs is no commit: each log would be right by itself when the store applies one
  {
    const s = new M.MemoryStore(); s.fence(1);
    const parts = ["L", "N"].map((n): LogPart => M.partOf(n, undefined, [{ do: "make", id: n, layouts: [{ pieces: 1, type: null }], limits: LIMITS }], { gen: 1, c: "a.1" }).part), clock = { now: 1, next: 1 };
    const got = said(() => s.change(1, { c: "a.1", clock, log: parts[0], logs: parts } as unknown as LogTxn));
    f.ok(got.includes("a commit without an instance is of one log") && !s.logs().length, `a change of two logs: ${got}, and the store has the logs ${s.logs().join()}`);
  }
  // random runs
  let passes = 0, late = 0;
  for (let seed = 1; seed <= (quick ? 1500 : 20_000) && !f.list.length; seed++) {
    if (!mine(seed)) continue;
    const rnd = numbers(seed * 7919), logs = rnd(3) ? ["L"] : ["L", "N"], w = new World(M, logs), much = 2 + rnd(8);
    const put = (n: number): Put | "all" => {
      if (!rnd(2)) return "all";
      const out: Put = { now: [], later: [] }, way = rnd(4);
      if (way === 0) return LATER(n);
      for (let i = 0; i < n; i++) { const r = rnd(much); if (r === 0 && way === 1) continue; if (r <= 1) out.later.push(i, ...(rnd(4) ? [] : [i])); else out.now.push(i); }
      return out;
    };
    let opened = false;
    for (let n = 0; n < 12; n++) {
      if (!opened) {
        w.open();
        if (rnd(2)) w.land(() => rnd(2) > 0);
        const p = w.pass();
        if (!f.ok(!p.lie, `seed ${seed}: a run opens, and ${p.lie}`)) break;
        if (p.failed.length) { if (!w.s.pending.length) break; w.land(() => rnd(3) > 0); continue; }
        opened = true; passes++; if (w.s.faults) late++;
      }
      const k = (["step", "step", "out", "own"] as const)[rnd(4)]!, c = w.submit(k, put, k === "step" ? logs.slice(rnd(logs.length)) : k === "out" ? [logs[rnd(logs.length)]!] : []);
      if (!rnd(4)) { opened = false; continue; } // (killed before its check)
      if (!rnd(3)) w.land(() => rnd(2) > 0);
      const p = w.pass(c);
      if (!f.ok(!p.lie, `seed ${seed}: the commit ${c} is answered, and ${p.lie}`)) break;
      if (p.failed.length) { opened = false; continue; }
      passes++; if (w.s.faults) late++;
      if (!rnd(4)) opened = false;
    }
  }
  f.ok(f.list.length > 0 || late > (quick ? 500 : 5000) / (spread?.[1] ?? 1), `the random runs are no test: ${passes} checks passed, ${late} of them after a fault`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate fence

function gateFence(M: M, f: Fails): void {
  const make: Change[] = [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: LIMITS }], append = (b: Json, time: number): Change => ({ do: "append", key: "1", size: M.sizeOf("1", b), time, body: b });
  const s = new M.MemoryStore({ id: "S" }), clock = { now: 5, next: 5 };
  f.ok(s.fence(1) === "ok" && s.change(1, { c: "a.1", clock, log: M.partOf("L", undefined, [...make, append(1, 5)], { gen: 1, c: "a.1" }).part }) === "ok", "a log is made");
  // an older run, which computed its commits before the fence of the next one
  const T = M.prepare(specOf(s.read("x"), "a.2", 1, { logs: [M.partOf("L", s.log("L"), [append(2, 5)], { gen: 1, c: "a.2", by: { x: "x", v: 1 } })], clock })), C = { c: "a.3", clock, log: M.partOf("L", s.log("L"), [append(3, 5)], { gen: 1, c: "a.3" }).part };
  const was = s.identity().incarnation;
  f.ok(s.fence(2) === "ok" && s.identity().incarnation !== was && /^[0-9a-f]{32}$/.test(was), "another run has another incarnation");
  const shot = () => plain([shown(s.log("L")!, (at) => s.body("L", at)), s.times(), s.read("x").state]), before = shot();
  f.ok(s.commit("x", 0, 1, T) === "fenced" && s.change(1, C) === "fenced" && s.change(1, { c: "a.4", clock }) === "fenced" && shot() === before, "a step with an append, an append from outside and a clock of a fenced run: each is fenced, and applies nothing");
  f.ok(s.change(3, C) === "conflict" && s.commit("x", 0, 3, T) === "conflict" && shot() === before, "of a run above the fence: each is a conflict, and applies nothing");
  // a fence, or a frame, that comes while the store reads the transaction
  for (const how of ["fence", "frame"]) {
    const t = new M.MemoryStore(); t.fence(1); t.change(1, { c: "a.1", clock, log: M.partOf("L", undefined, make, { gen: 1, c: "a.1" }).part });
    const at = (c: string, by?: { x: string; v: number }) => M.partOf("L", t.log("L"), [append(c, 5)], { gen: 1, c, ...(by && { by }) }), one = at("a.2"), two = { c: "a.3", clock, log: at("a.3").part }, step = M.prepare(specOf(t.read("x"), "a.4", 1, { logs: [at("a.4", { x: "x", v: 1 })], clock }));
    let n = 0;
    const once = () => { if (n++) return; if (how === "fence") t.fence(2); else t.change(1, { c: "a.2", clock, log: one.part }); }, want = how === "fence" ? "fenced" : "conflict";
    const slow = <T extends object>(o: T, k: keyof T): T => { const v = o[k]; return Object.defineProperty({ ...o }, k, { enumerable: true, get: () => { once(); return v; } }); };
    const got = said(() => t.change(1, { ...two, log: slow(two.log, "changes") }));
    n = 0;
    const t2 = said(() => t.commit("x", 0, 1, { ...step, logs: [slow(step.logs![0]!, "changes")] }));
    f.ok(got === want && (how === "fence" ? t2 === "fenced" : t2 === "conflict") && t.log("L")!.pieces[0]!.end === (how === "fence" ? 0 : 1) && t.read("x").state === null, `a ${how} that comes while a transaction is read: a change is ${got}, a step ${t2}`);
  }
  // the components of one store
  const A = new M.MemoryStore({ id: "S" }), B = A.view("B");
  f.ok(A.view("B") === B && B.component === "B" && A.component === undefined && B.id() === "S", "a component is there once, and its store is the same");
  f.ok(A.fence(1) === "ok" && B.fence(1) === "ok" && A.fence(1) === "fenced" && B.fence(1) === "fenced" && plain(B.stops()) === plain({ stopped: [], fenced: [1] }), "each component fences once, and it is one fence of the store");
  for (const v of [A, B]) {
    const c = v === A ? "a.1" : "b.1", p = M.partOf("L", A.log("L"), v === A ? [...make, append("A", 5)] : [append("B", 5)], { gen: 1, c, by: { ...(v === B && { of: "B" }), x: "x", v: 1 } });
    f.ok(said(() => v.commit("x", 0, 1, M.prepare(specOf(v.read("x"), c, 1, { logs: [p], clock })))) === "ok", `a step of ${v.component ?? "the first component"} on the log`);
  }
  const L = A.log("L")!;
  f.ok(A.list().join() === "x" && B.list().join() === "x" && A.read("x").state?.c === "a.1" && B.read("x").state?.c === "b.1" && plain([...L.pieces[0]!.records].map((e) => (e as Real.StoredEntry).by)) === plain([{ x: "x", v: 1 }, { of: "B", x: "x", v: 1 }]), "two instances of one name, of two components, are two");
  f.ok(!M.checkLog("L", L, undefined, { ...A.read("x"), x: "x" }).length && !M.checkLog("L", L, undefined, { ...B.read("x"), x: "x", of: "B" }).length && M.checkLog("L", L, undefined, { ...B.read("x"), x: "x" }).length === 1, "each of them has its own last frame on the log");
  B.stop(1, { reason: "b" }); B.stop(1, { reason: "again" });
  f.ok(!A.stops().stopped.length && A.stopRecord(1) === undefined, "one component has stopped, and the other can still act: there is no stop record");
  A.stop(1, { reason: "a", nonce: "n" });
  f.ok(A.stops().stopped.join() === "1" && plain(A.stopRecord(1)) === plain({ reason: "a", nonce: "n" }) && plain(B.stopRecord(1)) === plain({ reason: "b" }) && plain(A.view("C").stopRecord(1)) === plain({ reason: "a stop of a run that did not serve this component" }), `both have stopped: the record is ${plain(A.stopRecord(1))}, and ${plain(B.stopRecord(1))} of the other`);
  A.stop(7, { operator: true });
  f.ok(plain(B.stopRecord(7)) === plain({ operator: true }), "the stop record of an operator is of every component");
  f.ok(A.view("C").fence(1) === "fenced", "a component that begins when its run has its stop record");
  f.ok(B.fence(2) === "ok" && A.commit("x", 1, 1, M.prepare(specOf(A.read("x"), "a.9", 1, { clock }))) === "fenced", "a fence of one component alone fences the older run of each");
  B.stop(2, { reason: "only b" });
  f.ok(plain(A.stopRecord(2)) === plain({ reason: "only b" }), "the record of a run with one component is its notice, as it always was");
}

// ---------------------------------------------------------------------------------------------------------------
// gate clock

function gateClock(M: M, f: Fails): void {
  const s = new M.MemoryStore(), make: Change[] = [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: LIMITS }], MIN = 60_000;
  let n = 0;
  const put = (g: number, now: number, next: number, list?: Change[], name = "L"): string => { const c = `k.${++n}`; return said(() => s.change(g, { c, clock: { now, next }, ...(list && { log: M.partOf(name, s.log(name), list, { gen: g, c }).part }) })); };
  const append = (time: number): Change => ({ do: "append", key: "1", size: M.sizeOf("1", 1), time, body: 1 }), closings = () => plain(s.times().closings.map((c) => [c.shut, c.open]));
  s.fence(1);
  f.ok(put(1, 5, 5).startsWith("throws a clock to put on record, and the store has no log") && plain(s.times()) === plain({ clock: null, closings: [], least: 0 }), "a store without a log has no clock on record");
  f.ok(said(() => s.commit("x", 0, 1, M.prepare(specOf(s.read("x"), "x.1", 1)))) === "ok", "a step on a store without a log needs no clock");
  f.ok(put(1, 1000, 1000 + MIN, [...make, append(1000)]) === "ok" && put(1, 1000, 1000 + MIN) === "ok" && closings() === "[]", "the first run has no closing before it");
  f.ok(said(() => s.commit("x", 1, 1, M.prepare(specOf(s.read("x"), "x.2", 1)))).startsWith("throws a commit of a store that has a log"), "a step on a store that has a log puts the clock on record");
  for (const [what, now, next, list, why] of [["goes back", 999, 2000, undefined, "does not go back"], ["ends before it begins", 2000, 1999, undefined, "puts the clock on record"], ["is no whole number", 2000.5, 3000, undefined, "puts the clock on record"], ["is not that of its append", 2000, 3000, [append(1999)], "an append has the time 1999"], ["is before its append", 2000, 3000, [append(2001)], "an append has the time 2001"]] as [string, number, number, Change[] | undefined, string][])
    f.ok(put(1, now, next, list).includes(why) && plain(s.times().clock) === plain({ now: 1000, next: 1000 + MIN }), `a clock that ${what} is ${put(1, now, next, list)}`);
  // a run that is killed: the store takes itself to have been open until the clock would have been on record again, or until the opening
  f.ok(put(1, 5000, 5000 + MIN) === "ok" && s.fence(2) === "ok" && closings() === "[]" && put(2, 500_000, 500_000 + MIN) === "ok" && closings() === plain([[65_000, 500_000]]) && put(2, 500_001, 500_001) === "ok" && closings() === plain([[65_000, 500_000]]), `a run that was killed is shut a minute after its last clock: ${closings()}`);
  s.fence(3); put(3, 500_002, 600_000);
  f.ok(closings() === plain([[65_000, 500_000], [500_001, 500_002]]), `a run that stopped at ${500_001} is shut then: ${closings()}`);
  s.fence(4); put(4, 550_000, 560_000);
  f.ok(closings() === plain([[65_000, 500_000], [500_001, 500_002], [550_000, 550_000]]), `an opening before the next clock was due: ${closings()}`);
  // what was open for 15 minutes since, by its own count, moves no deadline any more
  const long = 550_000 + 15 * MIN;
  put(4, long - 2, long - 2); s.fence(5); put(5, long + 9_000_000, long + 9_000_000);
  f.ok(closings() === plain([[550_000, 550_000], [long - 2, long + 9_000_000]]), `open for 15 minutes since the first two closings, and not since the third: ${closings()}`);
  put(5, long + 9_000_000 + 15 * MIN, long + 9_000_000 + 15 * MIN); s.fence(6); put(6, 99_000_000, 99_000_000);
  f.ok(closings() === plain([[long + 9_000_000 + 15 * MIN, 99_000_000]]), `open for 15 minutes since each of them: ${closings()}`);
  // a clock that is put on while the run goes on, or a machine that slept: a closing as between two runs. A wait that was open then ends after what it had left, and after 15 minutes at the most (`due` of the rules)
  const due = (from: number, length: number) => s.times().closings.reduce((d, { shut, open }) => (shut >= from && d > shut ? Math.max(d, open + Math.min(d - shut, 15 * MIN)) : d), from + length), t0 = 100_000_000, HOUR = 60 * MIN;
  const jump = (g: number, now: number, shut: number | undefined) => { const c = `k.${++n}`; return said(() => s.change(g, { c, clock: { now, next: now + MIN, ...(shut !== undefined && { shut }) } })); };
  f.ok(jump(6, t0, undefined) === "ok" && jump(6, t0 + 5 * HOUR, t0 + MIN) === "ok" && closings() === plain([[99_000_000, 99_000_000], [t0 + MIN, t0 + 5 * HOUR]].slice(1)) || closings().endsWith(plain([t0 + MIN, t0 + 5 * HOUR]) + "]"), `a clock that is put on by hours: ${closings()}`);
  const waits = (): number[] => [due(t0, 6 * MIN), due(t0, 2 * HOUR), due(t0 - MIN, 40), due(t0 + 5 * HOUR, MIN)].map((d) => d - t0), want = [5 * HOUR + 5 * MIN, 5 * HOUR + 15 * MIN, 40 - MIN, 5 * HOUR + MIN];
  f.ok(plain(waits()) === plain(want), `the waits end ${plain(waits())} after it, and not ${plain(want)}`);
  const then = closings();
  f.ok(plain(s.times().clock) === plain({ now: t0 + 5 * HOUR, next: t0 + 5 * HOUR + MIN }) && s.fence(7) === "ok" && closings() === then && jump(7, t0 + 5 * HOUR, t0 + 5 * HOUR) === "ok" && closings() === `${then.slice(0, -1)},${plain([t0 + 5 * HOUR, t0 + 5 * HOUR])}]` && plain(waits()) === plain(want), `and after a start right behind it: ${closings()}, ${plain(waits())}`);
  for (const [what, shut] of [["before the clock on record", t0], ["after now", t0 + 7 * HOUR], ["at no whole number", t0 + 5 * HOUR + 0.5]] as const) f.ok(jump(7, t0 + 6 * HOUR, shut).includes("it was not closed from") && closings().startsWith(then.slice(0, -1)), `a closing that begins ${what}: ${closings()}`);
  // a clock that the store lost: what the records say is the least
  const w = new World(M, ["L"]);
  w.open();
  w.now = 7000; w.submit("out", () => "all"); w.pass();
  w.now = 9000; w.submit("step", (ops) => ({ now: Array.from({ length: ops - 1 }, (_, i) => i), later: [ops - 1] }));
  f.ok(w.s.times().clock?.now === 7001 && w.s.times().least === 9001 && !w.pass().failed.length, `a step whose clock the store lost: the clock on record is at ${w.s.times().clock?.now}, and a run begins at ${w.s.times().least} at least`);
}

// ---------------------------------------------------------------------------------------------------------------

const GATES: [string, (M: M, f: Fails) => void][] = [["model", gateModel], ["sum", gateSum], ["fence", gateFence], ["clock", gateClock]];

async function main(): Promise<number> {
  checkArgs(["quick", "no-mutants"], { gate: GATES.map(([n]) => n), mutant: MUTATIONS.map((m) => m.name), shard: /^[1-9]\d*\/[1-9]\d*$/ });
  const only = argOf("gate"), one = argOf("mutant"), none = process.argv.includes("--no-mutants"), t0 = performance.now();
  if (one && none) throw new Error("--mutant and --no-mutants exclude each other");
  const shard = argOf("shard"), all = one || none ? [] : MUTATIONS.filter((m) => !only || m.gate === only), part = shard && all.length ? partOf(all, shard) : undefined, list = one ? MUTATIONS.filter((m) => m.name === one) : part?.list ?? all;
  if (shard && one) throw new Error("--shard takes a part of the gates and of the mutations, and --mutant names one");
  spread = shard ? shard.split("/").map(Number) : null;
  let failed = 0;
  const attempt = (M: M, g: (M: M, f: Fails) => void) => { const f = new Fails(); try { g(M, f); } catch (e) { f.list.push(`throws: ${(e as Error).stack ?? String(e)}`); } return f.list; };
  if (!one) {
    console.log("the store's code:");
    const M = await load();
    for (const [n, g] of GATES.filter(([n]) => !only || n === only)) {
      const t = performance.now(), fails = attempt(M, g);
      console.log(`  ${fails.length ? "FAIL" : "ok  "} ${n} (~${((performance.now() - t) / 1000).toFixed(1)} s)${fails.map((x) => `\n         ${x.slice(0, 4000)}`).join("")}`);
      if (fails.length) failed++;
    }
  }
  spread = null;
  if (list.length) console.log("the mutations; each must fail the gate it names:");
  for (const mu of list) {
    const fails = attempt(await load(mu), GATES.find(([n]) => n === mu.gate)![1]), broken = fails.some((x) => /\b(ReferenceError|SyntaxError)\b/.test(x)), bad = broken || !fails.length;
    console.log(`  ${bad ? "FAIL" : "ok  "} ${mu.name}: ${mu.what}: ${broken ? "it cannot run" : bad ? `survives gate ${mu.gate}` : `fails ${mu.gate}`}`);
    if (fails.length) console.log(`         ${mu.gate}: ${fails[0]!.slice(0, 300).replace(/\n/g, " ")}`);
    if (bad) failed++;
  }
  console.log(failed ? `log-store: ${failed} FAILED` : `log-store: ${passed({ gate: only, code: !one, mutants: list.length, one, ...(part && { part: { ...part, of: all.length } }) })}${shard ? ` (the part ${shard} of the cases)` : ""} (~${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return failed ? 1 : 0;
}
let code = 1;
try { code = await main(); } finally { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); }
process.exit(code);
