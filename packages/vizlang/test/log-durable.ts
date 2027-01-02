// A log of the store in the durable runtime (src/runtime/durable/index.ts; docs/design/log-proof.md 5.1), on the reference store: what log-reader.ts asks of the
// small executor, asked of the one that serves.
//   crash     a run without a fault, and the same one killed at each of its points, and with no room at each of its commits, and both: it comes to the same logs, the
//             same states and the same answers, each commit is a step of the model, and its trace is well formed
//             and a settlement that found no room, in a run that is killed at each point of what comes after it: the peer is told the same again
//   trips     the same with one call that throws, of those that the reader makes to the store, to a clock and to its host. --trips N: about so many runs of each (60), 0 for every call
//   own       what only this runtime has to do with a log: log-durable-own.ts
//   kept      what a hand-over has to write while the disk is full: log-durable-kept.ts
//   lost      what of it is a message that was lost (docs/design/item2-proof.md 4.8): log-durable-lost.ts
//   turns     the stories of log-reader-turns.ts
//   both      random runs, and the actions that the model took beside them in `viz run`: --count N of them
//   tsx test/log-durable.ts [section...] [--mutations [the beginning of a name, with a space in it]]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as native from "../src/runtime/log/native.js";
import * as reader from "../src/runtime/log/reader.js";
import * as rules from "../src/runtime/log/rules.js";
import * as runtime from "../src/runtime/index.js";
import * as durable from "../src/runtime/durable/index.js";
import * as left from "../src/runtime/left.js";
import * as trace from "../src/runtime/trace.js";
import * as store from "../src/runtime/store/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { forth } from "./log-reader-both.js";
import { stories as kept } from "./log-durable-kept.js";
import { lost } from "./log-durable-lost.js";
import { own } from "./log-durable-own.js";
import { stories } from "./log-reader-turns.js";
import { type DurableKit, DurableWorld } from "./log-durable-world.js";
import { type Mutation, eachMutant } from "./mutant.js";
import { ALL, ASKS, BOTH, COPY, type Kit, LATE, LOSES, NAMES, PAIR, PLAIN, POSTS, type Program, SINK, type Setting, SOME, type Source, TIMED, script } from "./log-reader-world.js";

