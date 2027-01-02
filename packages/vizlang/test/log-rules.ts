// The rules of the native log (src/runtime/log/rules.ts), against the statements that they are for (docs/design/0.4-log.md 3.1 and 10.2,
// docs/design/log-proof.md 1.5), which test/log-world.ts has as a book of its own:
//   - every run of each written case, and of every log of 3 operations in each setting, up to the names of the keys: in each state the
//     book is asked for each group, key and offset, and from each state a run has to lead to one in which all is done;
//   - the time while the store was closed: every history of 3 closings out of a list, against what is left of each wait;
//   - what a rule refuses, and what it throws at, each by a call; and a floor that was held for long;
//   - room in a log that refuses: what leaves, and who is in the way, against a walk through the whole log; and how much of the log is looked at for it;
//   - long runs by chance: up to 9 keys and 4 groups, two logs, limits that change, a clock that jumps, a store that is closed in between, also by
//     a crash. Some of them, and each case, on the reference store too: each rule is asked on its logs as well, and each frame is a commit there;
//   - each broken rule is a mutation of the file, and the gate that is named with it has to find it.
//   npx tsx test/log-rules.ts [--all | --mutations | --find]
// --all: logs of 4 operations, 4 closings, and 1,300 long runs (40 minutes on a machine with other work), without the mutations. --mutations: these alone. --find: for
// each mutation that names no gate yet, those that find it.
import * as rules from "../src/runtime/log/rules.js";
import { eachMutant, foundBy, type FoundBy, type Mutation, type MutantGate } from "./mutant.js";
import { apply, chance, held, made, numbers, onStore, overAt, search, walk, type Op, type Result, type Rules, type World } from "./log-world.js";
import type { Change, Clock, Closing, Entry, Group, Key, Log, Position, Records, Row } from "../src/runtime/store/types.js";

