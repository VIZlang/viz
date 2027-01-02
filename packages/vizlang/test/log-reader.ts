// The reader of a log in the runtime (src/runtime/log/reader.ts; docs/design/log-proof.md, RD1 to RD7), on the reference store.
//   crash     two programs that read and append, and a third that reads what they append: a run without a fault, and the same one killed at each
//             point where it can be, and with no room at each of its commits, comes to the same logs, the same states and the same answers
//   trips     the same with one call that throws, of those that the reader makes to the store, to a clock and to its host: nothing is lost by it, and nothing stands still.
//             --trips N: about so many runs of each (100), 0 for every call
//   controls  the same with the log's part in a second commit, or before the step's: a run that is killed between the two shows it
//   port      one port with the most general component, for every closed contract: each step of the reader and the runtime beside the model
//   tsx test/log-reader.ts [section...]
//   tsx test/log-reader.ts port --size RECORDS,KEYS,MAX [--part K/N]     a larger search, of each N-th contract: how long one takes is not known before
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as native from "../src/runtime/log/native.js";
import * as reader from "../src/runtime/log/reader.js";
import * as rules from "../src/runtime/log/rules.js";
import * as runtime from "../src/runtime/index.js";
import * as store from "../src/runtime/store/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { text } from "./broker-adds.js";
import { type Port, ports, search, zero } from "./log-reader-port.js";
import { type Mutation, eachMutant } from "./mutant.js";
import { back, forth } from "./log-reader-both.js";
import { stories } from "./log-reader-turns.js";
import { ALL, COPY, GOES_ON, type Kit, LATE, type Program, SINK, type Setting, SOME, type Source, TIMED, World, script, windowOf } from "./log-reader-world.js";

const KIT: Kit = { reader, rules, native, runtime, store };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-reader-"));
let failed = 0;
const number = (name: string, or: number): number => { const i = process.argv.indexOf(name); return i < 0 ? or : Number(process.argv[i + 1]); }, count = number("--count", 60);
const asked = process.argv.slice(2).filter((a) => /^[a-z]+$/.test(a)), only = (section: string): boolean => !asked.length || asked.includes(section);
const took = (t0: number): string => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
const ok = (c: boolean, what: string): boolean => { if (!c) { failed++; console.log(`FAIL ${what}`); } return c; };

async function program(s: Source, name: string | undefined, reads: Record<string, string>, appends: Record<string, string>, file = ""): Promise<Program> {
  const pair = load(s.service, s.component);
  return { ...(name !== undefined && { name }), source: s, service: pair.service, component: pair.component, generated: await loadGenerated(pair, dir, `p_${pair.component.name}${file}`), reads, appends };
}
const copy = await program(COPY, "copy", { jobs: "in" }, { out: "out", tries: "tries" });
const all = await program(ALL, "all", { jobs: "in" }, { out: "out" });
const sink = await program(SINK, "sink", { jobs: "out" }, {});
const some = await program(SOME, "some", { jobs: "in" }, { out: "out", tries: "tries" });
const timed = await program(TIMED, "timed", { jobs: "in" }, {}), late = await program(LATE, "late", { jobs: "in" }, {});
const goesOn = await program(GOES_ON, "open", { jobs: "in" }, {});
const windowed = async (field: string, more = ""): Promise<Program["generated"]> => (await program(windowOf(field, more), undefined, {}, {}, field.replace(/\W/g, "_"))).generated;
const windows = { instant: await windowed("time[0s..1h]", "  time { timer lag 1h }"), date: await windowed("Day[0..1]", "  time { timer lag 1h }"), timeline: await windowed("H[0..3]") };

function run(programs: Program[], o: Setting = {}, kit = KIT): World { return new World(kit, programs, o).all((w) => script(w)); }