const worlds = (k: DurableKit): DurableKit => { const kit: DurableKit = { ...k, world: (p, o) => new DurableWorld(kit, p, o) }; return kit; };
const KIT = worlds({ reader, rules, native, runtime, store, durable, trace, left });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-durable-"));
let failed = 0;
const number = (name: string, or: number): number => { const i = process.argv.indexOf(name); return i < 0 ? or : Number(process.argv[i + 1]); }, count = number("--count", 60);
const asked = process.argv.slice(2).filter((a) => /^[a-z]+$/.test(a)), only = (section: string): boolean => !asked.length && !process.argv.includes("--mutations") || asked.includes(section);
const took = (t0: number): string => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
const ok = (c: boolean, what: string): boolean => { if (!c) { failed++; console.log(`FAIL ${what}`); } return c; };
async function program(s: Source, name: string, reads: Record<string, string>, appends: Record<string, string>): Promise<Program> {
  const pair = load(s.service, s.component);
  return { name, source: s, service: pair.service, component: pair.component, generated: await loadGenerated(pair, dir, `p_${pair.component.name}`), reads, appends };
}
const copy = await program(COPY, "copy", { jobs: "in" }, { out: "out", tries: "tries" });
const all = await program(ALL, "all", { jobs: "in" }, { out: "out" });
const sink = await program(SINK, "sink", { jobs: "out" }, {});
const asks = await program(ASKS, "asks", { jobs: "in" }, { out: "out" });
const posts = await program(POSTS, "posts", { jobs: "in" }, {}), plain = await program(PLAIN, "plain", {}, {}), pair = await program(PAIR, "pair", {}, {});
const loses = await program(LOSES, "loses", { jobs: "in" }, {}), two = await program(BOTH, "two", { jobs: "in" }, { out: "out" });
const names = await program(NAMES, "names", { jobs: "in" }, { out: "out" });
const some = await program(SOME, "some", { jobs: "in" }, { out: "out", tries: "tries" });
const timed = await program(TIMED, "timed", { jobs: "in" }, {}), late = await program(LATE, "late", { jobs: "in" }, {});
const bad = (f: () => void): string | null => { try { f(); return null; } catch (e) { return (e as Error).message; } };
const told = (kit: Kit, s: (typeof stories)[number]): string | null => bad(() => { s.run(kit, { copy, all, sink, some, timed, late } as never); });
// ---------------------------------------------------------------- mutations
const D = "runtime/durable/index.ts", R = "runtime/log/reader.ts", T = "runtime/trace.ts", I = "runtime/index.ts";
const mutations: Mutation[] = [
  { name: "C1: a step on a message of a log is in the trace as one of a timer", file: D, from: "Object.assign(cap, { of: \"log\", hand, who } satisfies Partial<Capture>);", to: "Object.assign(cap, { hand, who } satisfies Partial<Capture>);" },
  { name: "C1: the trace does not say that a message is given again", file: D, from: "...(hand.held && { held: true as const }), ", to: "" },
  { name: "C1: the key names the instance, whoever has it", file: D, from: "(per ? this.inner.ownerOf(key as string) : ONE)", to: "(per ? String(key).slice(1) : ONE)" },
  { name: "C1: each key has an instance of its own where the component is one for all", file: D, from: "(per ? this.inner.ownerOf(key as string) : ONE)", to: "(per ? this.inner.ownerOf(key as string) : String(key).slice(1))" },
  { name: "C1: a step that threw is told each time", file: D, from: "if (this.causes.get(who) !== why) {", to: "if (this.causes.get(who) !== why || why) {" },
  { name: "C1: a step that was refused is told to nobody", file: D, from: "      else if (!this.opts.onViolation) tell(", to: "      else if (this.opts.onViolation) tell(" },
  { name: "C1: a message of which the host threw is taken for one that was given", file: D, from: "return over ? \"off\" : its ?? \"refused\";", to: "return over ? \"off\" : its ?? { outcome: \"received\", events: [], sent: [] };" },
  { name: "C2: the log's part is not in the commit", file: D, from: "clock: part.clock, ...(part.logs && { logs: part.logs }) });", to: "clock: part.clock });" },
  { name: "C2: what was appended is handed to a peer too", file: D, from: "sent = did ? did.rest : o.sent ?? [];", to: "sent = o.sent ?? [];" },
  { name: "C2: nobody hears of what was committed", file: D, from: "if (part) this.ofStore(x, () => this.reader!.after(x, res, part, did));", to: "if (part && res !== \"ok\") this.reader!.after(x, res, part, did);" },
  { name: "C2: the hand is not said to the reader", file: D, from: "o.sent ?? [], o.hand), sent", to: "o.sent ?? []), sent" },
  { name: "C2: the logs do not hear that a later run has the store", file: D, from: "answered fenced`);\n      this.logs?.run.lost();", to: "answered fenced`);", also: [["is ${result.F}`);\n      this.logs?.run.lost();", "is ${result.F}`);"]] },
  { name: "C3: a client without room is told of an error", file: D, from: "if (inp && isA(e, NoRoom)) room = true;", to: "if (!inp && isA(e, NoRoom)) room = true;" },
  { name: "C3: a timer without room is forgotten", file: D, from: "      this.reader!.waits(who, () => {\n        const d = this.alone(", to: "      if (!who) this.reader!.waits(who, () => {\n        const d = this.alone(" },
  { name: "C3: a timer that waited for room, and was refused then for a value of `fresh`, is with nobody", file: D, from: "d.violation?.code === \"runtime.new_not_fresh\" && !this.owing(x)) this.owe(x);", to: "d.violation?.code === \"\") this.owe(x);" },
  { name: "C3: its host has it again after any refusal", file: D, from: "if (typeof d === \"object\" && d.violation?.code === \"runtime.new_not_fresh\" &&", to: "if ((d === \"refused\" || (typeof d === \"object\" && d.violation)) &&" },
  { name: "C3: after an error of the clock it is with nobody", file: D, from: "if (!over && ownError(e) && !this.owing(x)) this.owe(x);", to: "" },
  { name: "C1: a message whose step was refused is not given again", file: R, from: "      if (r.outcome === \"violation\") return false;\n", to: "" },
  { name: "C3: a timeout of a contract that waited for room waits behind itself", file: D, from: "{ of: \"timeout\", who } satisfies Partial<Capture>", to: "{ of: \"timeout\" } satisfies Partial<Capture>" },
  { name: "C3: a timer that waited for room waits behind itself", file: D, from: "() => { this.cap.get(x)!.who = who; return [", to: "() => { return [" },
  { name: "C3: a settlement without room is owed by nobody", file: D, from: "      this.storeError(e);\n      this.owe(x);\n      return e;", to: "      return e;" },
  { name: "C3: a step on a message of a log without room is taken for one that was refused", file: D, from: "if (isA(e, NoRoom)) return \"room\";", to: "if (isA(e, NoRoom)) return \"refused\";" },
  { name: "C4: the check of an instance does not look at the logs", file: D, from: "const wrong = its.verdict === \"pass\" && this.reader ? this.ofStore(x, () => this.reader!.check(x, D)) : []", to: "const wrong: string[] = []" },
  { name: "C4: a log whose check fails goes on", file: R, from: "if (wrong.length) this.logs.shut.set(", to: "if (wrong.length > 9) this.logs.shut.set(" },
  { name: "C5: the ports of a log have a ledger as those of a broker", file: D, from: "    if (this.logs) nativeOf.add(opts);\n", to: "" },
  { name: "C5: a program with a log is taken without one", file: D, from: "refuseClauses(generated.service, this.logs !== undefined);", to: "refuseClauses(generated.service, true);" },
  { name: "C5: the host names the instances as it likes", file: D, from: "if (this.logs?.served.reads.size && opts.instanceKey) throw", to: "if (this.logs?.served.reads.size === -1) throw" },
  { name: "doubted: the messages of such a log are given", file: R, from: "if (this.reader.shut(this.of.log) !== undefined) return undefined;", to: "if (this.reader.shut(this.of.log) === \"\") return undefined;" },
  { name: "doubted: a step appends to such a log", file: R, from: "this.open(into); const refuse", to: "const refuse" },
  { name: "OL-18: the length of a text is not looked at", file: R, from: "return n > most ? `a text", to: "return n < 0 ? `a text" },
  { name: "OL-18: the length of a text is that of its letters", file: R, from: "Buffer.byteLength(JSON.stringify(v), \"utf8\")", to: "JSON.stringify(v).length" },
  { name: "OL-18: half of a surrogate pair is a text", file: R, from: "return \"a text with half", to: "if (!v) return \"a text with half" },
  { name: "OL-18: the name of an instance has any length", file: D, from: "    ask(this.inner.sem.opts.per, Runtime.instanceKey(x), \"the name of the instance\");\n", to: "" },
  { name: "kept: an answer that finds no room is given up", file: D, from: "if (mine && !committed && p.full) {", to: "if (!mine && !committed && p.full) {" },
  { name: "kept: what an error of the store cut waits for the disk too", file: D, from: "if (mine && !committed && p.full) {", to: "if (mine && !committed) {" },
  { name: "kept: an answer that finds no room is an error of the entry that it came by", file: D, from: "        p.late = { token, how, from, seen, bare };\n        this.free(p);\n        yield* this.drainWaiting(x);\n        return;", to: "        p.late = { token, how, from, seen, bare };\n        this.free(p);\n        yield* this.drainWaiting(x);\n        throw e;" },
  { name: "kept: it is not known any more who answered", file: D, from: "p.late = { token, how, from, seen, bare };", to: "p.late = { token, how, seen, bare: false };" },
  { name: "kept: nor who turned an earlier try away", file: D, from: "p.late = { token, how, from, seen, bare };", to: "p.late = { token, how, from, seen: [], bare };" },
  { name: "kept: nor whether the answer had the headers of a peer", file: D, from: "p.late = { token, how, from, seen, bare };", to: "p.late = { token, how, from, seen, bare: false };" },
  { name: "kept: the message goes again instead of its answer", file: D, from: "if (p.late?.token === p.token) {", to: "if (p.late?.token === -1) {" },
  { name: "kept: a settlement does not wait in the line", file: D, from: "step: \"settlement\", owes: true, pub: p, entry:", to: "step: \"settlement\", owes: true, entry:" },
  { name: "kept: nor does the count of a copy", file: D, from: "step: \"observation\", owes: true, pub: p, breach:", to: "step: \"observation\", owes: true, breach:" },
  { name: "kept: on a full disk an operator, or who calls tick, is told that it is tried again", file: D, from: "and ${o.pub ? \"it is tried again\" : ", to: "and ${o.owes ? \"it is tried again\" : " },
  { name: "kept: the count of a copy that finds no room is an error of the wake", file: D, from: "          if (p.full) return; // (it waits for the disk)\n", to: "" },
  { name: "kept: a count that is written by now waits for the disk for ever", file: D, from: "      p.told = undefined;\n      p.late = p.full = undefined;", to: "      p.told = undefined;\n      p.late = undefined;" },
  { name: "kept: what was refused once is taken to be so at each later try", file: D, from: "      line.free();\n      p.full = undefined;", to: "      line.free();", also: [["p.late = p.full = undefined;\n        D = u", "p.late = undefined;\n        D = u"]] },
  { name: "kept: the unit is not held while its answer waits", file: D, from: "    line.free = this.holdUnit(p, p.unit, true);\n", to: "" },
  { name: "kept: a step of the instance does not try its answer", file: D, from: "line.free = this.holdUnit(p, p.unit, true);", to: "line.free = this.holdUnit(p, p.unit);" },
  { name: "kept: a step of the instance tries its answer in its turn", file: D, from: "did!, o.who, commit)", to: "did!, who, commit)" },
  { name: "kept: in its turn the unit is held", file: D, from: "      line.free();\n      p.full = undefined;", to: "      p.full = undefined;" },
  { name: "kept: what somebody else settled stays in the line", file: D, from: "p.line.free(); this.logs!.run.gone(p.line.who); p.line = undefined;", to: "p.line.free(); p.line = undefined;" },
  { name: "kept: a unit is held, and has no place in the line", file: D, from: "line: Pub[\"line\"] = { who, free: () => {} };", to: "line: Pub[\"line\"] = { who, free: this.holdUnit(p, p.unit, true) };", also: [["    line.free = this.holdUnit(p, p.unit, true);\n", ""]] },
  { name: "kept: all the answers of an instance have one place", file: D, from: "this.nameOf(x, \"queue\", p.qk), line:", to: "this.nameOf(x, \"queue\", p.queue.port), line:", also: [["this.nameOf(x, \"queue\", o.pub.qk)", "this.nameOf(x, \"queue\", o.pub.queue.port)"]] },
  { name: "lost: what a try without room had counted stands for the next one", file: D, from: "        this.importFrom(x, D, P, true); // (a settlement reads no rule of a zone: 3.7)\n        const ids", to: "        if (!this.inner.exportInstance(x)?.lost) this.importFrom(x, D, P, true);\n        const ids" },
  { name: "lost: a loss past the budget is told at each try", file: D, from: "      if (!o.owes) return new NoRoom(x);", to: "      if (o.breach.length) this.opts.onBreach?.(x, o.breach);\n      if (!o.owes) return new NoRoom(x);" },
  { name: "lost: that a person says so is in no entry of the trace", file: D, from: "owes: true, losses: cap.losses, breach:", to: "owes: true, breach:" },
  { name: "lost: that the client read it is known at the first try alone", file: D, from: "readThere.has(p.h)", to: "readThere.delete(p.h)" },
  { name: "lost: what a request reads is looked for where its step appends too", file: D, from: "of sent.entries()) { const reader", to: "of (o.sent ?? []).entries()) { const reader" },
  { name: "lost: what a step on a message of a log sends is taken for what a client reads", file: I, from: "if (act.type === \"deliver\" && qk === this.qkey(i, key) && !toBroker && hold.reader) inAnswer.set(o, hold.reader);", to: "if (act.type === \"deliver\" && (this.fromLog(i) || (qk === this.qkey(i, key) && !toBroker && hold.reader))) inAnswer.set(o, hold.reader ?? {});" },
  { name: "lost: a message that a log gives again is a send that was lost", file: I, from: "    if (log) {\n", to: "    if (log) {\n      if (log.held) this.spends(inst, fresh, i, key, opts.id, 1);\n" },
  { name: "lost: a mark of a log is a message that was lost", file: I, from: "    if (log) {\n", to: "    if (log) {\n      if (msg === \"Truncated\") this.spends(inst, fresh, i, key, opts.id, 1);\n" },
  { name: "lost: with the `Ack` to a log the job of a broker is over too", file: I, from: "    if (!x) return false;\n    if (x.no !== undefined", to: "    if (!x) return false;\n    if (this.native) return true;\n    if (x.no !== undefined" },
  { name: "trace: an entry of a message of a log need not say from where it is", file: T, from: "if ((e.kind === \"log\") !== (e.log !== undefined)) return", to: "if (e.kind !== \"log\" && e.log !== undefined) return" },
  { name: "trace: any entry may say from where in a log a message is", file: T, from: "if ((e.kind === \"log\") !== (e.log !== undefined)) return", to: "if (e.kind === \"log\" && e.log === undefined) return" },
  { name: "trace: what was appended is in no step", file: I, from: "          trace?.sent.push({ port: o.port, key: e.key!, msg: e.msg, values: e.values, id: o.id });\n", to: "" },
  { name: "trace: a right trace is refused, as what was appended is counted among the queues", file: T, from: "          if (durable && sem.ports[portOf(y.port)]?.append) continue;\n", to: "" },
  { name: "trace: what a line says of a log is read whatever it is", file: T, from: "  [\"log\", objectOf({ port: isText, log: isText, at: ofPlace, \"held?\": isTrue, \"mark?\": isTrue })],\n", to: "" },
  { name: "trace: the port of a place may be anything", file: T, from: "objectOf({ port: isText, log: isText, at:", to: "objectOf({ port: isAny, log: isText, at:" },
  { name: "trace: the log of a place may be anything", file: T, from: "objectOf({ port: isText, log: isText, at:", to: "objectOf({ port: isText, log: isAny, at:" },
  { name: "trace: a place may have more or fewer numbers", file: T, from: "Array.isArray(v) && v.length === 4 && v.every(", to: "Array.isArray(v) && v.every(" },
  { name: "trace: a place may have what is no number", file: T, from: "isWhole(n) && n >= 0)", to: "!(n < 0))" },
  { name: "trace: a place may have a number below 0", file: T, from: "isWhole(n) && n >= 0)", to: "isWhole(n))" },
  { name: "trace: a hold may be anything", file: T, from: "\"held?\": isTrue", to: "\"held?\": isAny" },
  { name: "trace: a mark may be anything", file: T, from: "\"mark?\": isTrue", to: "\"mark?\": isAny" },
  { name: "trace: a port with any broker gives messages of a log", file: T, from: "Object.hasOwn(broker, port) && !!broker[port].log;", to: "Object.hasOwn(broker, port);" },
  { name: "trace: any port gives messages of a log", file: T, from: "        if (!readsLog(port)) return", to: "        if (portOf(port) < 0) return" },
  { name: "trace: a message of a log is in no step", file: T, from: "if (!s || more.length ||", to: "if (!s) continue;\n        if (more.length ||" },
  { name: "trace: a message of a log is in more than one step", file: T, from: "if (!s || more.length ||", to: "if (!s ||" },
  { name: "trace: a message of a log is in the step of a timer", file: T, from: " || s.act.type !== \"deliver\" || s.act.port !== port ||", to: " || (s.act as { port?: string }).port !== port ||" },
  { name: "trace: a message of a log is in a step on another port", file: T, from: " || s.act.port !== port ||", to: " ||" },
  { name: "trace: a mark may be of a message, and a Truncated of none", file: T, from: " || (s.message!.msg === TRUNCATED) !== !!mark) return", to: ") return" },
  { name: "trace: a port reads one log and then another", file: T, from: "        if (its !== log) return", to: "        if (!its) return" },
  { name: "trace: what is given again need not be the last one", file: T, from: "if (held ? canonical(had ?? null) !== canonical(at) :", to: "if (held ? false :" },
  { name: "trace: the messages of a key come in any order", file: T, from: ": had && !after(had, at)) return", to: ": false) return" },
  { name: "trace: the messages of all keys are in one order", file: T, from: "const k = canonical([port, s.message!.key ?? null] as Json), had", to: "const k = port, had" },
  { name: "trace: a log that is made again goes on from where it was", file: T, from: "(p[0] !== q[0] ? p[0] < q[0] : p[1]", to: "(p[1]" },
  { name: "trace: a new layout goes on from where the one before it was", file: T, from: ": p[1] !== q[1] ? p[1] < q[1] : p[2]", to: ": p[2]" },
  { name: "trace: a key changes its piece in a layout", file: T, from: "p[2] === q[2] && p[3] < q[3]", to: "p[3] < q[3]" },
];
/** each part of the gate, short: what it finds, or null */
function short(kit: DurableKit): string | null {
  for (const s of own) { const why = bad(() => { s.run(kit, { copy, all, sink, asks, names }); }); if (why) return `own, ${s.name}: ${why}`; }
  const keeps = (long: boolean): string | null => { for (const s of kept) if (!s.long !== long) { const why = bad(() => { s.run(kit, { posts, plain, pair, asks }); }); if (why) return `kept, ${s.name}: ${why}`; } return null; };
  const first = keeps(false);
  if (first) return first;
  for (const s of lost) { const why = bad(() => { s.run(kit, { copy, plain, pair, asks, loses, two }); }); if (why) return `lost, ${s.name}: ${why}`; }
  for (const programs of [[copy, sink], [all, sink]]) {
    const why = bad(() => {
      const base = run(programs, {}, kit), seen = new Map<string, number>();
      // (of each kind of commit the first two)
      for (const [k, { kind }] of base.kinds) { const n = (seen.get(kind) ?? 0) + 1; seen.set(kind, n); if (n < 3 && run(programs, { fullAt: k }, kit).result() !== base.result()) throw new Error(`with no room at ${k}, a commit of the kind ${kind}, it comes to something else`); }
      for (const k of base.apart.filter((_, i) => i > 110 && i % 12 === 3)) { const why = trip(programs, k, base.result(), {}, kit); if (why) throw new Error(why); }
      for (let k = 3; k < base.points; k += 29) if (run(programs, { killAt: k }, kit).result() !== base.result()) throw new Error(`killed at ${k} it comes to something else`);
    });
    if (why) return `crash: ${why}`;
  }
  for (const s of stories) if (!s.alone) { const why = told(kit, s); if (why) return `turns, ${s.name}: ${why}`; }
  return keeps(true);
}
/** the run whose call `k` throws comes to the same */
function trip(programs: Program[], k: number, want: string, o: Setting = {}, kit = KIT): string | null {
  const why = bad(() => { const w = new DurableWorld(kit, programs, { ...o, tripAt: k }).trying(); w.open(); script(w); if (w.result() !== want) throw new Error(`it comes to\n${w.result()}\nand not to\n${want}`); });
  return why && `the call ${k} throws${o.fullAt === undefined ? "" : `, and the commit ${o.fullAt} finds no room`}: ${why}`;
}
function run(programs: Program[], o: Setting = {}, kit = KIT): DurableWorld { return new DurableWorld(kit, programs, o).all((w) => { script(w); }) as DurableWorld; }