const ALL = process.argv.includes("--all"), FIND = process.argv.includes("--find");
let failures = 0;
const say = (ok: boolean, text: string): void => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${text}`); };

// ---------------------------------------------------------------- the worlds

const s = (send: string, size?: number): Op => ({ send, ...(size && { size }) }), u = (send: string): Op => ({ send, unfit: true }), age: Op = { age: 1 }, over: Op = { over: 1 }, end: Op = { join: "end" }, left: Op = { join: "left" }, first: Op = { join: "beginning" }, gone: Op = { remove: 1 };
const oldest = (bytes: number): World["limits"] => ({ room: { bytes, policy: "oldest" } }), refuse = (bytes: number): World["limits"] => ({ room: { bytes, policy: "refuse" } }), AGE = { age: 10 };
const CASES: Record<string, World> = {
  "three messages of a key": { ops: [s("k"), s("k"), s("k")], later: 1 },
  "two keys": { ops: [s("j"), s("k"), s("k")], later: 1 },
  "one that was refused waits for its time": { ops: [s("k"), s("j"), s("k")], delay: [3, 8] },
  "the oldest go by age": { ops: [s("k"), s("k"), age, s("k"), age], later: 1, limits: AGE },
  "the oldest go by age, two keys": { ops: [s("j"), s("k"), age, age, s("k")], limits: AGE },
  "three are over by age, and two leave in a frame": { ops: [s("k"), s("j"), s("k"), { wait: 20 }, s("j")], limits: AGE, most: 2 },
  "room for 2, the oldest go": { ops: [s("k"), s("k"), s("k"), s("k")], limits: oldest(2), later: 1 },
  "room for 2, the oldest go, two keys": { ops: [s("j"), s("k"), s("k"), s("j")], limits: oldest(2), later: 1 },
  "room for 2, refuse": { ops: [s("k"), s("j"), s("k"), s("j")], limits: refuse(2), later: 1 },
  "room for 2, refuse, a key that never gets its Ack": { ops: [s("k"), s("j"), s("j"), s("j"), s("j")], limits: refuse(2), fails: "k" },
  "records of 1 to 3 bytes, the oldest go": { ops: [s("k"), s("j", 2), s("k", 3), s("j")], limits: oldest(4) },
  "records of 1 to 3 bytes, refuse": { ops: [s("k"), s("j", 2), s("k", 3), s("j")], limits: refuse(4) },
  "an age and room, the oldest go": { ops: [s("k"), s("j"), s("k"), age, s("k")], limits: { ...AGE, ...oldest(2) } },
  "an age, and refuse": { ops: [s("k"), s("j"), s("k"), age, s("k")], limits: { ...AGE, ...refuse(2) } },
  "a step appends to the log that it reads, the oldest go, room for 1": { ops: [s("k"), s("k")], self: "j", limits: oldest(1) },
  "the same, to its own key": { ops: [s("k"), s("k")], self: "k", limits: oldest(1), later: 1 },
  "a step appends twice to the log that it reads, the oldest go, room for 2": { ops: [s("k"), s("j")], self: "k", times: 2, limits: oldest(2) },
  "a step appends to the log that it reads, refuse, room for 1": { ops: [s("k"), s("k")], self: "j", limits: refuse(1) },
  "a second log": { ops: [s("k"), s("j"), s("k")], out: {} },
  "a second log, an append with a Nack": { ops: [s("k"), s("k"), age], limits: AGE, out: {}, also: 3 },
  "a second log that refuses, room for 1": { ops: [s("k"), s("j"), s("k")], out: refuse(1) },
  "a second log, the oldest go, two appends in a step": { ops: [s("k"), s("j")], out: oldest(3), times: 2 },
  "a second log that refuses, two appends in a step": { ops: [s("k"), s("j")], out: refuse(3), times: 2 },
  "two groups, by age": { ops: [s("k"), s("k"), age, s("k")], limits: AGE, groups: 2 },
  "two groups that hold messages, by age": { ops: [s("k"), age], limits: AGE, groups: 2, every: 1, later: 1 },
  "two groups, refuse, room for 2": { ops: [s("k"), s("j"), s("k")], limits: refuse(2), groups: 2 },
  "two groups, and the first one appends to the log that they read, refuse, room for 2": { ops: [s("j"), s("k")], limits: refuse(2), groups: 2, self: "j" },
  "two groups without Truncated, refuse": { ops: [s("k"), s("k"), s("j")], limits: refuse(2), groups: 2, deaf: 1 },
  "a late group, after a removal": { ops: [s("k"), s("k"), age, left, s("k")], limits: AGE },
  "a late group, refuse": { ops: [s("k"), s("k"), left, s("k")], limits: refuse(1) },
  "a late group, when one left from the middle": { ops: [s("j"), s("k"), s("k"), left], limits: refuse(2) },
  "a late group at the beginning, nothing gone": { ops: [s("k"), first, s("k"), age], limits: AGE },
  "a late group at the beginning, which is gone": { ops: [s("k"), s("k"), age, first, s("k")], limits: AGE },
  "a group that starts at the end": { ops: [s("k"), end, s("k"), age], limits: AGE },
  // the marker of its first record puts a cursor at a place from before the group: nothing there counts for it, in the log or not
  "a group that starts at the end, and its first one leaves": { ops: [s("k"), end, s("k"), age, age, s("k")], groups: 0, limits: AGE, later: 1 },
  "a group that starts at the end, and its first one cannot be taken": { ops: [s("k"), s("j"), end, s("k"), over], firm: 1 },
  "two instances of a late group, and what one has done and the next one leave": { ops: [s("k"), end, s("k"), age, age, s("k"), age], groups: 0, limits: AGE, two: 1 },
  "no group, and one that comes, refuse": { ops: [s("k"), s("k"), left, s("k"), s("k")], limits: refuse(2), groups: 0 },
  "no group, the oldest go": { ops: [s("k"), s("j"), s("k"), left], limits: oldest(2), groups: 0 },
  "a group is removed, and its instances come back": { ops: [s("k"), s("k"), gone, { join: "left", old: 1 }, left], limits: AGE },
  "one of two groups is removed, refuse": { ops: [s("k"), s("j"), gone, s("k"), s("j")], limits: refuse(2), groups: 2 },
  "the instances of a group that is there": { ops: [s("k"), { join: "left", old: 1 }, s("k")] },
  "two instances, and both are given one message": { ops: [s("k"), s("k")], two: 1, later: 1 },
  "two instances, and what both are given leaves": { ops: [s("k"), s("k"), age], limits: AGE, two: 1, later: 1 },
  "two instances, and a second log that refuses": { ops: [s("k"), s("k")], two: 1, later: 1, out: refuse(1) },
  // one is done, and leaves with its cursor; then the next one leaves, and has a marker: a late step for the first is not one that the marker tells of
  "two instances, and what one has done and the next one leave": { ops: [s("k"), age, s("k"), age], limits: AGE, two: 1, later: 1 },
  "two instances, and one that cannot be taken": { ops: [s("k"), over, age], limits: AGE, two: 1, later: 1 },
  "a group is removed while its steps run, and owe answers": { ops: [s("k"), s("j"), gone, left], later: 1, self: "k" },
  "a component reads twice, and one of its groups is removed": { ops: [s("k"), gone, s("k")], groups: 2, joint: 1, every: 1, later: 1, self: "j" },
  "one that cannot be taken": { ops: [s("k"), u("k"), s("k"), age], limits: AGE, later: 1 },
  "one that cannot be taken, and leaves": { ops: [u("k"), s("k"), age], limits: AGE },
  "one that cannot be taken, behind another key": { ops: [s("j"), s("k"), u("k"), s("k")] },
  "the store is closed": { ops: [s("k"), s("j"), { shut: 7 }, age, s("k"), age], limits: AGE },
  "the store stops twice, once by a crash": { ops: [s("k"), { shut: 8, late: 2 }, s("k"), { shut: 30 }, age, age], limits: AGE, later: 1 },
  "the windows go by, no Nack in the contract": { ops: [s("k"), s("k"), over, s("k")], firm: 1, later: 1 },
  "one that cannot be taken, refuse": { ops: [u("k"), s("j"), s("j")], limits: refuse(1) },
  "less room, the oldest go": { ops: [s("k"), s("j"), s("k"), { limits: { largest: 2, room: { bytes: 2, policy: "oldest" } } }, s("j")], limits: { largest: 1 } },
  "less room, refuse": { ops: [s("k"), s("j"), s("k"), { limits: { largest: 2, room: { bytes: 2, policy: "refuse" } } }, s("j")], limits: { largest: 1 } },
  "other limits, without Truncated": { ops: [s("k"), { limits: { largest: 2, age: 10 } }, { limits: { largest: 2, room: { bytes: 2, policy: "oldest" } } }, { limits: { largest: 2, room: { bytes: 2, policy: "refuse" } } }, s("k"), s("k")], limits: { largest: 1 }, deaf: 1 },
  "less room than a step needs": { ops: [s("k"), { limits: { largest: 1, room: { bytes: 1, policy: "oldest" } } }, { limits: { largest: 1, room: { bytes: 2, policy: "oldest" } } }, s("k")], limits: { largest: 1 }, self: "j", times: 2 },
};
/** What can never have a place, and is never made: from some state not all is done any more. */
const NEVER: Record<string, World> = {
  "two appends in a step, and room for 1": { ops: [s("k")], out: refuse(1), times: 2 },
  "two appends in a step, and room for 1, the oldest go": { ops: [s("k")], out: oldest(1), times: 2 },
  "a record larger than the log takes": { ops: [s("k", 2)], out: { largest: 1 } },
  "no group, refuse, room for 2": { ops: [s("k"), s("j"), s("k")], limits: refuse(2), groups: 0 },
};

/** Every log of N operations out of a list, in a setting. `less`: in this one of N - 1, since the states are many times as many. */
const base = [s("k"), s("j")];
const SETTINGS: Record<string, [w: Omit<World, "ops">, of: Op[], less?: number]> = {
  "by age": [{ limits: AGE, later: 1 }, [...base, age]],
  "by age, two groups": [{ limits: AGE, groups: 2, firm: 1 }, [...base, age]],
  "the oldest go": [{ limits: oldest(2), later: 1 }, base],
  "refuse": [{ limits: refuse(2), later: 1 }, base],
  "refuse, k fails": [{ limits: refuse(3), fails: "k" }, base],
  "sizes, the oldest go": [{ limits: oldest(3) }, [...base, s("k", 2), s("j", 3)]],
  "sizes, refuse": [{ limits: refuse(3) }, [...base, s("k", 2), s("j", 3)]],
  "an age, and refuse": [{ limits: { ...AGE, ...refuse(2) } }, [...base, age]],
  "an append with a Nack": [{ limits: AGE, out: {}, also: 2 }, [...base, age], 1],
  "two logs, the second refuses": [{ out: refuse(1) }, base],
  "two logs, the oldest of the second go": [{ out: oldest(1) }, base],
  "its own log, the oldest go": [{ self: "k", limits: oldest(2), later: 1 }, base],
  "its own log, refuse": [{ self: "j", limits: refuse(2) }, base],
  "not to be taken": [{ limits: AGE, firm: 1, later: 1 }, [...base, u("k"), over, age]],
  "not to be taken, refuse": [{ limits: refuse(2), firm: 1, later: 1 }, [...base, u("k"), over]],
  "a late group": [{ limits: AGE }, [...base, age, left, end, first]],
  "a late group, refuse": [{ limits: refuse(2) }, [...base, left, end, first]],
  "the first group comes late, refuse": [{ limits: refuse(2), groups: 0 }, [...base, left, end]],
  "two groups": [{ groups: 2 }, base],
  "two groups, the oldest go": [{ limits: oldest(2), groups: 2, firm: 1 }, base],
  "a group is removed": [{ limits: AGE, groups: 2, firm: 1 }, [...base, age, gone, { join: "left", old: 1 }]],
  "a group is removed, refuse": [{ limits: refuse(2), groups: 2, firm: 1 }, [...base, gone, left]],
  "two instances": [{ limits: AGE, two: 1, later: 1 }, [...base, age], ALL ? 0 : 1],
  "two instances, refuse": [{ limits: refuse(2), two: 1, later: 1 }, base],
  "a component reads twice": [{ limits: refuse(2), groups: 2, joint: 1, every: 1, later: 1, firm: 1 }, [...base, gone]],
  "the limits change": [{ limits: { largest: 1 } }, [...base, { limits: { largest: 1, age: 10 } }, { limits: { largest: 1, room: { bytes: 1, policy: "oldest" } } }, { limits: { largest: 1, room: { bytes: 2, policy: "refuse" } } }]],
};
/** Whether all can be done in the end. A log that refuses keeps everything while it has no group, and always what is not done: so what comes after may wait
 *  for ever, for a group or for a key that fails. */
function ends(w: World): boolean {
  let groups = w.groups ?? 1, room = w.limits?.room, stays = 0;
  for (const o of w.ops) {
    if ("join" in o && !o.old) groups++;
    if ("remove" in o) groups = Math.max(0, groups - 1);
    if ("limits" in o) room = o.limits.room;
    if (!("send" in o) || room?.policy !== "refuse") continue;
    if (!groups || stays + (o.size ?? 1) > room.bytes) return false;
    if (o.send === w.fails) stays += o.size ?? 1;
  }
  return true;
}
/** Without --all, of two logs that differ in the names of their keys alone only one is run, where the setting names no key. */
function logsOf(n: number, [w, list, less = 0]: (typeof SETTINGS)[string]): World[] {
  const other = (o: Op): string => JSON.stringify("send" in o ? { ...o, send: o.send === "k" ? "j" : "k" } : o), twice = ALL || !!w.fails || !!w.self || !list.every((o) => list.some((x) => JSON.stringify(x) === other(o)));
  let l: Op[][] = [[]];
  for (let i = less; i < n; i++) l = l.flatMap((x) => list.map((o) => [...x, o]));
  return l.filter((ops) => { const key = ops.flatMap((o) => ("send" in o ? [o.send] : []))[0]; return key === "k" || (key !== undefined && twice); }).map((ops) => ({ ...w, ops }));
}
/** what is wrong with the rules in a world: nothing, or the run that comes to it */
function run(R: Rules, w: World, most?: number): Result & { bad?: string } {
  const never = Object.values(NEVER).includes(w), r = search(R, w, most, never || ends(w)), bad = r.stopped ? `no end at ${r.states} states` : never ? (r.found?.kind === "stuck" ? undefined : r.found?.text ?? "it is made") : r.found?.text;
  return { ...r, ...(bad !== undefined && { bad }) };
}

function cases(): void {
  const t = Date.now(), all = { ...CASES, ...NEVER };
  let states = 0;
  for (const [name, w] of Object.entries(all)) { const t1 = Date.now(), r = run(rules, w); states += r.states; if (process.env.VIZ_SHOW) console.log(`     ${name}: ${r.states} states, ${Date.now() - t1} ms`); if (r.bad) say(false, `${name}: ${r.bad}`); }
  say(true, `${Object.keys(all).length} cases, ${states} states, ${Date.now() - t} ms`);
}
function sweep(n: number): void {
  for (const [name, x] of Object.entries(SETTINGS)) {
    const t = Date.now(), l = logsOf(n, x);
    let states = 0, top = 0, bad = "";
    for (const w of l) { const r = run(rules, w); states += r.states; top = Math.max(top, r.states); if (r.bad) { bad = `\n       ${JSON.stringify(w.ops)}: ${r.bad}`; break; } }
    say(!bad, `${name}: ${l.length} logs of ${n - (x[2] ?? 0)} operations, ${states} states, at most ${top}, ${Date.now() - t} ms${bad}`);
  }
}


// ---------------------------------------------------------------- the time while the store was closed

const MIN = 60_000, DAY = 1440 * MIN;
/** how long the store is open; then how long it is closed, and how much longer it was open by the clock on record (after a crash) */
const OPEN = [0, 1, 5 * MIN, 15 * MIN - 1, 15 * MIN, 40 * MIN], SHUT: [number, number][] = [[1, 0], [30_000, MIN], [10 * MIN, 0], [10 * MIN, MIN], [DAY, MIN]], LENGTHS = [4000, 10 * MIN, 15 * MIN, 20 * MIN, DAY];
interface Wait { from: number; length: number; due: number }
/** Every history of up to n closings: of each wait, when it is over is what is left of it counted through (overAt); the closings that are kept say the same of
 *  each wait as all of them; a wait has after an opening what it had before, or 15 minutes of it, less the time that the clock was wrong; it is
 *  put off by no more than the store was closed; and two of one length are over in their order. What is wrong, or null. */
function time(R: Rules, n: number): string | null {
  const go = (k: number, start: number, kept: Closing[], all: Closing[], waits: Wait[]): string | null => {
    if (k === 0) return null;
    for (const length of OPEN) {
      const stop = start + length, here = [...waits, ...[...new Set([start, start + (length >> 1), stop])].flatMap((from) => LENGTHS.map((l) => ({ from, length: l, due: R.due(from, l, kept) })))];
      for (const [closed, late] of SHUT) {
        const clock: Clock = { now: stop, next: stop + late }, open = stop + closed, shut = Math.min(clock.next, open), full = [...all, { shut, open }], now = R.opened(kept, clock, open), text = (): string => JSON.stringify({ full, now });
        // one is kept while the store was open for less than 15 minutes after it
        const want = full.filter((_, i) => full.slice(i + 1).reduce((m, c, j) => m + c.shut - full[i + j]!.open, 0) < 15 * MIN);
        if (JSON.stringify(now) !== JSON.stringify(want)) return `on record are ${JSON.stringify(now)}, and not ${JSON.stringify(want)}`;
        const next = here.map((w) => ({ ...w, due: R.due(w.from, w.length, now), was: w.due }));
        for (const w of next) {
          const whole = R.due(w.from, w.length, full), left = Math.max(0, w.was - stop), name = (): string => `a wait of ${w.length} from ${w.from}, after ${text()}`;
          if (whole !== overAt(w.from, w.length, full)) return `${name()}, is over at ${whole}, and not at ${overAt(w.from, w.length, full)}`;
          if (Math.max(w.due, open) !== Math.max(whole, open)) return `${name()}, is over at ${w.due} by the closings on record, and at ${whole} by all`;
          if (Math.max(0, w.due - open) < Math.min(left, 15 * MIN) - late) return `${name()}, had ${left} left, and has ${w.due - open}`;
          if (w.due - Math.max(w.was, 0) > closed) return `${name()}, is put off by ${w.due - w.was}, and the store was closed for ${closed}`;
        }
        for (const l of LENGTHS) { let last = 0; for (const w of next) if (w.length === l) { if (Math.max(w.due, open) < last) return `of two waits of ${l} the later one is over first, after ${text()}`; last = Math.max(w.due, open); } }
        const bad = go(k - 1, open, now, full, next);
        if (bad) return bad;
      }
    }
    return null;
  };
  return go(n, 0, [], [], []);
}

// ---------------------------------------------------------------- what a rule refuses, and what it throws at

/** What a call does that should be refused, or throw with these words, or give this. What is wrong, or null. */
function calls(R: Rules): string | null {
  const at = (o: number): [number, number, number, number] => [0, 0, 0, o], limits = { largest: 10 }, record = (key: string, size = 1): Change => ({ do: "append", key, size, time: 0, body: "b" });
  const group = (name: string, tells: boolean): Change => ({ do: "register", group: { name, id: name, component: `C ${name}`, set: `set ${name}`, by: "key", tells, began: { place: "beginning", from: [0], gone: 0 }, floors: [0] } });
  const of = (...l: Change[]): Log => apply("log", undefined, [{ do: "make", id: "id", layouts: [{ pieces: 1, type: null }], limits }, ...l]);
  /** k0 j1 k2; g has done k0 and has k2 in hand; h has done nothing, and d, which cannot be told, neither */
  const log = of(record("k"), record("j"), record("k"), group("g", true), group("h", true), group("d", false), { do: "row", group: "g", key: "k", row: { c: at(0), h: { at: at(2), by: "x", again: 5 } } }), [g, , d] = log.groups;
  const two: Log = { ...log, pieces: [...log.pieces, { ...log.pieces[0]!, piece: 1 }] }, later: Log = { ...log, layouts: [...log.layouts, { pieces: 1, type: 1 }] };
  type Read = Parameters<Rules["step"]>[1]["rows"][number]["read"];
  const step = (l: Log, name: string, key: string, read: Read, as: "ack" | "open" = "ack", by = "x", appends: Parameters<Rules["step"]>[1]["appends"] = []): unknown => R.step(new Map([["log", l]]), { rows: [{ log: "log", group: name, set: `set ${name}`, by, key, read, end: { as } }], appends });
  const stale = (group: string, key: string, o: number, mark?: true) => (x: unknown): boolean => JSON.stringify(x) === JSON.stringify({ stale: [{ log: "log", group, key, at: at(o), ...(mark && { mark }) }] }), one = { log: "log", key: "j", size: 99, time: 0, body: "b" };
  const ask = { name: "n", id: "n", component: "N", set: "set n", tells: true, place: "left" as const }, aged: Log = { ...log, limits: { largest: 10, age: 5 } }, short: Log = { ...log, limits: { largest: 10, room: { bytes: 10, policy: "oldest" } } };
  const gone = apply("log", log, [{ do: "remove", group: "h" }]), left = apply("log", log, [{ do: "leave", at: at(0), why: "room" }]), full: Log = { ...log, limits: { largest: 2, room: { bytes: 4, policy: "refuse" } } };
  const own = apply("log", log, [{ do: "row", group: "h", key: "k", row: { c: at(0), m: at(2) } }, { do: "row", group: "d", key: "j", row: { c: at(1) } }, { do: "floor", group: "d", piece: 0, to: 1 }]), aside = apply("log", left, [{ do: "leave", at: at(2), why: "age" }, { do: "keep", group: "g", key: "k", at: at(2), size: 1 }]);
  const marked = apply("log", log, [{ do: "row", group: "h", key: "k", row: { m: at(2) } }]), lost = apply("log", log, [{ do: "leave", at: at(0), why: "age" }, { do: "leave", at: at(1), why: "age" }, { do: "row", group: "h", key: "j", row: { m: at(1) } }]);
  const LIST: [name: string, call: () => unknown, want: RegExp | ((x: never) => boolean)][] = [
    // (a RegExp: of the reason of a refusal, or of an error)
    ["limits without a largest record", () => R.make({ id: "i", type: null, limits: { largest: 0 } }), /^refused: .*largest/],
    ["a largest record that is no whole number", () => R.make({ id: "i", type: null, limits: { largest: 1.5 } }), /^refused: .*largest/],
    ["an age of 0", () => R.make({ id: "i", type: null, limits: { largest: 1, age: 0 } }), /^refused: an age/],
    ["a room that is less than the largest record", () => R.make({ id: "i", type: null, limits: { largest: 2, room: { bytes: 1, policy: "refuse" } } }), /^refused: the room/],
    ["a room that is no number", () => R.make({ id: "i", type: null, limits: { largest: 2, room: { bytes: NaN, policy: "refuse" } } }), /^refused: the room/],
    ["limits that are wrong, for a log that is there", () => R.limits(log, { largest: 10, age: -1 }, []), /^refused: an age/],
    ["a largest record that is less than it was", () => R.limits(log, { largest: 9 }, []), /^refused: .*less than 10/],
    ["a room that is less than what a step appends", () => R.limits(log, { largest: 10, room: { bytes: 10, policy: "refuse" } }, [3, 11, 4]), /^refused: .*11 bytes.* 10$/],
    ["an age, with a group that cannot be told", () => R.limits(log, { largest: 10, age: 5 }, []), /^refused: .*of d has no Truncated/],
    ["the oldest go, with a group that cannot be told", () => R.limits(log, { largest: 10, room: { bytes: 10, policy: "oldest" } }, []), /^refused: .*of d has no Truncated/],
    ["refuse, with a group that cannot be told", () => R.limits(log, { largest: 10, room: { bytes: 10, policy: "refuse" } }, [10]), (x: { changes: unknown[]; over: number }) => x.changes.length === 1 && x.over === 0],
    ["a group of a name that is there", () => R.register(log, { ...ask, name: "g" }), /^refused: .*the group g, of the component C g/],
    ["a group of instances that are there", () => R.register(log, { ...ask, set: "set g" }), /^refused: .*the group g, of the component C g/],
    ["a group of instances whose group was removed", () => R.register(gone, { ...ask, set: "set h" }), /^refused: .*was removed/],
    ["a group that cannot be told, with an age", () => R.register(aged, { ...ask, tells: false }), /^refused: .*of n has no Truncated/],
    ["a group that cannot be told, where the oldest go", () => R.register(short, { ...ask, tells: false }), /^refused: .*of n has no Truncated/],
    ["a group that cannot be told, where the log refuses", () => R.register(full, { ...ask, tells: false }), (x: object) => "changes" in x],
    ["a group at the beginning, which is gone", () => R.register(left, { ...ask, place: "beginning" }), /^refused: 1 records have left/],
    ...[two, later].flatMap((l): typeof LIST => ([
      ["next", () => R.next(l, g!, "k", 9)], ["pass", () => R.pass(l, g!, "k")], ["read", () => R.read(l, 0, 0, 1)], ["step", () => step(l, "g", "k", { at: at(2) })], ["an append", () => R.step(new Map([["log", l]]), { rows: [], appends: [{ log: "log", key: "k", size: 1, time: 0, body: "" }] })], ["retain", () => R.retain(l, 0, [], 1)],
      ["floor", () => R.floor(l, g!, 0)], ["limits", () => R.limits(l, { largest: 10 }, [])], ["register", () => R.register(l, ask)], ["remove", () => R.remove(l, "g")], ["report", () => R.report(l)],
    ] as [string, () => unknown][]).map(([name, call]) => [`${name}, with ${l.pieces.length} pieces and ${l.layouts.length} layouts`, call, /^error: .*serves one of each/])),
    ["a read of another piece", () => R.read(log, 1, 0, 1), /^error: .*no piece 1/],
    ["the floor of another piece", () => R.floor(log, g!, 1), /^error: .*no piece 1/],
    ["a step on a log that is not there", () => R.step(new Map(), { rows: [], appends: [{ log: "log", key: "k", size: 1, time: 0, body: "" }] }), /^error: there is no log log/],
    ["a step of a group that is not there", () => step(log, "x", "k", { at: at(0) }), /^error: .*no group x/],
    ["the removal of a group that is not there", () => R.remove(log, "x"), /^error: .*no group x/],
    ["the end of one that is done", () => step(log, "g", "k", { at: at(0), size: 1, body: "b" }), stale("g", "k", 0)],
    ["the end of a held one as a marker", () => step(log, "g", "k", { at: at(2), mark: true }), stale("g", "k", 2, true)],
    ["the end of a held one, by another instance", () => step(log, "g", "k", { at: at(2), size: 1, body: "b" }, "ack", "y"), stale("g", "k", 2)],
    ["the end of a marker that is done, before the one that is there", () => step(own, "h", "k", { at: at(0), mark: true }), stale("h", "k", 0, true)],
    ["the end of one that is below the floor", () => step(own, "d", "k", { at: at(0), size: 1, body: "b" }), stale("d", "k", 0)],
    ["the end of one that is done, with an append that is too large", () => step(own, "d", "k", { at: at(0), size: 1, body: "b" }, "ack", "x", [one]), stale("d", "k", 0)],
    ...([["is too large", 3], ["has a place", 1], ["has no room now", 2]] as const).map(([name, size]): (typeof LIST)[number] => [`the end of one that is done, after the end of one of another log, and an append there that ${name}`, () =>
      R.step(new Map([["log", log], ["b", { ...full, name: "b" }]]), { rows: [["b", "h"], ["log", "g"]].map(([l, name]) => ({ log: l!, group: name!, set: `set ${name}`, by: "x", key: "k", read: { at: at(0), size: 1, body: "b" }, end: { as: "ack" } })), appends: [{ ...one, log: "b", size }] }), stale("g", "k", 0)]),
    ["the end of one for a group that was removed", () => step(gone, "h", "k", { at: at(0), size: 1, body: "b" }, "ack", "x", [{ ...one, size: 1 }]), (x: { changes: Map<string, Change[]> }) => JSON.stringify([...x.changes]) === '[["log",[{"do":"append","key":"j","size":1,"time":0,"body":"b"}]]]'],
    ["a later step for one whose body is kept", () => step(aside, "g", "k", { at: at(2) }, "open"), (x: object) => "changes" in x],
    ["a step with two appends, one that is too large and one that has no room now", () => R.step(new Map([["a", { ...full, name: "a" }], ["b", { ...full, name: "b" }]]), { rows: [], appends: [["a", 2], ["b", 3]].map(([l, size]) => ({ ...one, log: l as string, size: size as number })) }), (x) => JSON.stringify(x) === '{"large":[{"log":"b","asked":3,"most":2}]}'],
    ["the end of a held one", () => step(log, "g", "k", { at: at(2), size: 1, body: "b" }), (x: object) => "changes" in x],
    ["the end of a marker that is not there", () => step(log, "h", "k", { at: at(0), mark: true }), /^error: .*ends the marker 0\.0\.0\.0/],
    ["the end of a marker that is before the one that is there", () => step(marked, "h", "k", { at: at(0), mark: true }), (x: object) => "changes" in x],
    ["the end of a marker that was never there", () => step(marked, "h", "k", { at: at(3), mark: true }), /^error: .*given the marker 0\.0\.0\.2/],
    ["the end of a record that is not the first", () => step(log, "h", "k", { at: at(2), size: 1, body: "b" }), /^error: .*ends the record 0\.0\.0\.2 .*given the record 0\.0\.0\.0/],
    ["the end of a record of another life", () => step(log, "h", "k", { at: [1, 0, 0, 0], size: 1, body: "b" }), /^error: .*ends the record 1\.0\.0\.0/],
    ["the end of a marker at a record of another key", () => step(marked, "h", "k", { at: at(1), mark: true }), /^error: .*ends the marker 0\.0\.0\.1/],
    ["a step that is late, for a group whose name is not its id", () => step(apply("log", log, [{ do: "register", group: { ...g!, name: "long", id: "s", set: "set s", floors: [3] } }]), "s", "k", { at: at(0), size: 1, body: "b" }), stale("s", "k", 0)],
    ["the end of a record of another key", () => step(log, "h", "k", { at: at(1), size: 1, body: "b" }), /^error: .*ends the record 0\.0\.0\.1/],
    ["the end of a record that was never there", () => step(log, "h", "k", { at: at(7), size: 1, body: "b" }), /^error: .*ends the record 0\.0\.0\.7/],
    ["the end of a record of another layout", () => step(log, "h", "k", { at: [0, 1, 0, 0], size: 1, body: "b" }), /^error: .*ends the record 0\.1\.0\.0/],
    ["the end of a record of another piece", () => step(log, "h", "k", { at: [0, 0, 1, 0], size: 1, body: "b" }), /^error: .*ends the record 0\.0\.1\.0/],
    ["the end of a record of a key with nothing", () => step(log, "h", "x", { at: at(0), size: 1, body: "b" }), /^error: .*was given nothing/],
    ["an owed answer for one that left while the step ran", () => step(lost, "h", "j", { at: at(1) }, "open"), /^error: .*does not give its body/],
    ["a marker in the place of a record, for a group that cannot be told", () => R.pass(log, d!, "k"), /^error: .*of the group d has no Truncated/],
    ["the order of two lives", () => R.before([0, 9, 0, 9], [1, 0, 0, 0]) && !R.before([1, 0, 0, 0], [0, 9, 0, 9]), (x: boolean) => x],
    ["the order of two layouts", () => R.before([0, 0, 3, 9], [0, 1, 0, 0]) && !R.before([0, 1, 0, 0], [0, 0, 3, 9]), (x: boolean) => x],
    ["the order in one layout", () => R.before(at(1), at(2)) && !R.before(at(2), at(2)) && !R.before(at(2), at(1)), (x: boolean) => x],
    ["how often the clock is on record", () => [[], [1], [7], [4000], [DAY, 1000], [DAY]].map((l) => R.beat(l)), (x: number[]) => x.join() === "60000,1,1,1000,250,60000"],
    ["the report", () => { const { name, id, limits: l, groups } = R.report(log); return [name, id, l.largest, groups.map((x) => [x.name, x.id, x.component, x.began.place])]; }, (x: unknown) => JSON.stringify(x) === '["log","id",10,[["g","g","C g","beginning"],["h","h","C h","beginning"],["d","d","C d","beginning"]]]'],
  ];
  for (const [name, call, want] of LIST) {
    let got: unknown;
    try { got = call(); } catch (e) { got = `error: ${(e as Error).message}`; }
    if (want instanceof RegExp) { const text = typeof got === "string" ? got : got && typeof got === "object" && "refused" in got ? `refused: ${String(got.refused)}` : JSON.stringify(got); if (!want.test(text)) return `${name}: ${text}`; }
    else if (typeof got === "string" || !want(got as never)) return `${name}: ${typeof got === "string" ? got : JSON.stringify(got)}`;
  }
  return null;
}

// ---------------------------------------------------------------- room in a log that refuses

/** records that count how often one of them, or a key, is looked at */
class Counted implements Records {
  looked = 0;
  readonly bytes: number;
  private readonly keys = new Map<Key, Entry[]>();
  constructor(readonly l: readonly Entry[]) { this.bytes = l.reduce((n, e) => n + e.size, 0); for (const e of l) this.keys.set(e.key, [...(this.keys.get(e.key) ?? []), e]); }
  get count(): number { return this.l.length; }
  get(offset: number): Entry | undefined { return this.l.find((e) => e.at[3] === offset); }
  private *each(l: readonly Entry[], offset: number): Iterable<Entry> { for (const e of l) if (e.at[3] >= offset) { this.looked++; yield e; } }
  from(offset: number): Iterable<Entry> { return this.each(this.l, offset); }
  of(key: Key, from = 0): Iterable<Entry> { this.looked++; return this.each(this.keys.get(key) ?? [], from); }
  [Symbol.iterator](): Iterator<Entry> { return this.each(this.l, 0)[Symbol.iterator](); }
}
const at = (offset: number): Position => [0, 0, 0, offset];
const refusing = (l: readonly Entry[], end: number, groups: { floor: number; rows: Map<Key, Row> }[], bytes: number): Log & { records: Counted } => {
  const records = new Counted(l), group = (g: { floor: number; rows: Map<Key, Row> }, i: number): Group => ({ name: `g${i}`, id: `g${i}`, component: `C${i}`, set: `set ${i}`, by: "key", tells: true, began: { place: "beginning", from: [0], gone: 0 }, floors: [g.floor], rows: g.rows });
  return { name: "log", id: "id", life: 0, layouts: [{ pieces: 1, type: null }], pieces: [{ layout: 0, piece: 0, start: l[0]?.at[3] ?? end, end, records }], limits: { largest: 3, room: { bytes, policy: "refuse" } }, groups: groups.map(group), past: [], seen: 0, records };
};
/** Logs drawn by chance, of up to 60 records and 3 groups that have done what they have, and a step that appends, and may end what it was given: what leaves for it, or how much is free and who is in the way,
 *  is what a walk through the whole log finds (1.4 of log-proof.md, point 4). Then how much is looked at, where a walk would look at all. What is wrong, or null. */
function room(R: Rules, n: number): string | null {
  const ask = (log: Log, rows: Parameters<Rules["step"]>[1]["rows"], sizes: number[]): unknown => {
    const r = R.step(new Map([["log", log]]), { rows, appends: sizes.map((size) => ({ log: "log", key: '"new"', size, time: 0, body: "b" })) });
    return "changes" in r ? { leave: r.changes.get("log")!.flatMap((c) => (c.do === "leave" ? [c.at[3]] : [])) } : r;
  };
  for (let seed = 1; seed <= n; seed++) {
    const next = numbers(seed), int = (k: number): number => Math.floor(next() * k), keys = 1 + int(8), end = 1 + int(60), most = 1 + int(3);
    const l = Array.from({ length: end }, (_, o): Entry => ({ at: at(o), key: `"k${int(keys)}"`, size: 1 + int(most), time: 0 })).filter(() => next() < 0.8);
    const groups = Array.from({ length: int(4) }, () => {
      const rows = new Map<Key, Row>(), much = next(), open: Entry[] = [];
      for (let k = 0; k < keys; k++) { const its = l.filter((e) => e.key === `"k${k}"`), c = next() < much ? int(its.length + 1) : 0; if (c) rows.set(`"k${k}"`, { c: its[c - 1]!.at }); if (c < its.length) open.push(its[c]!); }
      const first = Math.min(end, ...open.map((e) => e.at[3])), floor = next() < 0.5 ? first : int(first + 1);
      for (const [key, r] of rows) if (r.c![3] < floor) rows.delete(key);
      for (const e of open) if (next() < 0.1) rows.set(e.key, { ...rows.get(e.key), h: { at: e.at, by: "x", again: 0 } });
      return { floor, rows, open };
    });
    const sizes = Array.from({ length: 1 + int(2) }, () => 1 + int(3)), asked = sizes.reduce((a, b) => a + b), bytes = l.reduce((m, e) => m + e.size, 0), log = refusing(l, end, groups, Math.max(6, bytes + asked - int(next() < 0.5 ? 6 : bytes + 1)));
    const of = next() < 0.6 ? int(3) : 3, e = groups[of]?.open[int(groups[of]!.open.length)], rows = e ? [{ log: "log", group: `g${of}`, set: `set ${of}`, by: "x", key: e.key, read: { at: e.at, size: e.size, body: "b" }, end: { as: "ack" as const } }] : [];
    const done = groups.map((g, i) => (x: Entry): boolean => x.at[3] < g.floor || x.at[3] <= (g.rows.get(x.key)?.c?.[3] ?? -1) || (i === of && x === e));
    let stay = bytes, way: { group: string; key: Key } | undefined;
    const leave: number[] = [], limit = log.limits.room!.bytes;
    for (const x of l) { if (stay + asked <= limit) break; const g = done.findIndex((f) => !f(x)); if (g >= 0) way ??= { group: `g${g}`, key: x.key }; else if (groups.length) { leave.push(x.at[3]); stay -= x.size; } }
    const want = JSON.stringify(stay + asked <= limit ? { leave } : { full: [{ log: "log", asked, free: Math.max(0, limit - stay), ...way }] }), got = JSON.stringify(ask(log, rows, sizes));
    if (got !== want) return `log ${seed}: ${got}, and not ${want}`;
  }
  // 3,000 records, of 1,000 keys if it does not say another number, and before them those of a key that does not go on. One group has done what it says; the other one has done all, or nothing
  type Case = { what: string; most: number; count?: number; keys?: number; stuck?: number; none?: true; room?: number; rows: (last: Map<Key, number>) => Map<Key, Row>; leaves: number };
  const some = (k: number, n: number, r: (i: number) => Row) => new Map(Array.from({ length: n }, (_, i): [Key, Row] => [`"k${k + i}"`, r(k + i)])), its = (last: Map<Key, number>) => new Map([...last].filter(([k]) => k !== '"s"').map(([k, o]): [Key, Row] => [k, { c: at(o) }]));
  const COSTS: Case[] = [
    { what: "a group has done none", most: 2, rows: () => new Map(), leaves: 0 },
    { what: "a group has done the first one of 10 keys", most: 100, rows: () => some(5, 10, (i) => ({ c: at(9000 + i) })), leaves: 1 },
    { what: "a group has done none of the 5 that are there, and has markers for 3,000 keys", most: 20, count: 5, rows: () => some(0, 3000, (i) => ({ m: at(i) })), leaves: 0 },
    { what: "a group has done all but those of the first key", most: 10, rows: (last) => { const r = its(last); r.delete('"k0"'); return r; }, leaves: 1 },
    { what: "50 of a key that does not go on are before 3,000 of 10 keys that are done", most: 80, keys: 10, stuck: 50, rows: its, leaves: 1 },
    { what: "the same, but for the last ones of one key, and the room was made less by 1,500", most: 3200, keys: 10, stuck: 50, room: 1550, rows: (last) => its(last).set('"k3"', { c: at(9053 + 1200) }), leaves: 1501 },
    { what: "the same, and the room was made less than those of the first key need", most: 3200, keys: 10, stuck: 50, room: 40, rows: its, leaves: 0 },
    { what: "50 of a key that does not go on are before 3,000 of 10 keys that one of two groups has done", most: 80, keys: 10, stuck: 50, none: true, rows: its, leaves: 0 },
  ];
  for (const { what, most, count = 3000, keys = 1000, stuck = 0, none, room: bytes, rows, leaves } of COSTS) {
    const l = Array.from({ length: stuck + count }, (_, o): Entry => ({ at: at(9000 + o), key: o < stuck ? '"s"' : `"k${(o - stuck) % keys}"`, size: 1, time: 0 })), end = 9000 + l.length;
    const its = rows(new Map(l.map((e) => [e.key, e.at[3]]))), log = refusing(l, end, [{ floor: 9000, rows: its }, { floor: none ? 9000 : end, rows: new Map() }], bytes ?? l.length), got = ask(log, [], [1]) as { leave?: number[] }, text = JSON.stringify(got).slice(0, 200);
    const first = l.filter((e) => e.at[3] <= (its.get(e.key)?.c?.[3] ?? -1)).slice(0, leaves).map((e) => e.at[3]);
    if (JSON.stringify(got.leave ?? []) !== JSON.stringify(first)) return `where ${what}, ${leaves} leave, the first that are done, and not ${text}`;
    if (log.records.looked > most) return `where ${what}, ${log.records.looked} looks are needed to see what leaves: ${text}`;
  }
  return null;
}

// ---------------------------------------------------------------- the gates, and the broken rules

const RUNS = ALL ? 1000 : 30, STORED = ALL ? 300 : 5, MOVES = 300;
type Gate = "runs" | "time" | "calls" | "held" | "room" | "chance";
/** The gates of the broken rules. A case has a small bound on its states, to which only a broken rule can come. */
const gates = (R: Rules): Record<Gate, MutantGate> => ({
  runs: { programs: () => Object.keys({ ...CASES, ...NEVER }), bad: (x) => run(R, CASES[x] ?? NEVER[x]!, 20_000).bad ?? null },
  time: { bad: () => time(R, 2) },
  calls: { bad: () => calls(R) },
  held: { bad: () => held(R) },
  room: { bad: () => room(R, 2000) },
  chance: { programs: () => Array.from({ length: 40 }, (_, i) => i + 1), bad: (x) => chance(R, x as number, MOVES) },
});
type Broken = [name: string, from: string, to: string, by: FoundBy<Gate>, ...also: [string, string][]];
const BROKEN: Broken[] = [
  // done and next
  ["a cursor says nothing", "(row?.c !== undefined && !before(row.c, e.at)) || e.at[3] < floor;", "e.at[3] < floor;", { runs: ["three are over by age, and two leave in a frame"] }],
  ["the floor is not asked", " || e.at[3] < floor;", ";", { runs: ["two keys"] }],
  ["one is done below the cursor, and not at it", "!before(row.c, e.at)) || e", "before(e.at, row.c)) || e", { runs: ["two keys"] }],
  ["one is done at the floor", "e.at[3] < floor;", "e.at[3] <= floor;", { runs: ["one that was refused waits for its time"] }],
  ["a marker is given before the held one", "  if (h) return h.again !== undefined", "  if (h && !m) return h.again !== undefined", { runs: ["room for 2, the oldest go"] }],
  ["a held one is given before its time", "h.again !== undefined && h.again <= now ?", "h.again !== undefined ?", { runs: ["one that was refused waits for its time"] }],
  ["one whose answer is owed is given again", "h.again !== undefined && h.again <= now ?", "(h.again ?? 0) <= now ?", { runs: ["two keys"] }],
  ["a marker is given after what is there", "  if (m) return { at: m, mark: true };\n  const e = first(p, group, key);\n  return e && { at: e.at };", "  const e = first(p, group, key);\n  return e ? { at: e.at } : m && { at: m, mark: true };", { runs: ["room for 2, the oldest go"] }],
  ["a held marker is given as the message", "...(h.mark && { mark: h.mark }), held: true,", "held: true,", { runs: ["the oldest go by age, two keys"] }],
  ["the last record is given first", "c ? c[3] + 1 : 0))) return e;\n  return undefined;", "c ? c[3] + 1 : 0))) last = e;\n  return last;", { runs: ["two keys"] }, ["  const c = group.rows.get(key)?.c;\n", "  const c = group.rows.get(key)?.c;\n  let last: Entry | undefined;\n"]],
  ["the one that is done is given again", "c ? c[3] + 1 : 0))) return e;", "c ? c[3] : 0))) return e;", { runs: ["three are over by age, and two leave in a frame"] }],
  ["one below the floor is given", "Math.max(group.floors[0]!, c ? c[3] + 1 : 0)", "c ? c[3] + 1 : 0", { runs: ["two keys"] }],
  ["the cursor is not asked for the next one", "Math.max(group.floors[0]!, c ? c[3] + 1 : 0)", "c ? group.floors[0]! : group.floors[0]!", { runs: ["room for 2, refuse, a key that never gets its Ack"] }],
  ["a marker takes the place of a held one", "e = r.h || r.m ? undefined : first(p, group, key);", "e = r.m ? undefined : first(p, group, key);", { runs: ["the oldest go by age, two keys"] }],
  ["a second marker for what has one", "e = r.h || r.m ? undefined : first(p, group, key);", "e = r.h ? undefined : first(p, group, key);", { runs: ["records of 1 to 3 bytes, the oldest go"] }],
  ["with the marker of a record that is there the cursor goes", "row: marked(r, e.at) }];", "row: { m: e.at } }];", { runs: ["one that cannot be taken, behind another key"] }],
  ["a marker for a group that cannot be told, in the place of a record", "  if (!group.tells) throw new Error(plain(`the port", "  if (group.by !== \"key\") throw new Error(plain(`the port", { runs: ["two groups without Truncated, refuse"] }],
  // a read without a group
  ["a read below the last hole goes on after it", "for (const e of p.records.from(offset)) {", "for (const e of p.records.from(Math.max(offset, p.start))) {", { runs: ["room for 2, refuse, a key that never gets its Ack"] }],
  ["a read past the end goes on", "  if (offset > p.end) return { end: p.end };\n", "", { runs: ["one that was refused waits for its time"] }],
  ["a read of the end is past it", "if (offset > p.end)", "if (offset >= p.end)", { runs: ["two keys"] }],
  ["a read can give no record", "if (records.length && n + e.size > most)", "if (n + e.size > most)", { runs: ["records of 1 to 3 bytes, refuse"] }],
  ["a read gives a byte less", "n + e.size > most) return", "n + e.size >= most) return", { runs: ["records of 1 to 3 bytes, refuse"] }],
  ["a read goes on after the next one", "to: records.at(-1)!.at[3] + 1 }", "to: e.at[3] + 1 }", { runs: ["one that was refused waits for its time"] }],
  ["a read that is cut goes on after what has left", "to: records.at(-1)!.at[3] + 1 }", "to: e.at[3] }", { runs: ["room for 2, refuse, a key that never gets its Ack"] }],
  // the answers of a step
  ["an Ack covers what the marker stands for now", "{ c: at, ...(r.m && before(at, r.m) && { m: r.m }) }", "{ c: r.m && before(at, r.m) ? r.m : at }", { runs: ["room for 2, the oldest go"] }],
  ["the marker stays after its Ack", "...(r.m && before(at, r.m) && { m: r.m })", "...(r.m && { m: r.m })", { runs: ["an age and room, the oldest go"] }],
  ["the marker goes with any Ack", "{ c: at, ...(r.m && before(at, r.m) && { m: r.m }) }", "{ c: at }", { runs: ["room for 2, the oldest go"] }],
  ["the held one stays after its Ack", "? { c: at, ...", "? { ...(r.h && { h: r.h }), c: at, ...", { runs: ["room for 2, the oldest go"] }],
  ["the body stays after the Ack", "? { c: at, ...", "? { ...(r.kept && { kept: r.kept }), c: at, ...", { runs: ["the same, to its own key"] }],
  ["the marker goes with a Nack", "{ ...r, h: { at,", "{ ...(r.c && { c: r.c }), ...(r.kept && { kept: r.kept }), h: { at,", { runs: ["room for 2, the oldest go"] }],
  ["the cursor goes with a Nack", "{ ...r, h: { at,", "{ ...(r.m && { m: r.m }), ...(r.kept && { kept: r.kept }), h: { at,", { runs: ["two keys"] }],
  ["the body goes with a later step that does not end it", "{ ...r, h: { at,", "{ ...(r.c && { c: r.c }), ...(r.m && { m: r.m }), h: { at,", { calls: [] }],
  ["a refused marker is held as the message", "h: { at, ...(mark && { mark }), by,", "h: { at, by,", { runs: ["records of 1 to 3 bytes, the oldest go"] }],
  ["an owed answer is as a Nack", "...(end.as === \"again\" && { again: end.from })", "again: end.as === \"again\" ? end.from : 0", { runs: ["room for 2, the oldest go, two keys"] }],
  ["what a step ends is not asked", "      if (!given(log, of, t)) {", "      if (at[2] !== 0) {", { runs: ["two instances, and both are given one message"] }],
  ["a late step ends what is done", "(c && !before(c, at))) return false;", "(c && !before(c, at))) return true;", { runs: ["two instances, and both are given one message"] }],
  ["a late step ends what left and is done", "if (e ? done(group, e) : !told || (c", "if (e ? done(group, e) : (c", { runs: ["two instances, and what both are given leaves"] }],
  ["a late step ends what was done before what the marker stands for", " : !told || (c && !before(c, at))) return false;", " : !told) return false;", { runs: ["two instances, and what one has done and the next one leave"] }],
  ["a new marker does not say what was done before it", "!r.c && !r.h && at[3] > 0", "!r.c && !r.h && at[3] < 0", { runs: ["two instances, and what one has done and the next one leave"] }],
  ["a new marker says that the held one is done", "!r.c && !r.h && at[3] > 0", "!r.c && at[3] > 0", { runs: ["the store stops twice, once by a crash"] }],
  ["a new marker says that its first one is done", "at[2], at[3] - 1] as const", "at[2], at[3]] as const", { runs: ["three are over by age, and two leave in a frame"] }],
  ["a new marker at the first record has a cursor", "!r.h && at[3] > 0", "!r.h && at[3] >= 0", { runs: ["room for 2, the oldest go"] }],
  ["of two that leave by age in one frame the last one is the first", "{ if (draft.gone.size >= most || due(e.time, age, closings) > now) break; draft.leave(e); }", "{ if (l.length >= most || due(e.time, age, closings) > now) break; l.unshift(e); }\n  for (const e of l) draft.leave(e);", { runs: ["three are over by age, and two leave in a frame"] }, ["const draft = new Draft(log), { age } = log.limits;", "const draft = new Draft(log), { age } = log.limits, l: Entry[] = [];"]],
  ["of two that leave for room in one frame the last one is the first", "    draft.leave(e);\n    stay -= e.size;\n    if (stay + asked <= room.bytes) break;\n  }", "    l.unshift(e);\n    stay -= e.size;\n    if (stay + asked <= room.bytes) break;\n  }\n  for (const e of l) draft.leave(e);", { runs: ["records of 1 to 3 bytes, the oldest go"] }, ["let stay = records.bytes;", "const l: Entry[] = [];\n  let stay = records.bytes;"]],
  ["the cursor before a marker goes on with it", "else if (before(r.m, e.at)) this.put(g, e.key, { ...r, m: e.at });", "else if (before(r.m, e.at)) this.put(g, e.key, marked({ ...(r.h && { h: r.h }), ...(r.kept && { kept: r.kept }) }, e.at));", { runs: ["room for 2, the oldest go"] }],
  ["what is late goes on to the appends", "    if (stale.length) continue;\n", "", { runs: ["two instances, and what both are given leaves"] }],
  ["a late step ends what another instance holds", " && h.by === by;", ";", { runs: ["two instances, and both are given one message"] }],
  ["a late step ends what another instance holds, as a marker or as the message", "return same(h.at, at) && h.mark === mark && h.by", "return same(h.at, at) && h.by", { calls: [] }],
  ["a step ends another one than the held one", "if (h) return same(h.at, at) && h.mark", "if (h) return h.mark", { calls: [] }],
  ["what is done is an error, and not late", "if (e ? done(group, e) : !told", "if (e ? false : !told", { runs: ["two instances, and both are given one message"] }],
  ["a step ends a marker where there is none", "if (mark ? told : !e", "if (mark ? true : !e", { calls: [] }],
  ["a step ends a record that is not the first", "if (mark ? told : !e || e === due) return", "if (mark ? told : true) return", { calls: [] }],
  ["a step ends a marker at a record of another key", " && (!e || e.key === key)) {", ") {", { calls: [] }],
  ["a step ends a record of another layout", "if (same(at, [log.life, 0, 0, at[3]]) && at", "if (at[0] === log.life && at[2] === 0 && at", { calls: [] }],
  ["a step ends a record of another piece", "if (same(at, [log.life, 0, 0, at[3]]) && at", "if (at[0] === log.life && at[1] === 0 && at", { calls: [] }],
  ["a step ends a record of another life", "if (same(at, [log.life, 0, 0, at[3]]) && at", "if (at[1] === 0 && at", { calls: [] }],
  ["late names the group by its name", "stale.push({ log: name, group: of.id", "stale.push({ log: name, group: of.name", { calls: [] }],
  ["late is told after full", "return stale.length ? { stale } : large.length ? { large } : full.length ? { full } : { changes };", "return large.length ? { large } : full.length ? { full } : stale.length ? { stale } : { changes };", { calls: [] }],
  ["what is not late is committed", "return stale.length ? { stale } : large", "return stale.length && !changes.size ? { stale } : large", { calls: [] }],
  ["the instance that holds one is not on record", "...(mark && { mark }), by, ...(end.as", "...(mark && { mark }), by: \"x\", ...(end.as", { runs: ["two instances, and what both are given leaves"] }],
  ["it is not said who gets the held one again", "held: true, by: h.by }", "held: true }", { runs: ["two keys"] }],
  ["a step of a removed group is an error", "log.past.includes(t.set) && !log.groups.some((g) => g.id === t.group)", "false as boolean", { runs: ["a group is removed, and its instances come back"] }],
  ["a step of a group that was never there is dropped", "log.past.includes(t.set) && !log.groups", "!log.groups", { calls: [] }],
  ["a removed group takes its step with it", "    const gone = (t: Took)", "    if (s.rows.some((t) => t.log === name && log.past.includes(t.set))) continue;\n    const gone = (t: Took)", { runs: ["a group is removed while its steps run, and owe answers"] }],
  // the appends, and room
  ["the largest record is too large", "if (one > largest)", "if (one >= largest)", { runs: ["the same, to its own key"] }],
  ["no record is too large", "if (one > largest)", "if (one > largest && asked < 0)", { runs: ["a record larger than the log takes"] }],
  ["as much as the room is too much", "if (room && asked > room.bytes)", "if (room && asked >= room.bytes)", { runs: ["a step appends to the log that it reads, the oldest go, room for 1"] }],
  ["what can never have room is refused for now", "if (room && asked > room.bytes) { large.push", "if (room && asked > room.bytes && asked < 0) { large.push", { runs: ["two appends in a step, and room for 1"] }],
  ["too large is told after full", ": large.length ? { large } : full.length ? { full } : { changes };", ": full.length ? { full } : large.length ? { large } : { changes };", { calls: [] }],
  ["one log is done, and another has no room", ": large.length ? { large } : full.length ? { full } : { changes };", ": changes.size ? { changes } : large.length ? { large } : full.length ? { full } : { changes };", { runs: ["a second log that refuses, two appends in a step"] }],
  ["room is not asked", "const no = room && appends.length ? makeRoom", "const no = room && appends.length > 9 ? makeRoom", { runs: ["room for 2, the oldest go"] }],
  ["one leaves that did not have to", "    if (stay + asked <= room.bytes) break;", "    if (stay + asked < room.bytes) break;", { runs: ["room for 2, the oldest go, two keys"] }],
  ["one leaves, and there was room", "if (stay + asked > room.bytes) for (const e", "if (stay + asked >= room.bytes) for (const e", { runs: ["room for 2, the oldest go, two keys"] }],
  ["room is a byte more", "return stay + asked <= room.bytes ? undefined", "return stay + asked <= room.bytes + 1 ? undefined", { runs: ["room for 2, the oldest go, two keys"] }, ["    if (stay + asked <= room.bytes) break;", "    if (stay + asked <= room.bytes + 1) break;"], ["if (stay + asked > room.bytes) for", "if (stay + asked > room.bytes + 1) for"]],
  ["the bodies that are kept count", "let stay = records.bytes;", "let stay = records.bytes + bytes(log.groups.flatMap((g) => [...g.rows.values()].flatMap((r) => r.kept ?? [])));", { runs: ["the same, to its own key"] }],
  ["room is what one group has done", "groups.every((g) => draft.done(g, e))", "groups.some((g) => draft.done(g, e))", { runs: ["a late group, refuse"] }],
  ["room is what had been done before the step", "groups.every((g) => draft.done(g, e))", "groups.every((g) => done(g, e))", { runs: ["a step appends to the log that it reads, refuse, room for 1"] }],
  ["room is made before the answer", "    for (const { of, ...t } of took) {", "    const answers = (): void => { for (const { of, ...t } of took) {", { runs: ["a step appends to the log that it reads, refuse, room for 1"] }, ["{ again: end.from }) } });\n    }", "{ again: end.from }) } });\n    } };"], ["    if (no) { full.push(no); continue; }", "    if (no) { full.push(no); continue; }\n    answers();"]],
  ["room without a group", "  if (!last) return;\n", "  if (!last) { yield* records; return; }\n", { runs: ["no group, refuse, room for 2"] }],
  ["room is made below the first that is not done", "if (all(e)) yield e; }", "if (!all(e)) return; yield e; }", { runs: ["room for 2, refuse, a key that never gets its Ack"] }],
  ["what is done is not looked for beyond the walk", "  if (from === Infinity) return;\n", "  if (from <= Infinity) return;\n", { room: [] }],
  ["what is done beyond the walk leaves key by key", "(a, b) => a.e.at[3] < b.e.at[3]", "() => false", { room: [] }],
  ["of each key one leaves, and no more", "    yield h.e;\n    add(h.then);\n", "    yield h.e;\n", { room: [] }],
  ["all that is done is looked for, where one leaves", "    yield h.e;\n    add(h.then);\n  }", "    l.push(h.e);\n    add(h.then);\n  }\n  yield* l;", { room: [] }, ["  let many = MANY;\n", "  let many = Infinity;\n  const l: Entry[] = [];\n"]],
  ["where very many leave the last of them are left out", "if (many-- === 0) { for (const e of records.from(h.e.at[3])) if (all(e)) yield e; return; }", "if (many-- === 0) return;", { room: [] }],
  ["where very many leave one of them is left out", "records.from(h.e.at[3])) if", "records.from(h.e.at[3] + 1)) if", { room: [] }],
  ["where very many leave others go as well", "records.from(h.e.at[3])) if (all(e)) yield e;", "records.from(h.e.at[3])) yield e;", { room: [] }],
  ["what the group of the lowest floor has done leaves, though another one has not", "if (!r.done && all(r.value)) heads", "if (!r.done && draft.done(last, r.value)) heads", { room: [] }],
  ["what the step itself ends does not leave for it", "new Set([...last.rows.keys(), ...own.keys()])", "last.rows.keys()", { room: [] }],
  ["beyond the walk one is left out", "records.of(key, from)", "records.of(key, from + 1)", { room: [] }],
  ["the walk ends below the lowest floor", "e.at[3] >= floor && look-- === 0", "look-- === 0", { room: [] }],
  ["the group of the highest floor says what every group has done", "l.floors[0]! <= g.floors[0]!", "l.floors[0]! >= g.floors[0]!", { room: [] }],
  ["the walk goes through the whole log", "look-- === 0", "look-- === Infinity", { room: [] }],
  ["each key that has a row is looked at, where the first record can leave", "const LOOK = 4;", "const LOOK = 0;", { room: [] }],
  ["the last one that is in the way is named", "for (const e of records.from(lowest(groups)?.floors[0] ?? Infinity)) {", "for (const e of [...records.from(lowest(groups)?.floors[0] ?? Infinity)].reverse()) {", { runs: ["records of 1 to 3 bytes, refuse"] }],
  ["of two groups that are in the way the last one is named", "const g = groups.find((x) => !draft.done(x, e)); if (g)", "const g = [...groups].reverse().find((x) => !draft.done(x, e)); if (g)", { room: [] }],
  ["there is room of less than nothing", "free: Math.max(0, room.bytes - stay)", "free: room.bytes - stay", { runs: ["less room, refuse"] }],
  ["the newest go", "for (const e of refuse ? spent(draft) : records) {", "for (const e of [...(refuse ? spent(draft) : records)].reverse()) {", { runs: ["room for 2, refuse"] }],
  ["the appends come before what leaves", "if (list.length) changes.set(name, list);", "if (list.length) changes.set(name, list.reverse());", { runs: ["records of 1 to 3 bytes, the oldest go"] }],
  ["the heap: one that comes later goes before none", "this.before(x, list[up]!)", "false", { room: [] }],
  ["the heap: where the first one has gone the last one is the first", "if (least === i) return first;", "if (least >= i) return first;", { room: [] }],
  // what leaves
  ["a marker for one group alone", "    for (const g of this.log.groups) {\n      if (this.done(g, e)) continue;", "    for (const g of this.log.groups.slice(0, 1)) {\n      if (this.done(g, e)) continue;", { runs: ["two groups, by age"] }],
  ["a marker for what is done", "      if (this.done(g, e)) continue;\n      const r", "      const r", { runs: ["room for 2, refuse"] }],
  ["no marker", "      else if (!r.m) this.put(g, e.key, marked(r, e.at));\n      else if (before(r.m", "      else if (r.m && before(r.m", { runs: ["an age and room, the oldest go"] }],
  ["the marker does not go on", "      else if (before(r.m, e.at)) this.put(g, e.key, { ...r, m: e.at });\n", "", { runs: ["room for 2, the oldest go"] }],
  ["the held one is told as missing", "if (r.h && !r.h.mark && same(r.h.at, e.at)) this.put(g, e.key, { ...r, kept: { at: e.at, size: e.size } });\n      else if (!r.m)", "if (!r.m)", { runs: ["room for 2, the oldest go, two keys"] }],
  ["the held one goes", "this.put(g, e.key, { ...r, kept: { at: e.at, size: e.size } });", "this.put(g, e.key, r);", { runs: ["the oldest go by age, two keys"] }],
  ["a body is kept for a held marker", "if (r.h && !r.h.mark && same(r.h.at, e.at))", "if (r.h && same(r.h.at, e.at))", { runs: ["one that cannot be taken, and leaves"] }],
  ["another body is kept than the held one", "if (r.h && !r.h.mark && same(r.h.at, e.at))", "if (r.h && !r.h.mark)", { runs: ["the store stops twice, once by a crash"] }],
  ["one that left while its step ran is not kept", "      if (!r.h || r.h.mark || r.kept || draft.piece.records.get(at[3])) continue;", "      if (!r.h || r.h.mark || r.h.at) continue;", { runs: ["an age and room, the oldest go"] }],
  ["a body is kept for one that is there", " || draft.piece.records.get(at[3])) continue;", ") continue;", { runs: ["one that was refused waits for its time"] }],
  ["a body is kept for a marker that is owed", "      if (!r.h || r.h.mark || r.kept", "      if (!r.h || r.kept", { runs: ["the oldest go by age, two keys"] }],
  ["the records leave before their bodies are kept", "    for (const e of this.gone) out.push({ do: \"leave\", at: e.at, why });\n", "", { runs: ["records of 1 to 3 bytes, the oldest go"] }, ["    const out: Change[] = [];\n    for (const [g, l]", "    const out: Change[] = [...this.gone].map((e) => ({ do: \"leave\", at: e.at, why }));\n    for (const [g, l]"]],
  ["the time of another Nack is not put on record", " || was.h?.again !== h?.again", "", { runs: ["room for 2, the oldest go, two keys"] }],
  ["another marker is not put on record", " || !same(was.m, m)", "", { runs: ["an age and room, the oldest go"] }],
  // the floor, and the cursors
  ["the floor goes to the end", "if (!this.done(g, e) || n++ === PORTION)", "if (n++ === PORTION)", { runs: ["the oldest go by age"] }],
  ["a step does not move the floor", "    draft.settle(new Set(took.map((t) => t.of)));", "    draft.settle(new Set());", { runs: ["two keys"] }],
  ["the floor moves past 256 records more", "n++ === PORTION", "n++ === 2 * PORTION", { held: [] }],
  ["the portion stops the cursors, and not the floor", "if (!this.done(g, e) || n++ === PORTION) { to = e.at[3]; break; } keys.add(e.key); }", "if (!this.done(g, e)) { to = e.at[3]; break; } if (n++ < PORTION) keys.add(e.key); }", { held: [] }],
  ["the cursors of what the floor passes are not looked at", "break; } keys.add(e.key); }", "break; } }", { runs: ["records of 1 to 3 bytes, refuse"] }],
  ["only the groups of the step are looked at", "    for (const g of this.log.groups) {\n      const keys", "    for (const g of moves.size ? moves : this.log.groups) {\n      const keys", { runs: ["two groups, and the first one appends to the log that they read, refuse, room for 2"] }],
  ["an append from outside looks at no cursor", "    draft.settle(new Set(took.map((t) => t.of)));", "    if (took.length) draft.settle(new Set(took.map((t) => t.of)));", { runs: ["records of 1 to 3 bytes, refuse"] }],
  ["retention looks at no cursor", "  draft.settle(new Set());\n", "", { runs: ["the oldest go by age, two keys"] }],
  ["the cursors of what leaves are not looked at", ", ...[...this.gone].map((e) => e.key)]", "]", { runs: ["records of 1 to 3 bytes, refuse"] }],
  ["a cursor goes that is needed", " && !this.needed(key, c, to)) this.put", ") this.put", { runs: ["room for 2, refuse, a key that never gets its Ack"] }],
  ["a cursor is needed for what is below the floor", "this.piece.records.of(key, floor)", "this.piece.records.of(key, 0)", { runs: ["the oldest go by age, two keys"] }],
  ["a cursor is needed for what leaves", "if (!this.gone.has(e)) return true; }", "return true; }", { runs: ["room for 2, refuse, a key that never gets its Ack"] }],
  ["a cursor is needed for what comes after it", "{ if (before(c, e.at)) return false; if", "{ if", { runs: ["one that was refused waits for its time"] }],
  ["the floor waits for what leaves", "for (const e of records.from(from)) if (!this.gone.has(e)) { if", "for (const e of records.from(from)) { if", { runs: ["a step appends twice to the log that it reads, the oldest go, room for 2"] }],
  ["a marker goes with the cursor", "if (c && !h && !m && !this", "if (c && !h && !this", { runs: ["the same, to its own key"] }],
  ["a held one goes with the cursor", "if (c && !h && !m && !this", "if (c && !m && !this", { runs: ["two keys"] }],
  ["the floor is written where it is", "if (to > g.floors[0]!) out", "if (to >= g.floors[0]!) out", { runs: ["one that was refused waits for its time"] }],
  // age
  ["one more leaves than the frame takes", "draft.gone.size >= most", "draft.gone.size > most", { runs: ["three are over by age, and two leave in a frame"] }],
  ["one leaves a ms before its time", "closings) > now) break", "closings) > now + 1) break", { runs: ["the oldest go by age"] }],
  ["one leaves a ms after its time", "closings) > now) break", "closings) >= now) break", { runs: ["the oldest go by age, two keys"] }],
  ["the closed time is not asked", "due(e.time, age, closings)", "due(e.time, age, [])", { runs: ["the store is closed"] }],
  ["the last one to come leaves first", "for (const e of draft.piece.records) { if (draft.gone", "for (const e of [...draft.piece.records].reverse()) { if (draft.gone", { runs: ["a late group, after a removal"] }],
  // the time while the store was closed
  ["a closing from before a wait moves it", "if (shut >= from && d > shut)", "if (d > shut)", { runs: ["the store stops twice, once by a crash"] }],
  ["a wait that is over waits again", "if (shut >= from && d > shut)", "if (shut >= from)", { time: [] }],
  ["all that was left is left", "open + Math.min(d - shut, GRACE)", "open + (d - shut)", { time: [] }],
  ["15 minutes for all", "open + Math.min(d - shut, GRACE)", "open + GRACE", { runs: ["the store is closed"] }],
  ["the closed time does not count", "d = Math.max(d, open + Math.min(d - shut, GRACE))", "d = d + open - shut", { time: [] }],
  ["after an opening only what was left", "d = Math.max(d, open + Math.min(d - shut, GRACE))", "d = open + Math.min(d - shut, GRACE)", { time: [] }],
  ["the store was open until its last clock", "shut: Math.min(clock.next, open)", "shut: clock.now", { runs: ["the store stops twice, once by a crash"] }],
  ["the store was open after its opening", "shut: Math.min(clock.next, open)", "shut: clock.next", { time: [] }],
  ["only the last closing is on record", "i >= 0 && counted < GRACE; i--", "i >= all.length - 1; i--", { time: [] }],
  ["every closing stays on record", "i >= 0 && counted < GRACE; i--", "i >= 0; i--", { time: [] }],
  ["a closing goes too late", "i >= 0 && counted < GRACE; i--", "i >= 0 && counted <= GRACE; i--", { time: [] }],
  ["the closed time counts as open", "counted += all[i]!.shut - all[i - 1]!.open;", "counted += all[i]!.open - all[i - 1]!.open;", { time: [] }],
  ["the clock is on record every half of a wait", "Math.floor(w / 4)", "Math.floor(w / 2)", { calls: [] }],
  ["the clock is on record every 2 minutes", "Math.min(60_000,", "Math.min(120_000,", { calls: [] }],
  ["the clock is on record without end", "Math.max(1, Math.floor(w / 4))", "Math.floor(w / 4)", { calls: [] }],
  // the limits and the groups
  ["limits that are wrong are taken, at the making", "  const refused = wrong(ask.limits);", "  const refused = ask.limits.largest < 0 ? \"\" : undefined;", { calls: [] }],
  ["limits that are wrong are taken, later", "  if (refused) return { refused };\n", "", { calls: [] }],
  ["a half of a byte", "Number.isSafeInteger(n) && n > 0", "n > 0", { calls: [] }],
  ["nothing at all", "Number.isSafeInteger(n) && n > 0", "Number.isSafeInteger(n) && n >= 0", { calls: [] }],
  ["an age is not looked at", "l.age !== undefined && !count(l.age)", "l.age !== undefined && l.age === 0.5", { calls: [] }],
  ["a room that no record has", "count(l.room.bytes) && l.room.bytes >= l.largest", "count(l.room.bytes)", { calls: [] }],
  ["the largest record can become less", "  if (to.largest < log.limits.largest) return", "  if (to.largest < 0) return", { calls: [] }],
  ["the room can be less than a step needs", "  if (to.room && most > to.room.bytes) return", "  if (to.room && most > to.room.bytes + 9) return", { runs: ["less room than a step needs"] }],
  ["a group is not told, by other limits", "  if (deaf) return { refused", "  if (deaf === null) return { refused", { runs: ["other limits, without Truncated"] }],
  ["an age takes no record from anybody", "l.age !== undefined || l.room?.policy === \"oldest\"", "l.room?.policy === \"oldest\"", { runs: ["other limits, without Truncated"] }],
  ["the oldest take no record from anybody", "l.age !== undefined || l.room?.policy === \"oldest\"", "l.age !== undefined", { runs: ["other limits, without Truncated"] }],
  ["it is not told how much is over", "over: to.room ? Math.max(0, records.bytes - to.room.bytes) : 0", "over: 0", { runs: ["less room, the oldest go"] }],
  ["less than nothing is over", "over: to.room ? Math.max(0, records.bytes - to.room.bytes) : 0", "over: to.room ? records.bytes - to.room.bytes : 0", { runs: ["other limits, without Truncated"] }],
  ["two groups of one name", "(g) => g.name === name || g.set === set)", "(g) => g.set === set)", { calls: [] }],
  ["two groups of the same instances", "(g) => g.name === name || g.set === set)", "(g) => g.name === name)", { runs: ["the instances of a group that is there"] }],
  ["the instances of a removed group come back", "  if (log.past.includes(set)) return", "  if (log.past.includes(name)) return", { runs: ["a group is removed, and its instances come back"] }],
  ["a new group is not told", "  if (!tells && removes(log.limits)) return", "  if (!tells && !removes(log.limits) && set === \"\") return", { calls: [] }],
  ["a group begins at a beginning that is gone", "  if (place === \"beginning\" && gone > 0) return", "  if (place === \"beginning\" && gone > 9) return", { runs: ["a late group at the beginning, which is gone"] }],
  ["what left from the middle is not counted", "const gone = p.end - p.records.count,", "const gone = p.start,", { runs: ["a late group, when one left from the middle"] }],
  ["a group at what is left begins at the start", "at = place === \"end\" ? p.end : 0;", "at = place === \"end\" ? p.end : p.start;", { runs: ["a late group, after a removal"] }],
  ["a group at the end is given what is there", "at = place === \"end\" ? p.end : 0;", "at = 0;", { runs: ["a group that starts at the end"] }],
  ["a group at what is left begins at the end", "at = place === \"end\" ? p.end : 0;", "at = place === \"beginning\" ? 0 : p.end;", { runs: ["a late group, after a removal"] }],
  ["the first group is removed", "[{ do: \"remove\", group: groupOf(log, group).id }]", "[{ do: \"remove\", group: groupOf(log, group) && log.groups[0]!.id }]", { runs: ["one of two groups is removed, refuse"] }],
  // the report, and a state of a later version
  ["what was there before a late group counts as left", "[...records.from(g.floors[0]!)].filter((e) => !done(g, e))", "[...records].filter((e) => !isDone(e, g.rows.get(e.key), 0))", { runs: ["a group that starts at the end, and its first one cannot be taken"] }],
  ["what is done counts as left", "[...records.from(g.floors[0]!)].filter((e) => !done(g, e))", "[...records.from(g.floors[0]!)]", { runs: ["one that was refused waits for its time"] }],
  ["the keys with a held one count as marked", "marks: rows.filter((r) => r.m).length", "marks: rows.filter((r) => r.m || r.h).length", { runs: ["the oldest go by age"] }],
  ["the markers that are held count as well", "held: rows.filter((r) => r.h).length", "held: rows.filter((r) => r.h && !r.h.mark).length", { runs: ["an age and room, the oldest go"] }],
  ["the bodies that are kept for one group alone", "kept: sum(log.groups.flatMap(kept)), groups", "kept: sum(log.groups.slice(0, 1).flatMap(kept)), groups", { runs: ["two groups that hold messages, by age"] }],
  ["the records that are kept have no size", "sum = (l: readonly { size: number }[]): Count => ({ count: l.length, bytes: bytes(l) })", "sum = (l: readonly { size: number }[]): Count => ({ count: l.length, bytes: l.length })", { runs: ["records of 1 to 3 bytes, the oldest go"] }],
  ["the first life is the last", "p[0] !== q[0] ? p[0] < q[0] : p[1]", "p[1]", { calls: [] }],
  ["the layout is not asked", "p[1] !== q[1] ? p[1] < q[1] : p[3]", "p[3]", { calls: [] }],
  ["a second piece is not seen", "log.pieces.length !== 1 || ", "", { calls: [] }],
  ["a second layout is not seen", " || log.layouts.length !== 1)", ")", { calls: [] }],
  ["the floor of any piece is that of the first", "  if (of !== 0) throw new Error(plain(`the log ${log.name} has no piece ${of}`));\n  draft.settle", "  draft.settle", { calls: [] }],
  ["a read of any piece is of the first", "  if (of !== 0) throw new Error(plain(`the log ${log.name} has no piece ${of}`));\n  if (offset > p.end)", "  if (offset > p.end)", { calls: [] }],
  ["a body that is not there is kept", "      if (size === undefined || body === undefined) throw new", "      if (size === null) throw new", { calls: [] }],
];