/** the run whose call `k` throws comes to the same */
function trip(programs: Program[], k: number, want: string, o: Setting = {}, kit = KIT): string | null {
  const why = bad(() => { const w = new World(kit, programs, { ...o, tripAt: k }).trying(); w.open(); script(w); if (w.result() !== want) throw new Error(`it comes to\n${w.result()}\nand not to\n${want}`); });
  return why && `the call ${k} throws${o.fullAt === undefined ? "" : `, and the commit ${o.fullAt} finds no room`}: ${why}`;
}
const bad = (f: () => void): string | null => { try { f(); return null; } catch (e) { return (e as Error).message; } };
// ---------------------------------------------------------------- mutations
const R = "runtime/log/reader.ts", I = "runtime/index.ts";
const mutations: Mutation[] = [
  { name: "R1: a start does not look for the keys of which the log has no record any more", file: R, from: "    for (const key of on.group.rows.keys()) l.place(this.store, key, now);\n", to: "" },
  { name: "R1: the body that is kept is not looked at", file: R, from: "?.size ?? on.group.rows.get(k)?.kept?.size;", to: "?.size;" },
  { name: "trips: a turn that was cut leaves its key in no place", file: R, from: "catch (e) { this.torn = true; if (this.cut?.e", to: "catch (e) { if (this.cut?.e" },
  { name: "trips: what a commit brought is cut, and nobody looks for the keys", file: R, from: "    const { torn } = this;\n    this.torn = true;\n", to: "    const { torn } = this;\n" },
  { name: "trips: the frame is known only once the keys have their turns", file: R, from: "    for (const { part, frame } of logs ?? []) this.frames.set(part.log, frame);\n    if (who !== undefined) this.gone(who);\n    this.kept(clock);\n    for (const { part } of logs ?? []) this.learn(part.log, part.changes, clock.now);\n", to: "    if (who !== undefined) this.gone(who);\n    this.kept(clock);\n    for (const { part } of logs ?? []) this.learn(part.log, part.changes, clock.now);\n    for (const { part, frame } of logs ?? []) this.frames.set(part.log, frame);\n" },
  { name: "trips: a step that waited for room and was cut is forgotten", file: R, from: "catch (e) { Object.assign(w, { still: true, from: now + PAUSE, disk: undefined }); throw e; } finally { this.trying = false; if (", to: "finally { this.trying = false; if (" },
  { name: "RD1: a message is given where there is no place", file: I, from: ".length >= this.sem.max(i)) return { outcome: \"deferred\", reason: \"place\"", to: ".length < 0) return { outcome: \"deferred\", reason: \"place\"" },
  { name: "RD1: a value is given outside of its window", file: I, from: "    if (waits) return { outcome: \"deferred\", reason: \"window\"", to: "    if (waits && now < 0) return { outcome: \"deferred\", reason: \"window\"" },
  { name: "RD1: an instant is asked for a moment early", file: I, from: "later(v - t.hi!);", to: "later(v - t.hi! - 1);" },
  { name: "RD1: a date is asked for with the clock of the last step", file: I, from: "    if (this.sem.clocks) this.sem.syncDates(clocks);\n", to: "" },
  { name: "RD1: the moves back that a timeline has left are not seen", file: I, from: " - BigInt(t.R) * BigInt(s.tl!.r[n])) w.over = true", to: ") w.over = true" },
  { name: "RD1: a record whose window is over is waited for", file: R, from: "        if (!r.over) {", to: "        if (!r.over || r.over) {" },
  { name: "RD2: what the component had before is sent as a new message", file: I, from: "held ? { type: \"redeliver\", ...to }", to: "!s ? { type: \"redeliver\", ...to }" },
  { name: "RD2: the model sends at the time of the last step", file: I, from: "    if (this.sem.clocks) this.sem.syncDates(s);\n    const to", to: "    const to" },
  { name: "RD3: the answers to the log are left on their way", file: I, from: "      r.state = this.logTakes(r.state);\n", to: "" },
  { name: "RD4: an end without an `Ack` is one", file: R, from: "is.get(key) ? \"open\" : \"again\"", to: "is.get(key) ? \"open\" : \"ack\"" },
  { name: "R3: what the component has in hand is given again", file: "runtime/log/rules.ts", from: "return h.again !== undefined && h.again <= now ?", to: "return (h.again ?? 0) <= now ?" },
  { name: "RD4: what the component is at work on comes again", file: R, from: "is.get(key) ? \"open\" : \"again\"", to: "is.get(key) ? \"again\" : \"again\"" },
  { name: "RD4: what a step ends beside what it was given is not seen", file: R, from: "if (key !== given && was.get(key) === is.get(key)) continue;", to: "if (key !== given) continue;" },
  { name: "RD4: a marker in the hand is ended as a record", file: R, from: "{ at: h.at, ...(h.mark && { mark: h.mark }) }", to: "{ at: h.at }" },
  { name: "RD4: the row names no instance of its own", file: R, from: "set: this.c.set, by: x,", to: "set: this.c.set, by: \"x\"," },
  { name: "RD4: what was refused comes again at once", file: R, from: "{ as, from: now + line.of.again }", to: "{ as, from: now }" },
  { name: "RD4: a step that ends something of a group that is gone stops the run", file: R, from: "      if (!on && !read) return [];\n", to: "" },
  { name: "RD5: a key does not come back after its step", file: R, from: "      l.place(this.store, key, part.clock.now);\n", to: "" },
  { name: "RD5: the key that came last has the first turn", file: R, from: "const key = first(this.ready);", to: "const key = [...this.ready].at(-1);" },
  { name: "RD5: a key passes those that wait for a place", file: R, from: "        if (l.behind(x, k, now)) continue;\n", to: "" },
  { name: "RD5: a place that is free is told to nobody", file: R, from: "if (n > 0) l.free(x); }", to: "if (n < 0) l.free(x); }" },
  { name: "RD5: a marker waits for the window of the message that it stands for", file: R, from: "every((n, i) => n === q.at[i]) && !p.mark === !q.mark;", to: "every((n, i) => n === q.at[i]);" },
  { name: "RD5: a marker waits for the room that the step on its message needed", file: R, from: " && this.waiting.size) this.other(l, c.key, now);", to: " && this.waiting.size < 0) this.other(l, c.key, now);" },
  { name: "RD5: what a key waits for is not asked for when something else is there", file: R, from: "if (n && had && same(had, n)) return;", to: "if (n && had && !had.mark === !n.mark) return;" },
  { name: "RD5: a message that has left is among those that stand still", file: R, from: "    if (n && stuck && !same(stuck, n)) this.stuck.delete(key);\n", to: "" },
  { name: "O5: a key whose step waits for room keeps the others of its instance from their places", file: R, from: "const since = line.unpark(x, k) ?? now;", to: "const since = now; line.park(x, k, now);" },
  { name: "O5: the place that a step will need which waits for room is taken by those that come after it", file: R, from: "    if (stays && need > stays.left) return refuse([], stays.left + 1);\n", to: "" },
  { name: "O5: a step that waits for a place is not told that there is one", file: R, from: "this.logs.places(this.places(x, l.port), n); ", to: "" },
  { name: "O5: a step that waits for a place keeps others from a log that it does not wait for", file: R, from: "logs: free === undefined ? into : [], rows", to: "logs: into, rows" },
  { name: "RD5: of those that wait for a place only the first one is tried", file: R, from: "if (its.size) this.ready.add(first(its.keys())!); else this.parked.delete(x);", to: "if (!its.size) this.parked.delete(x);" },
  { name: "a report: a step that waits for a place waits for room", file: R, from: "{ for: \"place\", ...(older", to: "{ for: \"room\", ...(older" },
  { name: "a report: what found no place is not among those that wait", file: R, from: "for (const [key, since] of its) all.push(", to: "for (const [key, since] of [...its].slice(1)) all.push(" },
  { name: "a report: a key waits since it was last tried", file: R, from: "else if (!its.has(key)) its.set(key, now); }", to: "else its.set(key, now); }" },
  { name: "a report: one that found a place, and no room, waits since then", file: R, from: "const since = line.unpark(x, k) ?? now;", to: "line.unpark(x, k); const since = now;" },
  { name: "a report: one that needs no room any more, and finds no place, waits since then", file: R, from: "line.park(x, k, this.logs.since(who) ?? now);", to: "line.park(x, k, now);" },
  { name: "a report: what waits for room is before what waits for a place", file: R, from: ".sort((a, b) => a.since - b.since);", to: ";" },
  { name: "a report: the marker that waits is the message", file: R, from: "return n && { at: n.at, ...(n.mark && { mark: true }) }; };", to: "return n && { at: n.at }; };" },
  { name: "a report: of one that waits for a place it does not have that an older step needs it", file: R, from: "{ for: \"place\", ...(older && { older }) }", to: "{ for: \"place\" }" },
  { name: "a report: of those that wait for room at a log it has those of every log", file: R, from: ".filter((w) => w.logs.includes(log))", to: ".filter((w) => w.logs.length)" },
  { name: "RD5: the host is told of a message each time", file: R, from: "    s.told = true;\n", to: "" },
  { name: "RD6: what asks for room passes the steps that wait", file: R, from: "if (w.logs.some((l) => into.includes(l))) return refuse([]);", to: "if (w.logs.length > 99) return refuse([]);" },
  { name: "RD6: a small step passes a large one", file: R, from: ": !w.logs.some((l) => older.has(l)) && (w.from", to: ": (w.from" },
  { name: "RD6: a step that waits is not made", file: R, from: "try { return !(\"full\" in step(logs, w)); } catch", to: "try { return \"full\" in step(logs, w) && false; } catch" },
  { name: "RD6: a step that was made waits on", file: R, from: "    if (who !== undefined) this.gone(who);\n", to: "", also: [["if (this.waiting.get(who) === w && !w.still) this.waiting.delete(who);", ""]] },
  { name: "RD6: a step that comes while others wait for the disk asks it at once", file: R, from: "(line || this.waiting.has(who))", to: "this.waiting.has(who)" },
  { name: "RD6: a timer that is due waits behind those that wait for the disk", file: R, from: "(line || this.waiting.has(who))", to: "(line || who !== \"\")" },
  { name: "RD6: who has found room on the disk is followed a second later", file: R, from: "    if (res !== \"full\") return res;\n", to: "    if (res !== \"full\") { if (this.trying) this.nextRound(); return res; }\n" },
  { name: "RD6: only the oldest tries the disk", file: R, from: "else if (disk < least) smallest = who;", to: "else if (disk < 0) smallest = who;" },
  { name: "RD6: one goes before an older one that asks the disk for the same", file: R, from: "else if (disk < least) smallest = who;", to: "else if (disk <= least) smallest = who;" },
  { name: "RD6: what a step asks the disk for is counted in bytes", file: R, from: "JSON.stringify(what).length / BLOCK)", to: "JSON.stringify(what).length / 1)" },
  { name: "RD6: where the smallest finds no room on the disk the others are not tried", file: R, from: "if (disk.small) this.round.none = true; else this.nextRound();", to: "this.nextRound();" },
  { name: "RD6: the oldest waits for each that asks the disk for less", file: R, from: "if (now < from || none || now >= from + PAUSE) break;", to: "if (now < from || none) break;" },
  { name: "RD6: what others ask a full disk for puts off those that wait for it", file: R, from: "if (!this.trying && !this.forIt()) this.nextRound();", to: "if (!this.trying) this.nextRound();" },
  { name: "RD6: a try at the disk that finds no room is not counted", file: R, from: "if (who === disk.who && w.still && w.disk !== undefined) if (disk.small)", to: "if (who === disk.who && w.still && w.disk === undefined) if (disk.small)" },
  { name: "a full disk is asked for the marker of each key", file: R, from: "if (now < this.unmarked) return false;", to: "if (now < 0) return false;" },
  { name: "RD6: a step whose try at the disk was cut tries again at once", file: R, from: "{ still: true, from: now + PAUSE, disk: undefined }", to: "{ still: true, from: now + PAUSE }" },
  { name: "RD6: a record leaves by a step that appends nothing there", file: "runtime/log/rules.ts", from: "    draft.settle(new Set(took.map((t) => t.of)));\n", to: "    if (room && !appends.length) for (const e of spent(draft)) { draft.leave(e); break; }\n    draft.settle(new Set(took.map((t) => t.of)));\n" },
  { name: "RD7: the time is on record only where something leaves", file: R, from: "if (ages.length && (this.gap !== undefined || now >= this.beat()) && tries()) return true;", to: "if (ages.length && this.gap !== undefined && tries()) return true;" },
  { name: "RD7: each try for which a full disk has no room puts off what makes room", file: R, from: "else if (res === \"full\") this.refuse(clock);", to: "else if (res === \"full\") { this.rest = clock.now + PAUSE; this.refuse(clock); }" },
  { name: "RD7: each step for which a full disk has no room puts off what makes room", file: R, from: "noDisk(did?: Did): void { this.refused", to: "noDisk(did?: Did): void { this.rest = this.time() + PAUSE; this.refused" },
  { name: "RD7: a full disk is asked twice a second for what makes room", file: R, from: "if (r === \"full\") this.rest = now + PAUSE; return", to: "if (r === \"full\") this.rest = now + PAUSE / 2; return" },
  { name: "RD7: what leaves in the frame that has a closing is asked for without it", file: R, from: "retain(log, clock.now, this.closed(clock), PORTION)", to: "retain(log, clock.now, this.store.times().closings, PORTION)" },
  { name: "1.4: a closing that the disk had no room for is forgotten", file: R, from: "until: Math.max(next, now + 2 * PAUSE), ...(shut !== undefined && { shut, found", to: "until: Math.max(next, now + 2 * PAUSE), ...(shut !== undefined && { found" },
  { name: "1.4: the time in which the disk was full after a closing is told as a part of it", file: R, from: "found = this.unsaid?.found ?? { t: now, m };", to: "found = { t: now, m };" },
  { name: "1.4: a run that asks a full disk in vain stands still", file: R, from: "Math.max(clock.next, unsaid?.until ?? 0)", to: "clock.next" },
  { name: "1.4: a run that had asked a full disk in vain cannot stand still", file: R, from: "until: Math.max(next, now + 2 * PAUSE)", to: "until: Infinity" },
  { name: "1.4: a run stands still between two tries of a full disk", file: R, from: "until: Math.max(next, now + 2 * PAUSE)", to: "until: next" },
  { name: "1.4: a start that takes long is no closing", file: R, from: "shut = clock && ages.length ?", to: "shut = this.last && clock && ages.length ?" },
  { name: "1.4: a clock that was put on as the run started is followed without a word", file: R, from: "(last ? shut : gap)", to: "(last ? shut : undefined)" },
  { name: "1.4: the time that the store was not open before a stop is on no record", file: R, from: "{ ...clock, next: clock.now }", to: "{ now: clock.now, next: clock.now }" },
  { name: "a frame that was refused ends the run, and the host does not hear of it", file: R, from: "      this.cut = { e };\n", to: "" },
  { name: "a frame that was refused is told twice", file: R, from: "if (this.cut?.e === e) this.cut = undefined; ", to: "" },
  { name: "1.4: a run that stood still does not say so", file: R, from: "...(shut < now && { shut }) }", to: "...(shut < 0 && { shut }) }" },
  { name: "1.4: the clock of an append does not know of what it brings", file: R, from: "clock = this.clock(now, [log]);", to: "clock = this.clock(now);" },
  { name: "1.4: the clock of a step does not know of what it appends", file: R, from: "this.logs.clock(now, did?.appends.map((a) => a.log));", to: "this.logs.clock(now);" },
  { name: "1.4: a clock that was put on is followed without a word", file: R, from: "    this.gap ??= t;\n", to: "" },
  { name: "1.4: a clock that was set back is followed", file: R, from: "if (host - t <= AHEAD) return t;", to: "if (Math.abs(host - t) <= AHEAD) return t;" },
  { name: "a floor that is behind is left there", file: R, from: "done(on.group, e)) this.behind.add(l); else this.behind.delete(l);", to: "done(on.group, e)) this.behind.delete(l); else this.behind.delete(l);" },
  { name: "the appends of a step in another order", file: R, from: "appends: sent.flatMap(", to: "appends: [...sent].reverse().flatMap(" },
  { name: "what was appended is sent too", file: R, from: "rest: sent.filter((o) => mine(o) === undefined)", to: "rest: [...sent]" },
  { name: "an id, and the side of the peer, are kept for a port that reads", file: I, from: "return !!this.brokerOf(i)?.redeliver && !this.fromLog(i);", to: "return !!this.brokerOf(i)?.redeliver;" },
  { name: "what was answered stays on its way", file: I, from: "        if (this.fromLog(j)) continue;\n", to: "" },
  { name: "a step from a log is in a trace as one of a client", file: I, from: "if (this.native && !tap && trace) throw", to: "if (!this.native && !tap && !this.opts) throw" },
  { name: "a client sends to a port that reads a log", file: I, from: "if (!log && this.fromLog(i)) throw", to: "if (!log && i < 0) throw" },
];
/** each part of the gate, short: what it finds, or null */
function short(kit: Kit, few: Port[]): string | null {
  for (const s of stories) { const why = bad(() => { s.run(kit, { copy, all, sink, some, timed, late, goesOn, windows }); }); if (why) return `turns, ${s.name}: ${why}`; }
  for (const programs of [[copy, sink], [all, sink]]) {
    const why = bad(() => {
      const base = run(programs, {}, kit);
      for (let k = 3; k < base.points; k += 17) if (run(programs, { killAt: k }, kit).result() !== base.result()) throw new Error(`killed at ${k} it comes to something else`);
      for (const k of [...Array.from({ length: Math.floor(base.calls / 31) }, (_, i) => 8 + 31 * i), ...base.apart.filter((_, i) => i > 110 && i % 6 === 3), ...base.next.filter((_, i) => i % 2 === 0)]) { const why = trip(programs, k, base.result(), k % 2 ? { fullAt: Math.floor(k * base.commits / base.calls * 0.9) } : {}, kit); if (why) throw new Error(why); }
      for (let k = 1; k < base.commits; k += 9) if (run(programs, { fullAt: k }, kit).result() !== base.result()) throw new Error(`with no room at ${k} it comes to something else`);
    });
    if (why) return `crash: ${why}`;
  }
  for (const p of few) { const why = search(kit, p, { records: 2, keys: 1, max: 1 }, zero()); if (why) return `port: ${why}`; }
  for (let seed = 0; seed < 6; seed++) { const why = bad(() => { forth(kit, seed % 2 ? [copy, sink] : [all, sink], seed, { steps: 0, gaps: 0, kills: 0 }); back(kit, seed % 2 ? copy : all, seed, { steps: 0 }); }); if (why) return `both ways, seed ${seed}: ${why}`; }
  return null;
}