try {
  if (only("turns")) {
    const t0 = performance.now(), its = stories.filter((s) => !s.alone);
    for (const s of its) { const why = told(KIT, s); ok(why === null, `${s.name}: ${why}`); }
    console.log(`turns: ${its.length} stories, ${took(t0)}`);
  }
  if (only("own")) {
    const t0 = performance.now();
    for (const s of own) { const why = bad(() => { s.run(KIT, { copy, all, sink, asks, names }); }); ok(why === null, `${s.name}: ${why}`); }
    console.log(`own: ${own.length} stories, ${took(t0)}`);
  }
  if (only("kept")) {
    const t0 = performance.now();
    for (const s of kept) { const why = bad(() => { s.run(KIT, { posts, plain, pair, asks }); }); ok(why === null, `${s.name}: ${why}`); }
    console.log(`kept: ${kept.length} stories, ${took(t0)}`);
  }
  if (only("lost")) {
    const t0 = performance.now();
    for (const s of lost) { const why = bad(() => { s.run(KIT, { copy, plain, pair, asks, loses, two }); }); ok(why === null, `${s.name}: ${why}`); }
    console.log(`lost: ${lost.length} stories, ${took(t0)}`);
  }
  if (only("both")) {
    const t0 = performance.now(), met = { steps: 0, gaps: 0, kills: 0 }, sets = [[copy, sink], [all, sink], [some, sink], [copy, all, sink], [copy]];
    for (let seed = 0; seed < count && failed < 5; seed++) { const why = bad(() => { forth(KIT, sets[seed % sets.length]!, seed, met); }); ok(why === null, `seed ${seed}: ${why}`); }
    console.log(`both ways: ${count} runs of the runtime in viz run, ${met.steps} actions, ${met.gaps} markers, ${met.kills} killed, ${took(t0)}`);
  }
  if (process.argv.includes("--mutations")) {
    const t0 = performance.now(), names = process.argv.slice(2).filter((a) => a.includes(" ")), none = short(KIT);
    ok(none === null, `the short gate without a mutation: ${none}`);
    console.log(`the short gate: ${took(t0)}`);
    await eachMutant(mutations.filter((m) => !names.length || names.some((n) => m.name.startsWith(n))), async (m, _c, load) => {
      const mutant = worlds({
        reader: await load(R) as DurableKit["reader"], rules: await load("runtime/log/rules.ts") as DurableKit["rules"], native: await load("runtime/log/native.ts") as DurableKit["native"], runtime: await load(I) as DurableKit["runtime"],
        store: await load("runtime/store/index.ts") as DurableKit["store"], durable: await load(D) as DurableKit["durable"], trace: await load(T) as DurableKit["trace"], left: await load("runtime/left.ts") as DurableKit["left"],
      }), t1 = performance.now(), found = short(mutant);
      ok(found !== null, `mutation '${m.name}' is not found`);
      if (found) console.log(`mutation '${m.name}' (${took(t1)}): ${found.replace(/\s+/g, " ").slice(0, 220)}`);
    }, false, false);
    console.log(`mutations: ${mutations.length}, ${took(t0)}`);
  }
  if (only("trips")) for (const [name, programs] of [["copy", [copy, sink]], ["all", [all, sink]]] as const) {
    const t0 = performance.now(), base = run([...programs]), want = base.result(), by = number("--trips", 60) ? Math.ceil(base.calls / number("--trips", 60)) : 1;
    let n = 0;
    for (let k = by >> 1; k < base.calls && failed < 5; k += by, n++) { const why = trip([...programs], k, want, n % 2 ? { fullAt: Math.floor(k * base.commits / base.calls * 0.9) } : {}); ok(why === null, `${name}, ${why}`); }
    console.log(`trips, ${name}: ${base.calls} calls, ${n} runs, ${took(t0)}`);
  }
  if (only("crash")) for (const [name, programs] of [["copy", [copy, sink]], ["all", [all, sink]]] as const) {
    const t0 = performance.now(), base = run([...programs]), want = base.result();
    let n = 0;
    const one = (what: string, o: Setting): void => {
      n++;
      try { const w = run([...programs], o); ok(w.result() === want, `${name}, ${what}: it comes to\n${w.result()}\nand not to\n${want}`); } catch (e) { ok(false, `${name}, ${what}: ${(e as Error).message}`); }
    };
    for (let k = 0; k < base.points && failed < 5; k++) one(`killed at ${k}`, { killAt: k });
    for (let k = 0; k < base.commits && failed < 5; k++) one(`no room at ${k}`, { fullAt: k });
    // (the settlement is made again, by this run or by the next one)
    const settled = [...base.kinds].filter(([, { kind }]) => kind === "settlement");
    for (const [k, { at }] of settled) for (let p = at + 1; p < at + 16 && failed < 5; p++) one(`no room at the settlement ${k}, and killed at ${p}`, { fullAt: k, killAt: p });
    const kinds = new Set([...base.kinds.values()].map((c) => c.kind));
    if (name === "copy") ok(["log", "timer", "delivery", "settlement"].every((c) => kinds.has(c)), `the commits are of ${[...kinds].join(", ")}`);
    console.log(`crash, ${name}: ${base.points} points (${[...base.passed].map(([p, c]) => `${p} ${c}`).join(", ")}), ${base.commits} commits, ${n} runs, ${took(t0)}`);
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(failed ? `${failed} failed` : "log-durable: all passed");
process.exitCode = failed ? 1 : 0;