// ---------------------------------------------------------------- all of it

const t0 = Date.now(), one = (name: string, f: () => string | null): void => { const t = Date.now(), bad = f(); say(!bad, `${name}: ${Date.now() - t} ms${bad ? `\n       ${bad}` : ""}`); };
if (!FIND && !process.argv.includes("--mutations")) {
  cases();
  for (const n of ALL ? [1, 2, 3, 4] : [3]) sweep(n);
  one(`the time while the store was closed, every history of up to ${ALL ? 4 : 3} closings`, () => time(rules, ALL ? 4 : 3));
  one("what is refused, and what is an error", () => calls(rules));
  one("600 records behind one that is not done", () => held(rules));
  one(`what leaves from ${ALL ? 200_000 : 20_000} logs that refuse, and how much is looked at for it`, () => room(rules, ALL ? 200_000 : 20_000));
  for (const k of Object.keys(made)) delete made[k];
  one(`${RUNS} long runs by chance`, () => { for (let i = 1; i <= RUNS; i++) { const bad = chance(rules, i, MOVES); if (bad) return bad; } return null; });
  one(`${STORED} more, with each rule asked on the reference store too, and each frame a commit there`, () => { for (let i = 1; i <= STORED; i++) { const bad = chance(onStore(rules), 1e6 + i, MOVES); if (bad) return bad; } return null; });
  one(`each case ${ALL ? 100 : 3} times by chance, on the reference store too`, () => { for (const w of Object.values(CASES)) for (let i = 1; i <= (ALL ? 100 : 3); i++) { const bad = walk(onStore(rules), { ...w, unit: 300 }, i, ends(w)); if (bad) return bad; } return null; });
  const few = ["register", "append", "floor", "limits", "leave by room", "leave by age", "held", "cursor", "row freed", "marker", "remove", "keep", "unkeep"].filter((k) => (made[k] ?? 0) < (ALL ? 400 : 20));
  say(!few.length, `they come to every kind of change: ${JSON.stringify(made)}${few.length ? `, and to few of ${few.join()}` : ""}`);
}
if (!ALL) {
  const t = Date.now(), by = new Map(BROKEN.map(([name, , , b]) => [name, b]));
  let found = 0;
  await eachMutant(BROKEN.filter(([, , , b]) => !FIND || !Object.keys(b).length).map(([name, from, to, , ...also]): Mutation => ({ name, file: name.startsWith("the heap: ") ? "runtime/log/heap.ts" : "runtime/log/rules.ts", from, to, also: also.map(([a, b]) => [a, b]) })), async (m, _, load) => {
    const r = foundBy(m.name, FIND ? { runs: [], calls: [], time: [], held: [], room: [], chance: [] } : by.get(m.name)!, gates((await load("runtime/log/rules.ts")) as Rules), FIND);
    if (r.ok) found++;
    if (!r.ok || FIND || process.env.VIZ_SHOW) say(r.ok, r.text);
  }, false, false, "runtime");
  if (!FIND) say(found === BROKEN.length, `${found} of ${BROKEN.length} broken rules are found, ${Date.now() - t} ms`);
}
console.log(`${failures ? `${failures} failures` : "all as they should"}, ${Date.now() - t0} ms`);
process.exit(failures ? 1 : 0);