try {
  if (only("turns")) {
    const t0 = performance.now();
    for (const s of stories) { const why = bad(() => { s.run(KIT, { copy, all, sink, some, timed, late, goesOn, windows }); }); ok(why === null, `${s.name}: ${why}`); }
    console.log(`turns: ${stories.length} stories, ${took(t0)}`);
  }
  if (only("both")) {
    const t0 = performance.now(), met = { steps: 0, gaps: 0, kills: 0 }, drawn = { steps: 0 }, sets = [[copy, sink], [all, sink], [some, sink], [copy, all, sink], [copy]];
    for (let seed = 0; seed < count && failed < 5; seed++) { const why = bad(() => { forth(KIT, sets[seed % sets.length]!, seed, met); }); ok(why === null, `seed ${seed}: ${why}`); }
    for (let seed = 0; seed < count && failed < 5; seed++) { const why = bad(() => { back(KIT, seed % 2 ? copy : all, seed, drawn); }); ok(why === null, `the model first, seed ${seed}: ${why}`); }
    console.log(`both ways: ${count} runs of the runtime in viz run, ${met.steps} actions, ${met.gaps} markers, ${met.kills} killed; ${count} runs of the model in the runtime, ${drawn.steps} steps, ${took(t0)}`);
  }
  if (process.argv.includes("--mutations")) {
    const t0 = performance.now(), all = ports(1), few = ["Nack -> R", "Late -> E", "Truncated -> A"].flatMap((x) => { const p = all.find((q) => text(q.ts).includes(x)); return p ? [p] : []; }), names = process.argv.slice(2).filter((a) => a.includes(" "));
    const none = short(KIT, few);
    ok(few.length === 3 && none === null, `the short gate without a mutation: ${none}`);
    await eachMutant(mutations.filter((m) => !names.length || names.some((n) => m.name.startsWith(n))), async (m, _c, load) => {
      const mutant: Kit = { reader: await load(R) as Kit["reader"], rules: await load("runtime/log/rules.ts") as Kit["rules"], native: await load("runtime/log/native.ts") as Kit["native"], runtime: await load(I) as Kit["runtime"], store: await load("runtime/store/index.ts") as Kit["store"] };
      const found = short(mutant, few);
      ok(found !== null, `mutation '${m.name}' is not found`);
      if (found) console.log(`mutation '${m.name}': ${found.replace(/\s+/g, " ").slice(0, 200)}`);
    }, false, false);
    console.log(`mutations: ${mutations.length}, ${took(t0)}`);
  }
  if (only("port")) {
    const list = (name: string): number[] | undefined => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]!.split(/[,/]/).map(Number); };
    const [records, keys, max] = list("--size") ?? [2, 1, 1], [k, of] = list("--part") ?? [1, 1], size = { records: records!, keys: keys!, max: max! };
    const t0 = performance.now(), all = ports(size.max).filter((_, i) => i % of! === k! - 1), met = zero();
    for (const p of all) { const r = search(KIT, p, size, met); if (!ok(r === null, `port: ${r}`) && failed > 3) break; }
    console.log(`port, ${size.records} records, ${size.keys} keys, max ${size.max}: ${all.length} contracts, ${met.steps} steps (${met.again} given again, ${met.marks} markers, ${met.later} later answers, ${met.timeouts} timeouts, ${met.between} with a record between the read and the commit), ${took(t0)}`);
  }
  if (only("crash")) for (const [name, programs] of [["copy", [copy, sink]], ["all", [all, sink]], ["both", [copy, all, sink]]] as const) {
    // (where two programs append to one log, the order of their records is not the same after a kill)
    const t0 = performance.now(), base = run([...programs]), want = name === "both" ? null : base.result(), by = name === "both" ? 5 : 1;
    let n = 0;
    const one = (what: string, o: Setting): void => {
      n++;
      try { const w = run([...programs], o); ok(want === null || w.result() === want, `${name}, ${what}: it comes to\n${w.result()}\nand not to\n${want}`); } catch (e) { ok(false, `${name}, ${what}: ${(e as Error).message}`); }
    };
    for (let k = 0; k < base.points; k += by) one(`killed at ${k}`, { killAt: k });
    for (let k = 0; k < base.commits; k += by) one(`no room at ${k}`, { fullAt: k });
    console.log(`crash, ${name}: ${base.points} points, ${base.commits} commits, ${n} runs, ${took(t0)}`);
  }
  if (only("trips")) for (const [name, programs] of [["copy", [copy, sink]], ["all", [all, sink]]] as const) {
    const t0 = performance.now(), base = run([...programs]), want = base.result(), by = number("--trips", 100) ? Math.ceil(base.calls / number("--trips", 100)) : 1;
    let n = 0;
    // (every second one in a run in which a commit finds no room, so that a step waits)
    for (let k = by >> 1; k < base.calls && failed < 5; k += by, n++) { const why = trip([...programs], k, want, n % 2 ? { fullAt: Math.floor(k * base.commits / base.calls * 0.9) } : {}); ok(why === null, `${name}, ${why}`); }
    console.log(`trips, ${name}: ${base.calls} calls, ${n} runs, ${took(t0)}`);
  }
  // Theorem 3 needs the one commit: with two, or with the append before it, a run without a fault comes to the same, and a killed one does not
  if (only("controls")) for (const control of ["the appends in a second commit", "the appends before the commit", "the answers in a second commit"] as const) {
    const want = run([copy]).result(), alone = run([copy], { control });
    ok(alone.result() === want, `${control}, and nobody kills the run: it comes to\n${alone.result()}\nand not to\n${want}`);
    let k = 0;
    for (; k < alone.points; k++) { try { if (run([copy], { control, killAt: k }).result() !== want) break; } catch { break; } }
    ok(k < alone.points, `${control}: no kill of ${alone.points} shows it`);
    console.log(`control, ${control}: shown by a kill at ${k} of ${alone.points}`);
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(failed ? `${failed} failed` : "log-reader: all passed");
process.exitCode = failed ? 1 : 0;
