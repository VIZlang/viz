// The logs of a store on VIZ's engine (docs/design/log-store.md): src/runtime/store/engine/ against the reference model of test/log-store.ts, which each gate
// drives beside it. A state is all that a store has: the instances of each component, every thing of every log, and each body, read from its place on the disk.
//
//   model   random frames of two components on two logs, restarts with and without a clean stop, compactions, and the bodies written again, on the emulated file system and on a
//           real folder: after each operation the engine has what the model has; a frame that is refused, or that throws, leaves it as it was; and once the bodies are written again no
//           file of them is half empty, or short;
//   crash   a fixed chain of two runs (log-store.md 5: a commit that pushes out a held message, the second name of a segment, the last reader of a body, a compaction, the bodies
//           written again, a run that is killed between an append and its sync), crashed before every file operation: a recovery has every frame that was answered, each whole, with
//           all its bodies, and no file that nobody reads; and it goes on from there;
//   full    the disk full at each part of a frame, and a second error at each operation that follows: the answer is `full`, or the run ends; what is there of the frame is read by nobody, ever;
//           what makes room is done in the meantime, and once there is room everything is; on a store without a log the run ends;
//   back    a full disk, and room that could be given back: the rest of a torn frame, a file that a few short bodies hold, one that no body holds, and a log of which nothing is needed: a host that
//           takes each step that the engine names has it back, and a message is taken again, with no restart; each crashed before every file operation, and each operation failing in its turn;
//   fence   a run that is stopped at every file operation of its appends, a compaction and the bodies written again, while a later run takes the folder: what it was answered is there, what
//           comes after is not, and it takes nothing away that the later run reads; the same of a start that is held up, and of one that cuts a file on a full disk;
//   parts   two components of one folder: their instances, programs and stop records; a folder of one that gets a second; a last frame that is damaged, which stops its instance and its
//           logs, and nothing else;
//   edges   files that something else deleted or damaged; a body whose bytes are others; logs by the hundred in one commit;
//   form    the bytes of a store with logs: those of the version that wrote them first.
//
//   tsx test/log-engine.ts [--quick] [--real] [--gate NAME] [--mutant NAME | --no-mutants] [--shard K/N]
//   node --expose-gc --import tsx test/log-engine.ts --measure N     what an opening costs with N records (npm run build first)
// --shard: the K-th of N parts of the seeds of `model`, of the cases of `full` and `back`, and of the mutations, with the other gates in the first; the parts run side by side.
// With --real also `killed`: a process that appends, killed at random moments (SIGKILL; TerminateProcess on Windows). The exit code is 1 when a gate fails on the code, or a mutation
// passes the gate that its row names, or cannot run.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkArgs, partOf, passed } from "./durable-args.js";
import { Emu, step, type ActorFS, type Entry, type Rec } from "./durable-engine-fs.js";
import { checkNames } from "./names.js";
import { hashText, plain } from "./texts.js";
import * as R from "../src/runtime/store/index.js";
import type { LogOf } from "../src/runtime/store/logs.js";
import type * as Real from "../src/runtime/store/engine/index.js";
import type { Change, CommitResult, GroupRecord, Json, Position, StepSpec, Store } from "../src/runtime/store/index.js";

type Eng = typeof Real;
const here = path.dirname(fileURLToPath(import.meta.url)), storeDir = path.join(here, "..", "src", "runtime", "store");
const quick = process.argv.includes("--quick");
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
/** the part of the seeds, and of the other cases that a gate has many of, that this process runs: of --shard, and every one of a mutated engine */
let spread: readonly number[] | null = null;
const mine = (i: number): boolean => !spread || i % spread[1]! === spread[0]! - 1;

interface Mutation { name: string; gate: string; what: string; file: string; from: string; to: string }
const E = "engine/engine.ts", F = "engine/frame.ts";
const MUTATIONS: Mutation[] = [
  // the form
  { name: "head-names-no-log", gate: "parts", what: "the head of a frame does not name its logs", file: F, from: "const all = `,${of.join(\",\")}`", to: "const all = `,${of[0] ?? 0}`" },
  { name: "head-too-long", gate: "parts", what: "the head of a frame names more logs than a reader takes", file: F, from: "its = all.length <= WIDTH ? all : `,${of[0] ?? 0},*${had}`", to: "its = all" },
  { name: "head-many-none", gate: "parts", what: "a frame on too many logs to name them says that it is of none", file: F, from: "Array.from({ length: Number(m[3]) }, (_, i) => i)", to: "[]" },
  { name: "head-many-unsaid", gate: "parts", what: "such a frame does not say how many logs there were", file: F, from: "`,${of[0] ?? 0},*${had}`", to: "`,${of[0] ?? 0},*`" },
  { name: "head-names-made", gate: "parts", what: "the head of a frame names the log that it makes, by a number that is of another one if it does not stand", file: E, from: ".filter((n) => n >= 0);\n    const { frame, texts }", to: ".map((n) => (n < 0 ? all.length : n));\n    const { frame, texts }" },
  { name: "numbers-of-logs-anew", gate: "model", what: "a snapshot has the logs in another order than that in which they were made", file: E, from: "const frames: Buffer[] = [], logs = this.idx.inOrder(),", to: "const frames: Buffer[] = [], logs = this.idx.inOrder().sort((a, b) => (a.name < b.name ? -1 : 1))," },
  { name: "older-head-taken", gate: "edges", what: "a damaged frame of an older build is read as if its head named what was there", file: E, from: "if (of && (!of.logs || Math.max(-1, ...of.logs) >= had(k))) throw", to: "if (of && k < 0) throw" },
  { name: "older-star-taken", gate: "edges", what: "the same of \"*\" alone", file: E, from: "(!of.logs || Math.max(-1, ...of.logs) >= had(k))", to: "of.logs && Math.max(-1, ...of.logs) >= had(k)" },
  { name: "nothing-has-a-side-file", gate: "parts", what: "a damaged last frame of nothing that was there has a side file, which nobody is told of", file: E, from: "t.x !== \"\" || t.of?.logs?.length) this.sideFile(", to: "true) this.sideFile(" },
  { name: "nothing-unsaid", gate: "crash", what: "nobody is told of a damaged last frame that was of nothing that was there", file: E, from: "      else empty.push({ file: segName(s.n), bytes: tail.length });\n", to: "" },
  { name: "texts-written", gate: "model", what: "the place of the first text is taken from the wrong end of a length", file: F, from: "texts: h.length + HASH + 8 + n }", to: "texts: h.length + HASH + n }" },
  { name: "texts-read", gate: "model", what: "the same as a recovery finds it", file: F, from: "texts: bodyAt + 8 + first }", to: "texts: bodyAt + first }" },
  // the second names
  { name: "name-not-on-record", gate: "crash", what: "the second name is not on the disk before the frame that needs it", file: E, from: "      this.fs.syncDir(); // the name on record before the frame that needs it\n", to: "" },
  { name: "name-not-counted", gate: "edges", what: "a segment that lost its first name is the run's own, since it has the second", file: E, from: "own.named = true; this.links++;", to: "own.named = true;" },
  { name: "name-goes-at-once", gate: "parts", what: "the file of the last reader goes with the frame that ends it, which may yet be damaged", file: E, from: "      this.freed();\n      apply(placesOf(t?.parts ?? [], this.n, r + texts));", to: "      apply(placesOf(t?.parts ?? [], this.n, r + texts));\n      this.freed();" },
  { name: "name-goes-at-once-moved", gate: "parts", what: "the same of bodies that are written again", file: E, from: "      this.freed();\n      let off = r + first;\n      for (const [log, at, len] of moves) { this.idx.made(log).move(at, { n: this.n, off, len, held: 0 }); off += len; }", to: "      let off = r + first;\n      for (const [log, at, len] of moves) { this.idx.made(log).move(at, { n: this.n, off, len, held: 0 }); off += len; }\n      this.freed();" },
  { name: "name-goes-early", gate: "crash", what: "a file goes before the frame that takes its last body away", file: E, from: "    const { frame, texts } = wideFrame(FT.WIDE, x, [component, ...of], all.length, head,", to: "    for (const [n] of this.files) if (n !== this.n && t?.parts.some((p) => p.changes.some((c) => c.do === \"leave\" && c.why === \"age\"))) this.drop(bodyName(n));\n    const { frame, texts } = wideFrame(FT.WIDE, x, [component, ...of], all.length, head," },
  { name: "name-again-not-on-record", gate: "crash", what: "a second name that a start makes again is not on the disk before the first one goes", file: E, from: "    if (again || nums(names, SEG_RE).some((n) => n <= base && files.get(n)?.named)) this.fs.syncDir();\n", to: "" },
  { name: "name-not-again-live", gate: "crash", what: "a compaction deletes the first name of bodies whose second one something else has deleted", file: E, from: "      this.seconds(this.files); // (", to: "      // (" },
  { name: "name-again-late", gate: "crash", what: "a compaction gives the second name again once the folder is synced, and deletes the first one", file: E, from: "      this.seconds(this.files); // (where something else has deleted the second name of bodies, their first one is the last that they have)\n      this.fs.syncDir();\n", to: "      this.fs.syncDir();\n      this.seconds(this.files);\n" },
  { name: "name-stays", gate: "crash", what: "a file that no body is in stays while the run goes on", file: E, from: "if (b.count === 0 && n !== this.n) { if (b.named) this.drop(bodyName(n));", to: "if (b.count === 0 && n !== this.n) {" },
  { name: "name-stays-start", gate: "crash", what: "a start leaves the names that no body is read by", file: E, from: "    for (const n of nums(names, BODY_RE)) if (!files.get(n)?.named) this.drop(bodyName(n));\n", to: "" },
  { name: "name-stays-fenced", gate: "fence", what: "a compaction leaves the name that a run made as it was fenced", file: E, from: "if (k <= n && !this.files.has(k)) this.drop(bodyName(k));", to: "void k;" },
  { name: "name-of-later-run", gate: "fence", what: "a compaction takes the names away that it does not know, also those of a later run", file: E, from: "if (k <= n && !this.files.has(k)) this.drop(bodyName(k));", to: "if (!this.files.has(k)) this.drop(bodyName(k));" },
  { name: "name-not-again", gate: "edges", what: "a name that something deleted is not made again while the first one is there", file: E, from: "try { this.fs.link(segName(n), bodyName(n)); again = true; }", to: "try { this.fs.link(\"\", bodyName(n)); again = true; }" },
  { name: "name-by-the-list", gate: "edges", what: "a second name that is on its way out counts as there", file: E, from: "try { this.fs.readAt(bodyName(n), 0, 1); return undefined; }", to: "try { if (!this.fs.exists(bodyName(n))) this.fs.readAt(bodyName(n), 0, 1); return undefined; }" },
  { name: "name-unknown-goes", gate: "edges", what: "the first name goes where it is not known whether the second one can be read", file: E, from: "this.only.has(k) || !this.drop", to: "!this.drop" },
  { name: "bodies-gone-unsaid", gate: "edges", what: "a store is opened whose bodies are gone", file: E, from: "for (const [name, count] of this.gone) throw", to: "for (const [name, count] of [...this.gone].slice(0, 0)) throw" },
  { name: "lost-body-unsaid", gate: "edges", what: "the second name of a file of the log that is gone says nothing", file: E, from: "if (B > Math.max(n, M)) return", to: "if (B < 0) return" },
  { name: "body-unchecked", gate: "edges", what: "a body is given as it is on the disk, whatever it is", file: E, from: "if (crypto.createHash(\"sha256\").update(text).digest(\"hex\") !== b.hash) throw", to: "if (text.length !== p.len) throw" },
  // what a compaction is paid with
  { name: "paid-by-itself", gate: "edges", what: "the first frame that a compaction writes counts for the next one", file: E, from: "this.files.set(this.n, made(size));", to: "this.files.set(this.n, made(size, { added: size }));" },
  { name: "paid-by-moves", gate: "edges", what: "the bodies that are written again count for the next compaction", file: E, from: "own.added = was; own.moved += bytes;", to: "own.moved += bytes;" },
  { name: "moved-dead-uncounted", gate: "edges", what: "what was written again counts for nothing once it has left", file: E, from: "b.added + b.rest + b.moved - b.alive", to: "b.added + b.rest" },
  { name: "room-lost", gate: "edges", what: "on a full disk a compaction takes more room than it gives back", file: E, from: "        if (more === null) return \"later\";\n", to: "" },
  // the bodies written again
  { name: "moves-not-read", gate: "crash", what: "a recovery does not see that bodies were written again", file: E, from: "{ idx.made(log).move(at, { n: s.n, off, len }); off += len; }\n        } else if (f.type === FT.CLOSE)", to: "{ void log; void at; off += len; }\n        } else if (f.type === FT.CLOSE)" },
  { name: "moves-of-log-alone", gate: "model", what: "a body that is kept aside is not written again with its record", file: "logs.ts", from: "for (const e of [this.record(at), ...(this.aside.get(at.join()) ?? [])]) if (e)", to: "for (const e of [this.record(at)]) if (e)" },
  { name: "sparse-half", gate: "model", what: "a file of which the most is gone stays", file: E, from: "(b.bytes * 2 < b.size || b.size < SIZES.portion)", to: "b.size < SIZES.portion" },
  { name: "sparse-short", gate: "edges", what: "short files stay, one for each start", file: E, from: "(b.bytes * 2 < b.size || b.size < SIZES.portion)", to: "b.bytes * 2 < b.size" },
  { name: "sparse-any", gate: "edges", what: "the bodies of a file are written again that the log needs all the same", file: E, from: "n <= this.covered && b.count > 0", to: "n !== this.n && b.count > 0" },
  { name: "old-left-open", gate: "edges", what: "an error as the run goes on in its next segment leaves the one before it open", file: E, from: "try { this.shut(\"made\"); } finally { this.shut(\"old\"); }", to: "this.shut(\"made\");" },
  { name: "old-forgotten", gate: "edges", what: "a run that fences the store again leaves its segment open", file: E, from: "made: -1, old: this.fd, ", to: "made: -1, " },
  { name: "made-stays", gate: "edges", what: "a start that stops leaves the segment open that it made", file: E, from: "try { this.spares(); } catch {", to: "try { this.g > 0 && this.spares(); } catch {" },
  { name: "read-not-noted", gate: "edges", what: "a file that is read stays open where an error comes before it is noted", file: "engine/fs.ts", from: "try { this.reading.set(name, fd); } catch (e) { fs.closeSync(fd); throw e; }", to: "this.reading.set(name, fd);" },
  { name: "read-held", gate: "edges", what: "one file that is not closed keeps the others open", file: "engine/fs.ts", from: "try { this.letGo(name); } catch (e) { first ??= e; }", to: "this.letGo(name);" },
  { name: "shut-twice", gate: "edges", what: "a file is closed twice, the second time as one that was made for nothing", file: E, from: "this.fd = fd; this.made = -1; this.n++;", to: "this.fd = fd; this.n++;" },
  { name: "shut-again", gate: "edges", what: "a closing that the disk failed is tried again, by a number that may be another file's", file: E, from: "this[which] = -1; if (fd >= 0) this.fs.close(fd); }", to: "if (fd >= 0) this.fs.close(fd); this[which] = -1; }" },
  { name: "moving-stays", gate: "edges", what: "what was to be written again before a compaction is all that is after it", file: E, from: "this.covered = n; this.moving = [];", to: "this.covered = n;" },
  // a full disk
  { name: "full-ends", gate: "full", what: "a full disk ends the run", file: E, from: "if (!logs || !noRoom(e)) throw e; return this.sealed(at.length, e);", to: "throw e;" },
  { name: "full-of-no-log", gate: "full", what: "a full disk does not end the run on a store without a log", file: E, from: "if (!logs || !noRoom(e)) throw e; return this.sealed(at.length, e);", to: "if (!noRoom(e)) throw e; return this.sealed(at.length, e);" },
  { name: "full-goes-on-behind", gate: "full", what: "the run goes on behind what is there of the frame", file: E, from: "return this.sealed(at.length, e); }", to: "return this.cramped = true, \"full\"; }" },
  { name: "full-no-next-ends", gate: "full", what: "the run ends where there is no room for the next segment either", file: E, from: "      if (this.linked || !noRoom(e)) throw e;\n      this.tries++; // (its", to: "      if (e) throw e;\n      this.tries++; // (its" },
  { name: "full-next-forgotten", gate: "full", what: "the next frame goes behind a part of one, where there was no room for the next segment", file: E, from: "    if (this.owed) { const r = this.guard(() => this.rolled()); if (r !== \"ok\") return r; }\n", to: "" },
  { name: "full-close-behind", gate: "full", what: "a run that stops by itself writes its last frame behind such a part", file: E, from: "if (!this.broken && this.F === this.g && !this.owed) { this.fs", to: "if (!this.broken && this.F === this.g) { this.fs" },
  { name: "full-part-strange", gate: "back", what: "the bytes of such a part are taken for those of another run", file: E, from: "if (st.nlink < this.links || st.size !== this.size + this.scrap) return this.fenced();", to: "if (st.nlink < this.links || st.size !== this.size) return this.fenced();" },
  { name: "full-whole-unsaid", gate: "full", what: "a frame that is whole on the disk, with no seal before it, is answered as not written", file: E, from: "      if (this.scrap >= len) throw why;\n", to: "" },
  { name: "full-not-on-record", gate: "full", what: "the segment after a full disk is not on the disk before a frame in it is answered", file: E, from: "        this.syncNewSegment();\n        const n = this.n, { scrap }", to: "        const n = this.n, { scrap }" },
  { name: "reserve-held-ends", gate: "full", what: "a reserve that another program has open ends the run", file: E, from: "if (held || !(heldUp(e) || codeOf(e) === \"EPERM\" || codeOf(e) === \"EEXIST\")) throw e;", to: "throw e;" },
  { name: "reserve-held-stays", gate: "full", what: "such a reserve is not deleted before the next start", file: E, from: "(TMP_RE.test(name) || ROOM_RE.test(name) || RUN_RE.test(name))", to: "(TMP_RE.test(name) || RUN_RE.test(name))" },
  { name: "full-seal-behind", gate: "full", what: "the seal takes in what is there of the frame", file: E, from: "seal: this.size, ...this.named() }, first", to: "seal: this.fs.fstat(this.fd).size, ...this.named() }, first" },
  { name: "reserve-kept", gate: "full", what: "the reserve does not give way", file: E, from: "    this.gives();\n    let r", to: "    let r" },
  { name: "reserve-not-for-snapshot", gate: "back", what: "a compaction on a full disk does not get the reserve", file: E, from: "if (this.cramped || gave) this.gives();", to: "if (gave) this.gives();" },
  { name: "reserve-not-for-bodies", gate: "back", what: "the bodies of a file are written again on a full disk without the reserve, so that it takes a compaction", file: E, from: "    if (next || this.dead() > FRAME) this.gives();\n", to: "" },
  { name: "unused-with-needed", gate: "back", what: "what is told to be of no use has the bodies that are needed in it", file: E, from: "b.size + b.rest - this.takes(b) : 0), 0), base", to: "b.size + b.rest : 0), 0), base" },
  { name: "reserve-for-ever-gone", gate: "full", what: "there is no reserve again once there is room", file: E, from: " && !this.guard(() => this.reserve())) return \"full\";", to: ") return \"full\";" },
  { name: "cramped-writes", gate: "full", what: "what is left of the reserve is for any frame", file: E, from: "if (this.cramped && !this.small(x, t) &&", to: "if (this.cramped && false &&" },
  { name: "cramped-nothing-leaves", gate: "full", what: "nothing leaves while the disk is full", file: E, from: "if (this.cramped && !this.small(x, t) &&", to: "if (this.cramped &&" },
  { name: "cramped-no-step-leaves", gate: "full", what: "nothing leaves by a step while the disk is full", file: E, from: "(x === \"\" || t.parts.some((p) => p.changes.some((c) => c.do === \"leave\")))", to: "x === \"\"" },
  { name: "cramped-no-clock", gate: "full", what: "the time stands still while the disk is full", file: E, from: "(x === \"\" || t.parts.some(", to: "(t.parts.some(" },
  { name: "start-without-reserve", gate: "full", what: "a start that finds no room for the reserve takes what it has for enough", file: E, from: "    this.cramped = !this.room;\n", to: "    if (this.room) this.cramped = false;\n" },
  { name: "name-full-ends", gate: "full", what: "no room for the second name ends the run", file: E, from: "        if (logs && noRoom(e)) { this.cramped = true; return \"full\"; }\n", to: "" },
  // what is of no use on a full disk
  { name: "cut-no-rest", gate: "back", what: "what there was room for of a frame stays in its file for ever", file: E, from: "        this.files.get(n)!.rest = scrap;\n        this.trim(n);\n", to: "" },
  { name: "cut-not-for-room", gate: "back", what: "it is not cut off to have room for the next segment", file: E, from: "      this.trim(this.n);\n", to: "" },
  { name: "cut-and-written", gate: "full", what: "a segment that was cut is written again", file: E, from: "if ((this.scrap = this.files.get(this.n)!.rest) === 0) r = this.rolled();", to: "if ((this.scrap = this.files.get(this.n)!.rest) === 0) this.owed = false;" },
  { name: "cut-too-much", gate: "back", what: "the last frame of a segment is cut with what is behind it", file: E, from: "this.fs.cut(name, b.size); b.rest = 0;", to: "this.fs.cut(name, b.size - 1); b.rest = 0;" },
  { name: "cut-by-the-first-name", gate: "back", what: "a file whose first name something else has deleted keeps what is behind it, by its second one", file: E, from: "n > this.covered ? [segName(n), bodyName(n)] : [bodyName(n)]", to: "[n > this.covered ? segName(n) : bodyName(n)]" },
  { name: "gone-beside-the-reserve", gate: "back", what: "what makes up for a file that is gone finds no room, and the reserve is there", file: E, from: "if (this.cramped || gave) this.gives();", to: "if (this.cramped) this.gives();" },
  { name: "gone-is-for-room", gate: "back", what: "the steps that give room back wait for the room that it takes", file: E, from: "return this.missing.size ? \"later\" : this.lacks(", to: "return this.lacks(" },
  { name: "gone-and-no-reserve", gate: "back", what: "once it is made up for there is no reserve", file: E, from: "if (gave || (this.cramped && !this.sizes().spare)) this.reserve();", to: "if (this.cramped && !this.sizes().spare) this.reserve();" },
  { name: "gone-and-full", gate: "back", what: "nor where it found no room", file: E, from: "        if (gave) this.reserve();\n", to: "" },
  { name: "cut-refused-ends", gate: "back", what: "a file that another program has in its memory ends the run that would cut it", file: E, from: "if (codeOf(e) === undefined) throw e;\n      if (codeOf(e) !== \"ENOENT\") return;", to: "if (codeOf(e) === undefined || codeOf(e) === \"UNKNOWN\") throw e;\n      if (codeOf(e) !== \"ENOENT\") return;" },
  { name: "cut-failed-ends", gate: "back", what: "a cut that the disk fails ends the run", file: E, from: "if (codeOf(e) === undefined) throw e;\n      if (codeOf(e) !== \"ENOENT\") return;", to: "if (codeOf(e) === undefined || codeOf(e) === \"EIO\") throw e;\n      if (codeOf(e) !== \"ENOENT\") return;" },
  { name: "reserve-not-for-room", gate: "back", what: "a long frame that makes room is refused while the reserve is there, as a message is", file: E, from: "if (frame.length >= this.long && !this.small(x, t)) {", to: "if (frame.length >= this.long) {" },
  { name: "cut-refused-stays", gate: "back", what: "what could not be cut off is not tried again", file: E, from: "if (had) { for (const n of this.files.keys()) this.trim(n); if", to: "if (had) { if" },
  { name: "cut-unknown", gate: "back", what: "what is behind a file of bodies that an older run left is not looked for", file: E, from: "made(size, { rest: 1 })", to: "made(size)" },
  { name: "cut-by-no-start", gate: "back", what: "a start leaves what a killed run has left of a frame", file: E, from: "{ for (const n of files.keys()) this.trim(n, true); this.reserve(); }", to: "{ void 0; }" },
  { name: "start-of-the-past", gate: "fence", what: "a start that was held up deletes the bodies of the later run", file: E, from: "if (!last() || !this.named2(files, log.M, was, last)) return beaten(0);", to: "this.named2(files, log.M, was, () => true);" },
  { name: "cut-before-fenced", gate: "fence", what: "it cuts a file which the later run has read further", file: E, from: "const last = (): boolean => !this.fs.exists(segName(created + 1)) && this.fs", to: "const last = (): boolean => this.fs" },
  { name: "start-of-the-past-anew", gate: "fence", what: "it does not see the later run where that has written the files anew", file: E, from: " && this.fs.fstat(fd).nlink >= (this.twin ? 2 : 1);", to: ";" },
  { name: "start-listed-late", gate: "fence", what: "it lists the files after it has found itself to be the last run, and deletes the bodies of one that came between", file: E, from: "this.named2(files, log.M, was, last)", to: "this.named2(files, log.M, this.fs.list(), last)" },
  { name: "second-name-twice", gate: "fence", what: "two starts give a file of bodies its second name, and the later one ends by it", file: E, from: "if (now === undefined) continue;", to: "if (now === undefined) throw e;" },
  { name: "second-name-too-late", gate: "fence", what: "a start that was held up finds the first name gone, and ends by it", file: E, from: "if (codeOf(e) === undefined) throw e;\n        const now", to: "if (codeOf(e) === undefined || codeOf(e) === \"ENOENT\") throw e;\n        const now" },
  { name: "second-name-is-damage", gate: "fence", what: "and calls the store damaged, where a later run has written the files anew", file: E, from: "    if ((this.only.size > 0 || this.gone.size > 0) && !last()) return false;\n", to: "" },
  { name: "second-name-not-synced", gate: "fence", what: "a start deletes the first name of bodies whose second one another start gave a moment ago, and a loss of power takes that one", file: E, from: " || nums(names, SEG_RE).some((n) => n <= base && files.get(n)?.named)", to: "" },
  { name: "cut-longer", gate: "edges", what: "a cut makes a file longer that is shorter", file: "engine/fs.ts", from: "if (fs.fstatSync(fd).size > len) fs.ftruncateSync", to: "fs.ftruncateSync" },
  { name: "full-nothing-moved", gate: "back", what: "on a full disk a few short bodies hold a file", file: E, from: "if (this.cramped) { const r = this.cheapest(); if (r) return r; } else this.moving", to: "if (this.cramped) return \"done\"; else this.moving" },
  { name: "full-held-by-few", gate: "back", what: "such a file counts for nothing", file: E, from: "(!b.count || this.wins(b))", to: "!b.count" },
  { name: "full-compact-alone", gate: "back", what: "a compaction on a full disk does not see what can be written again after it", file: E, from: "    for (const b of files) { if (back > takes) break; more +=", to: "    for (const b of files.slice(0, 0)) { if (back > takes) break; more +=" },
  { name: "full-compact-no-room", gate: "back", what: "it is made although there is no room for what has to follow it", file: E, from: "if (more && !this.fits(first + more)) {", to: "if (more && !more) {" },
  { name: "full-snapshot-short", gate: "back", what: "what a snapshot would be shorter by counts for nothing", file: E, from: "log: Math.max(0, this.based - next) + all", to: "log: all" },
  { name: "full-last-stays", gate: "back", what: "the file that the last body has left waits for a frame, which the disk is too full for", file: E, from: "this.dead() > FRAME || all", to: "all" },
  { name: "full-last-after-move", gate: "back", what: "where there is no room to write the bodies of a file again, the ones that are of no use wait too", file: E, from: "    if (this.dead() <= FRAME) return next", to: "    if (next || this.dead() <= FRAME) return next" },
  { name: "full-not-asked", gate: "back", what: "bodies are written again with no room for all of them, and leave a part of a frame", file: E, from: "if (next && this.fits(this.takes(next[1]))) {", to: "if (next) {" },
  { name: "full-any-moved", gate: "edges", what: "bodies are written again that are more than what goes with them", file: E, from: ">= Math.max(SIZES.least, takes); }", to: ">= SIZES.least; }" },
  { name: "reserve-of-older-run", gate: "model", what: "the reserve of each run stays", file: E, from: "if (k < h) this.drop(`ROOM-${k}`);", to: "if (k < 0) this.drop(`ROOM-${k}`);" },
  // the components
  { name: "numbers-anew", gate: "parts", what: "each run numbers the components for itself", file: E, from: "had = s.parts ?? []; }", to: "had = []; }" },
  { name: "base-of-one", gate: "model", what: "a snapshot has the instances of each component as the first one's", file: E, from: "{ ...(of > 0 && { of }), state: D.state, records }", to: "{ state: D.state, records }" },
  { name: "base-no-programs", gate: "parts", what: "a snapshot forgets the programs of the other components", file: E, from: "...(n > 0 && this.by.get(n) && { program: this.by.get(n)! })", to: "" },
  { name: "seg-no-programs", gate: "parts", what: "a segment does not say which program of another component its run served", file: E, from: "...(n > 0 && this.its(name) && { program: this.its(name)! })", to: "" },
  { name: "damaged-wide-nobody", gate: "parts", what: "a damaged last frame of a log is of nobody", file: E, from: "else if (t.type !== FT.COMMIT && t.type !== FT.WIDE) notices.push(", to: "else if (t.type !== FT.COMMIT) notices.push(" },
  { name: "damaged-every-component", gate: "parts", what: "a damaged last frame stops the instance of its name in each component", file: E, from: "q.x !== \"\" && (q.of?.component ?? 0) === this.number(of)", to: "q.x !== \"\"" },
  { name: "damaged-log-unsaid", gate: "parts", what: "a damaged last frame says nothing of its logs", file: E, from: "logs: (t.of?.logs ?? []).map((i) => logs[i]!.name) });", to: "logs: [] });" },
  { name: "stop-of-one", gate: "parts", what: "the first component that stops writes the stop record", file: E, from: "      if ([...this.served.values()].includes(null)) return;\n", to: "" },
  { name: "joins-after-stop", gate: "parts", what: "a component begins in a run that has its stop record", file: E, from: "this.F === h && !this.over && (this.early", to: "this.F === h && (this.early" },
  // what a recovery holds a frame against
  { name: "replay-any-version", gate: "edges", what: "a recovery takes a frame on another version", file: E, from: "if ((b.x !== undefined && to.version(b.x) !== b.expect) || idx.moved(on)) throw", to: "if (idx.moved(on)) throw" },
  { name: "replay-any-count", gate: "edges", what: "a recovery takes a frame on another count of its log", file: E, from: "if ((b.x !== undefined && to.version(b.x) !== b.expect) || idx.moved(on)) throw", to: "if (b.x !== undefined && to.version(b.x) !== b.expect) throw" },
  { name: "replay-head", gate: "edges", what: "a frame whose head and body are of two instances", file: E, from: "if ((b.x ?? \"\") !== f.x || b.of !== f.of!.component) throw", to: "if (b.of !== f.of!.component) throw" },
  { name: "seal-not-on-record", gate: "crash", what: "a segment is sealed whose end is not on the disk", file: E, from: "try { this.fs.fdatasync(sfd); } finally { this.fs.close(sfd); }", to: "this.fs.close(sfd);" },
  { name: "sum-unchecked", gate: "edges", what: "a part whose sum is not that of its changes is taken", file: "memory.ts", from: "if (made.sum !== p.sum) throw", to: "if (!made) throw" },
  { name: "commit-of-another-generation", gate: "edges", what: "a commit whose records say another generation than it is answered ok, and no start reads the folder again", file: "memory.ts", from: "if (gen !== g) throw", to: "if (!gen) throw" },
  { name: "replay-generation", gate: "edges", what: "a frame of another generation than its segment", file: E, from: "if (b.g !== sg) throw damage(`${where}: a frame of generation", to: "if (b.g < 0) throw damage(`${where}: a frame of generation" },
  { name: "closing-each-segment", gate: "model", what: "a run that goes on in another segment tells of a closing", file: E, from: "if (b.nonce !== nonce) idx.clock.opens();", to: "idx.clock.opens();" },
  { name: "closing-lost-in-base", gate: "model", what: "a run that writes all anew before its first frame has no closing before it", file: E, from: "...(!this.idx.clock.fresh && { nonce: this.o.nonce }), clock,", to: "nonce: this.o.nonce, clock," },
  { name: "closing-not-on-disk", gate: "model", what: "a frame does not say that the store was closed while its run went on", file: E, from: "...(on?.clock && { clock: on.clock })", to: "...(on?.clock && { clock: { now: on.clock.now, next: on.clock.next } })" },
  { name: "clock-not-in-base", gate: "model", what: "a snapshot loses the clock and the closings", file: E, from: "if (log.base?.wide) idx.clock.load(log.base.wide.clock, log.base.wide.closings);", to: "" },
];

let tmpRoot: string | null = null; // made when it is needed first, removed at the end
const tmpDir = (name: string): string => { tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-engine-")); return path.join(tmpRoot, `${name}-${fs.readdirSync(tmpRoot).length}`); };
async function load(mu?: Mutation): Promise<Eng> {
  if (!mu) return await import("../src/runtime/store/engine/index.js");
  const dir = path.join(tmpDir(mu.name), "store");
  fs.cpSync(storeDir, dir, { recursive: true });
  fs.cpSync(path.join(storeDir, "..", "log"), path.join(dir, "..", "log"), { recursive: true });
  const f = path.join(dir, mu.file), src = fs.readFileSync(f, "utf8"), n = src.split(mu.from).length - 1;
  if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${mu.file}`);
  checkNames(mu.name, mu.file, src, src.replace(mu.from, () => mu.to));
  fs.writeFileSync(f, src.replace(mu.from, () => mu.to));
  return await import(pathToFileURL(path.join(dir, "engine", "index.ts")).href) as Eng;
}
class Fails {
  list: string[] = [];
  notes: string[] = [];
  ok(cond: boolean, what: string) { if (!cond && this.list.length < 5) this.list.push(what); return cond; }
}
const said = (fn: () => unknown): string => { try { return String(fn()); } catch (e) { return `throws ${(e as Error).message}`; } };
/** numbers below `n`, the same for one seed */
function numbers(seed: number): (n: number) => number { let s = seed >>> 0 || 1; return (n) => { s = (Math.imul(s, 48271) + 11) >>> 0; s ^= s >>> 15; return (s >>> 3) % n; }; }

// ---------------------------------------------------------------------------------------------------------------
// The engine beside the model

type Full = Store & Required<Pick<Store, "log" | "logs" | "body" | "change" | "times" | "view">>;
const logOf = (s: Full, name: string): LogOf<{ n: number }> => s.log(name) as LogOf<{ n: number }>;
/** all that a store has */
function stateOf(s: Full, comps = ["B"]): string {
  const of = (v: Store) => v.list().map((x) => { const D = v.read(x); return [x, D.state, [...D.records.keys()].sort().map((k) => [k, D.records.get(k)])]; });
  const log = (name: string) => {
    const l = logOf(s, name), bodies = (v: unknown): unknown => { const at = (v as { at?: Position } | null)?.at; return at?.length === 4 ? s.body(name, at) : null; };
    return [name, l.seen, l.c, l.sum, l.found(), l.kept, [...l.things()].map(({ t }) => plain([t, t.of === "record" || t.of === "kept" ? bodies(t.value) : null])).sort()];
  };
  return plain([of(s), ...comps.map((c) => of(s.view(c))), s.logs().map(log), s.times()]);
}
/** what a check of each log says, by itself and with each instance */
const checks = (s: Full): string[] => s.logs().flatMap((name) => [undefined, "B"].flatMap((of) => { const v = of ? s.view(of) : s; return [...v.list().flatMap((x) => R.checkLog(name, s.log(name), undefined, { ...v.read(x), x, ...(of && { of }) })), ...R.checkLog(name, s.log(name))]; }));
/** the segments that the bodies of the logs are in */
const places = (e: Real.Engine): Map<number, number> => { const out = new Map<number, number>(); for (const name of e.logs()) for (const { place, t } of logOf(e as Full, name).things()) if (place) out.set(place.n, (out.get(place.n) ?? 0) + Buffer.byteLength(plain(e.body(name, (t.value as { at: Position }).at)), "utf8")); return out; };
const bodyFiles = (f: Real.EngineFS): number[] => f.list().flatMap((n) => { const k = /^body-(\d+)\.viz$/.exec(n); return k ? [Number(k[1])] : []; }).sort((a, b) => a - b);

const specOf = (D: R.Snapshot, c: string, g: number, over: Partial<StepSpec>): StepSpec => ({ read: D, c, g, payload: { c }, step: "in", index: new Set(), acked: new Set(), firstOfRun: false, ...over });
const optionsOf = (nonce: string) => ({ nonce, store: "S", first: "A", program: { p: "a" }, parts: [{ name: "B", program: { p: "b" } }] });
/** a run on `f`, of the components A and B, fenced with the next generation */
function opened(E: Eng, f: Real.EngineFS, nonce: string): Real.Engine {
  const e = new E.Engine(f, optionsOf(nonce)), g = e.last() + 1;
  for (const s of [e, e.view("B")]) if (s.fence(g) !== "ok") throw new Error("a fence is fenced");
  return e;
}

/** An image that a crash left, as a recovery has it: its state; whether a file kept a part of its bytes; of how many damaged last frames the recovery says that they may have been answered, and what these are of; and how many it says were of nothing that
 *  was there */
interface Left { where: string; state: string; torn: boolean; damaged: number; of: string[]; empty: number }
type Lists = Record<string, Change[]>;
class Two {
  readonly ref = new R.MemoryStore({ id: "S" });
  e!: Real.Engine;
  g = 0; now = 1000; n = 0;
  /** the model's state, which every answer so far is in; and what crashes left since the last answer */
  state: string;
  left = new Map<string, Left>();
  images = 0; points = 0;
  /** the second name that something else has deleted */
  taken = 0;
  /** in how many of the images a damaged last frame was of nothing that was there before it */
  nothing = 0;
  /** what the operation under way is of, when it is one that commits (its logs: those that were there before it); and the state before the one that a run died in */
  private of: { x: string; of?: string; logs: string[] } | null = null;
  private lost: string | null = null;
  private readonly all: Real.Engine[] = [];
  constructor(readonly E: Eng, readonly f: Real.EngineFS, readonly fails: Fails, readonly name: string) { this.state = stateOf(this.ref as Full); }
  get emu(): Emu { return this.f as Emu; }

  open(): this {
    this.g++;
    for (const s of [this.ref, this.ref.view("B")]) s.fence(this.g);
    this.all.push((this.e = opened(this.E, this.f, `${this.name}${this.g}`)));
    // (of a run that died between an append and its sync: a crash may leave that frame or not, and the next start, which finds it, has it)
    this.settle(this.lost !== null, this.lost ?? undefined);
    this.lost = this.of = null;
    this.same("after a start");
    return this;
  }
  /** on a real folder, the files that the runs have open still */
  end(): void { for (const e of this.all) try { e.close(); } catch { /* it is closed */ } }
  /** the engine's state, with no crash meanwhile */
  shown(e = this.e): string { const { before } = this.emu; this.emu.before = undefined; try { return said(() => stateOf(e as unknown as Full)); } finally { this.emu.before = before; } }
  same(what: string): boolean {
    const is = this.shown();
    // (the number of a log is its place in the order in which they were made: the same after every frame, compaction and start, and of none that came later)
    const order = (s: unknown) => (s as { inOrder(): { name: string }[] }).inOrder().map((l) => l.name).join(), own = order((this.e as unknown as { idx: unknown }).idx);
    this.fails.ok(own === order(this.ref), `${this.name}, ${what}: the logs are ${own} in their order, and were made as ${order(this.ref)}`);
    return this.fails.ok(is === this.state, `${this.name}, ${what}: the engine has ${differ(is, this.state)}`) && this.fails.ok(!checks(this.e as unknown as Full).length, `${this.name}, ${what}: a check says ${checks(this.e as unknown as Full).join("; ").slice(0, 300)}`);
  }
  private do(of: NonNullable<Two["of"]>, go: (s: Full) => string): string {
    this.of = { ...of, logs: of.logs.filter((name) => this.ref.log(name)) };
    const r = said(() => go(this.e as unknown as Full)), was = this.state, died = r.startsWith("throws the process died");
    if (r === "ok" || died) { const own = said(() => go(this.ref as Full)); this.fails.ok(own === "ok", `${this.name}: the model says ${own}`); this.state = stateOf(this.ref as Full); }
    this.settle(r === "ok" || died, was);
    if (died) this.lost = was; else this.of = null;
    return r;
  }
  /** What the crashes left since the last answer is what was answered, or that and the frame under way, whole. Where that frame is damaged, the recovery names what it is of, of all that was there before it; and where that is nothing, as of one that makes
   *  a log, it says so, and stops nothing */
  private settle(ok: boolean, was = this.state): void {
    for (const { where, state, torn, damaged, of: its, empty } of this.left.values()) {
      this.fails.ok(state === was || (ok && state === this.state), `${this.name}, a crash ${where}: a recovery has ${differ(state, was)}`);
      const { of } = this, may = of && (of.x ? [`${of.of ?? "A"} ${of.x}`, ...of.logs] : of.logs);
      this.fails.ok(damaged + empty === 0 || (damaged + empty === 1 && torn && state === was && plain(its) === plain(may) && empty === (may?.length ? 0 : 1)), `${this.name}, a crash ${where}: a recovery finds ${damaged} damaged frames, of ${its.join()}, and ${empty} of nothing that was there, and the frame under way is of ${may?.join()}`);
      this.nothing += empty;
    }
    this.left.clear();
  }
  /** from now on, a crash before every file operation. `error`: the operations that fail, with their code */
  crashes(o: { dirBound: number; sectorBound: number; max: number }, goOn = 7, error?: (ev: { op: string; arg: string }) => string | undefined): void {
    this.emu.before = (ev) => {
      this.crash(`before ${ev.op} ${ev.arg}`, o, goOn);
      const code = error?.(ev);
      // (an append that is whole, and whose sync fails: nobody knows whether it is on the disk, as of a process that died there)
      if (code) throw Object.assign(new Error(`${ev.op === "fdatasync" ? "the process died: " : ""}${code}: ${ev.op} ${ev.arg}`), { code });
    };
  }
  private crash(when: string, o: { dirBound: number; sectorBound: number; max: number }, goOn: number): void {
    if (this.fails.list.length) return;
    this.points++;
    for (const { fs: img, torn } of this.emu.images(o)) {
      img.room = Infinity;
      const where = `${when} (image ${++this.images})`, its: Left = { where, torn, state: "", damaged: 0, of: [], empty: 0 }, named = bodyFiles(img);
      try {
        const e = opened(this.E, img, "img");
        its.state = stateOf(e as unknown as Full);
        const q = [e, e.view("B")].flatMap((s, i) => s.quarantined!().map(({ x }) => `${"AB"[i]} ${x}`));
        its.damaged = e.report.quarantined.length; its.empty = e.report.empty.length;
        its.of = [...q, ...e.doubted().map((d) => d.log)];
        const bad = checks(e as unknown as Full), used = [...places(e).keys()].sort((a, b) => a - b), there = bodyFiles(img);
        if (bad.length) its.state = `a check that says ${bad.join("; ")}`;
        if (used.some((n) => !named.includes(n) && n !== this.taken)) its.state = `bodies in ${used.join()}, and the disk had the second names ${named.join()} alone`;
        if (plain(there) !== plain(used)) its.state = `the second names ${there.join()}, and bodies in ${used.join()}`;
        if (this.images % goOn === 0) { const went = goesOn(this.E, e, its.state); if (went) its.state = went; }
      } catch (e) { its.state = `nothing: ${(e as Error).message}`; }
      const says = its.damaged + its.empty + its.of.length > 0;
      if (!this.left.has(its.state) || says) this.left.set(says ? where : its.state, its);
    }
  }
  calm(): void { this.emu.before = undefined; }

  clock(): R.Clock { const { shut } = this; this.shut = undefined; return { now: this.now, next: this.now + 60_000, ...(shut !== undefined && { shut }) }; }
  /** the clock is put on while the run goes on */
  jump(ms: number): void { this.shut = this.now + Math.min(ms, 60_000); this.now += ms; }
  private shut: number | undefined;
  /** a step of the instance `x` of a component, which does this to the logs. `wrong`: on another version, or by another generation */
  step(of: "A" | "B", x: string, lists: Lists, o: { wrong?: { v?: number; g?: number; seen?: number; its?: number }; del?: boolean } = {}): string {
    // (`its`: the generation in its records, when they say another one than the commit)
    const c = R.commitId(`${this.name}${this.g}`, ++this.n), at = (s: Full) => (of === "A" ? s : s.view("B")), D = at(this.ref as Full).read(x), v = D.state?.v ?? 0, g = this.g + (o.wrong?.g ?? 0), its = g + (o.wrong?.its ?? 0);
    const logs = Object.entries(lists).filter(([, l]) => l.length).map(([name, list]) => R.partOf(name, this.ref.log(name), list, { gen: its, c, by: { ...(of === "B" && { of: "B" }), x, v: v + 1 } }));
    const clock = this.ref.logs().length || logs.length ? { clock: this.clock() } : {}, T = R.prepare(specOf(D, c, its, { logs, ...clock, payload: { c, text: "p".repeat(this.n % 5 * 90) } }));
    if (o.wrong?.seen && T.logs) T.logs[0]!.seen += o.wrong.seen;
    return this.do({ x, ...(of === "B" && { of: "B" }), logs: logs.map((l) => l.part.log) }, (s) => at(s).commit(x, v + (o.wrong?.v ?? 0), g, T));
  }
  change(log: string, list: Change[], o: { seen?: number; g?: number } = {}): string {
    const c = R.commitId(`${this.name}${this.g}`, ++this.n), g = this.g + (o.g ?? 0), { part } = R.partOf(log, this.ref.log(log), list, { gen: g, c }), clock = this.clock();
    if (o.seen) part.seen += o.seen;
    return this.do({ x: "", logs: [log] }, (s) => s.change(g, { c, clock, log: part }) as CommitResult);
  }
  /** the clock alone is put on record */
  tick(): string { const c = R.commitId(`${this.name}${this.g}`, ++this.n), clock = this.clock(); return this.do({ x: "", logs: [] }, (s) => s.change(this.g, { c, clock }) as CommitResult); }
  /** an operation that is no commit: it changes nothing of the state */
  other(what: string, go: (e: Real.Engine) => string, want = "ok"): void {
    const r = said(() => go(this.e));
    this.settle(false);
    this.fails.ok(r === want, `${this.name}: ${what}: ${r}`);
    this.same(`after ${what}`);
  }
  compact(): void { this.other("a compaction", (e) => e.compact()); }
  /** the bodies written again, until nothing is left to do */
  tend(): void {
    this.other("the bodies written again", (e) => { let r = e.tend(); for (let k = 0; r === "more" && k < 500; k++) r = e.tend(); return r; }, "done");
  }
  /** What a host does once the disk is full (folder.ts, `grown`): each step that gives room back, the cheapest first, until none does, or none has the room that it takes. What it did */
  wins(): string {
    const did: string[] = [];
    for (let k = 0; k < 200; k++) {
      const { base, log, spare } = this.e.sizes(), what = !this.e.full ? undefined : spare && did.at(-1) !== "tend later" ? "tend" : log > Math.max(base, this.E.SIZES.least) ? "compact" : undefined;
      if (!what) break;
      const r = said(() => (what === "tend" ? this.e.tend() : this.e.compact()));
      did.push(`${what} ${r}`);
      if (r.startsWith("throws")) break;
      this.settle(false);
      // (what is counted, crashed or stopped are the operations of the steps, not of the reading here)
      const { before, after } = this.emu;
      this.emu.before = this.emu.after = undefined;
      const is = this.same(`after ${did.join()}`);
      Object.assign(this.emu, { before, after });
      if (!is || r === "fenced" || `${what} ${r}` === "compact later") break;
    }
    return did.join();
  }
  /** what must hold once that is done: no file of bodies is half empty or short, but for the open one */
  dense(): void {
    const own = Math.max(...this.f.list().map((n) => Number(/^log-(\d+)/.exec(n)?.[1] ?? 0))), used = places(this.e);
    for (const n of bodyFiles(this.f)) if (n !== own && used.has(n)) { const size = this.f.read(this.E.bodyName(n)).length; this.fails.ok(used.get(n)! * 2 >= size && size >= this.E.SIZES.portion, `${this.name}: the segment ${n} has ${size} bytes, and ${used.get(n)} are bodies that are alive`); }
  }
}
/** where two states part */
function differ(is: string, want: string): string {
  if (is.length < 300) return is;
  let i = 0;
  while (i < is.length && is[i] === want[i]) i++;
  return `"... ${is.slice(Math.max(0, i - 120), i + 120)}" and not "... ${want.slice(Math.max(0, i - 120), i + 120)}"`;
}
/** a store that a crash left is one that goes on: a frame more, all written anew, and read by the next run. What is wrong, if anything */
function goesOn(E: Eng, e: Real.Engine, was: string): string | null {
  const s = e as unknown as Full, name = s.logs()[0];
  if (name === undefined) return null;
  const now = s.times().least + 1, c = "on.1", part = R.partOf(name, s.log(name), [app('"new"', "one more", now)], { gen: e.generation(), c }).part, clock = { now, next: now };
  const fsys = (e as unknown as { fs: Emu }).fs;
  for (const go of [() => s.change(e.generation(), { c, clock, log: part }), () => e.compact(), () => { let r = e.tend(); while (r === "more") r = e.tend(); return r === "done" ? "ok" : r; }]) { const r = said(go); if (r !== "ok") return `a store that does not go on: ${r}`; }
  const then = stateOf(s);
  if (then === was) return "a frame that nobody sees";
  const next = opened(E, fsys, "next");
  return stateOf(next as unknown as Full) === then && !checks(next as unknown as Full).length ? null : "another state after the next start";
}

// ---------------------------------------------------------------------------------------------------------------
// changes

const at = (n: number): Position => [0, 0, 0, n], K1 = '"k1"', K2 = '"k2"';
const app = (key: string, body: Json, time: number): Change => ({ do: "append", key, size: R.sizeOf(key, body), time, body });
const LIMITS = { age: 1000, room: { bytes: 100_000, policy: "oldest" as const }, largest: 4000 };
const make = (id: string): Change => ({ do: "make", id, layouts: [{ pieces: 1, type: { Entry: "text" } }], limits: LIMITS });
const group = (id: string): GroupRecord => ({ name: `g-${id}`, id, component: "B", set: `set-${id}`, by: "key", tells: true, began: { place: "left", from: [0], gone: 0 }, floors: [0] });
const text = (n: number): Json => ({ text: "The t\u00e9xt of \"one\" \ud83d\udca1. ".repeat(1 + Math.floor(n / 24)).slice(0, n) });

/** changes that apply to a log as it is (`make`, when there is none) */
function some(l: LogOf<unknown> | undefined, rnd: (n: number) => number, now: number, n: number): Change[] {
  const out: Change[] = [], KEYS = [K1, K2, "7", '{"a":1}'], one = <T>(list: readonly T[]): T => list[rnd(list.length)]!, put = (c: Change) => { out.push(c); };
  if (!l) put(make(`id-${rnd(9999)}`));
  let recs = [...l?.pieces[0]!.records ?? []].map((e) => ({ at: e.at, size: e.size })), end = l?.pieces[0]!.end ?? 0, sets = l?.past.length ?? 0;
  const life = l?.life ?? 0, groups = [...l?.groups ?? []].map((g) => ({ id: g.id, floor: g.floors[0]!, kept: new Set([...g.rows].filter(([, r]) => r.kept).map(([k]) => k)) }));
  for (let i = 0; i < n; i++) {
    const g = groups.length ? one(groups) : undefined, r = recs.length ? recs[rnd(Math.min(4, recs.length))]! : undefined, what = rnd(22), key = one(KEYS);
    if (what < 8) { const body = one([null, "a", text(rnd(200)), text(rnd(2000))]), c = app(key, body, now); put(c); recs.push({ at: [life, 0, 0, end++], size: (c as { size: number }).size }); }
    else if (what < 13 && r) { put({ do: "leave", at: r.at, why: "room" }); recs = recs.filter((x) => x !== r); }
    else if (what < 15 && g) { const p: Position = [life, 0, 0, rnd(end + 1)]; put({ do: "row", group: g.id, key, ...(rnd(4) && { row: { ...(rnd(2) && { c: p }), ...(rnd(2) && { h: { at: p, by: one(["x", "y"]) } }) } }) }); }
    else if (what < 18 && g && r) { put({ do: "keep", group: g.id, key, at: r.at, size: r.size }); g.kept.add(key); }
    else if (what === 18 && g?.kept.size) { const k = [...g.kept][0]!; put({ do: "unkeep", group: g.id, key: k }); g.kept.delete(k); }
    else if (what === 19 && groups.length < 3) { const id = `${sets++}-${groups.length}-${rnd(1e6)}`; put({ do: "register", group: group(id) }); groups.push({ id, floor: 0, kept: new Set() }); }
    else if (what === 20 && g && !rnd(3)) { put({ do: "remove", group: g.id }); groups.splice(groups.indexOf(g), 1); sets++; }
    else if (what === 21) put({ do: "limits", limits: { ...LIMITS, age: rnd(99) } });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// gate model

function gateModel(E: Eng, f: Fails): void {
  Object.assign(E.SIZES, { portion: 1500, room: 4096 });
  let refused = 0, threw = 0, again = 0;
  for (let seed = 1; seed <= (quick ? 16 : 150) && !f.list.length; seed++) {
    if (!mine(seed)) continue;
    const rnd = numbers(seed * 7919), real = seed % 8 === 0;
    let dir = "";
    if (real) { dir = tmpDir("model"); fs.mkdirSync(dir); }
    const t = new Two(E, real ? new E.RealFS(dir) : new Emu(), f, `s${seed}-`).open();
    for (let n = 1; n <= (quick ? 70 : 140) && !f.list.length; n++) {
      const what = rnd(40), of = rnd(3) ? "A" : "B", x = rnd(2) ? "x" : "y", names = rnd(4) ? [rnd(2) ? "L" : "M"] : ["L", "M"];
      const lists = (): Lists => Object.fromEntries(names.map((name) => [name, some(t.ref.log(name) as LogOf<unknown> | undefined, rnd, t.now, 1 + rnd(5))]));
      if (rnd(12)) t.now += rnd(20); else t.jump(1 + rnd(9_000_000));
      if (what < 24) { const r = t.step(of, x, rnd(5) ? lists() : {}); f.ok(r === "ok", `${t.name}, operation ${n}: a step is refused: ${r}`); }
      else if (what < 29) { const r = t.change(names[0]!, lists()[names[0]!]!); f.ok(r === "ok", `${t.name}, operation ${n}: a change is refused: ${r}`); }
      else if (what < 32) {
        const its = lists(), r = [() => t.step(of, x, its, { wrong: { v: 1 } }), () => t.step(of, x, its, { wrong: Object.values(its).some((l) => l.length) ? { seen: 1 } : { v: 1 } }), () => t.change(names[0]!, lists()[names[0]!]!, { seen: 1 })][rnd(3)]!();
        f.ok(r === "conflict", `${t.name}, operation ${n}: a frame on another version, or another count, is ${r}`); refused++;
      } else if (what === 32) { const r = rnd(2) ? t.step(of, x, {}, { wrong: { g: -1 } }) : t.change("L", lists().L ?? [make("i")].filter(() => !t.ref.log("L")), { g: -1 }); f.ok(r === "fenced" || r === "conflict", `${t.name}, operation ${n}: a frame of another generation is ${r}`); }
      else if (what === 33 && t.ref.log("L")) { const L = t.ref.log("L")!; const part = R.partOf("L", L, [{ do: "limits", limits: LIMITS }], { gen: t.g, c: "bad" }).part, r = said(() => t.e.change(t.g, { c: "bad", clock: t.clock(), log: { ...part, changes: [{ do: "leave", at: at(99_999), why: "age" }] } })); f.ok(r.startsWith("throws"), `${t.name}, operation ${n}: a record that is not there leaves: ${r}`); threw++; }
      else if (what < 36) { t.compact(); if (rnd(3)) { t.tend(); t.dense(); again++; } }
      else if (what === 36) { let r = ""; for (let k = rnd(3); k >= 0 && r !== "done"; k--) r = said(() => t.e.tend()); f.ok(r === "more" || r === "done", `${t.name}, operation ${n}: ${r}`); }
      else if (what < 39) { if (rnd(2)) t.e.close(); t.open(); }
      t.same(`operation ${n}`);
    }
    if (!f.list.length) { t.open(); t.compact(); t.tend(); t.dense(); t.open(); f.ok(t.f.list().filter((n) => n.startsWith("ROOM-")).length === (t.ref.logs().length ? 1 : 0), `${t.name}: the reserve: ${t.f.list().join()}`); }
    t.end();
  }
  f.ok(spread !== null || (refused > 20 && threw > 5 && again > 20), `of each kind: ${refused} ${threw} ${again}`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate crash

/** the chain of gate `crash`, and of gate `form`. `die`: what makes the run die in the append of its next frame */
function story(t: Two, die: () => void): void {
  const must = (what: string, r: string) => { t.fails.ok(r === "ok", `${t.name}: ${what}: ${r}`); t.same(what); };
  t.open();
  must("a step on a store without a log", t.step("A", "x", {}));
  must("a log is made", t.change("L", [make("i-L"), { do: "register", group: group("g1") }]));
  must("another is made", t.change("M", [make("i-M")]));
  must("an append", t.step("A", "x", { L: [app(K1, "one", t.now)] }));
  must("a step on two logs", t.step("A", "y", { L: [app(K2, text(900), t.now), app(K1, text(40), t.now)], M: [app(K1, { m: 1 }, t.now)] }));
  must("a step of the other component", t.step("B", "x", { L: [{ do: "row", group: "g1", key: K1, row: { c: at(0) } }, { do: "leave", at: at(0), why: "age" }], M: [app('"k3"', "from B", t.now)] }));
  t.compact(); t.tend();
  // the store holds the place of a message that is being worked on, and the room is for a newer one
  must("a commit that pushes out a held message", t.step("A", "x", { L: [{ do: "keep", group: "g1", key: K2, at: at(1), size: R.sizeOf(K2, text(900)) }, { do: "row", group: "g1", key: K2, row: { h: { at: at(1), by: "x", again: t.now } } }, { do: "leave", at: at(1), why: "room" }, app(K2, text(700), t.now)] }));
  must("a step that leaves the logs alone", t.step("A", "x", {}));
  t.compact(); t.tend();
  must("the held one is done: the last reader of its body", t.step("B", "y", { L: [{ do: "unkeep", group: "g1", key: K2 }, { do: "row", group: "g1", key: K2, row: { c: at(1) } }] }));
  must("and everything that is in an older file leaves", t.change("L", [{ do: "leave", at: at(2), why: "age" }, { do: "leave", at: at(3), why: "age" }]));
  must("the next frame", t.step("A", "y", { L: [app(K1, text(600), t.now)] }));
  t.fails.ok(plain(bodyFiles(t.f)) === plain([...places(t.e).keys()].sort((a, b) => a - b)), `${t.name}: the files of bodies are ${bodyFiles(t.f).join()}, and bodies are in ${[...places(t.e).keys()].join()}`);
  die();
  t.fails.ok(t.step("A", "x", { L: [app(K1, text(300), t.now)] }).startsWith("throws the process died"), `${t.name}: the run goes on`);
  t.open();
  must("the next run goes on", t.step("B", "x", { L: [app(K2, "of run 2", t.now)], M: [{ do: "leave", at: at(0), why: "age" }] }));
  t.compact(); t.tend();
  must("limits", t.change("M", [{ do: "limits", limits: { ...LIMITS, age: 5 } }]));
  must("a group goes", t.change("L", [{ do: "keep", group: "g1", key: K1, at: at(4), size: R.sizeOf(K1, text(600)) }, { do: "leave", at: at(4), why: "room" }]));
  must("with the body that it kept", t.change("L", [{ do: "remove", group: "g1" }]));
  must("the last frame", t.step("A", "x", {}));
  for (const s of [t.e, t.e.view("B")]) s.stop(t.g, { reason: "done" });
  t.e.close();
}
/** makes the run on `emu` die once it has appended its next frame, and before the sync */
const dies = (emu: Emu) => () => { emu.after = (ev) => { if (ev.op === "append") { emu.after = undefined; throw new Error("the process died"); } }; };

function gateCrash(E: Eng, f: Fails): void {
  Object.assign(E.SIZES, { portion: 1200, room: 2048 });
  const t = new Two(E, new Emu(), f, "c");
  t.crashes(quick ? { dirBound: 3, sectorBound: 2, max: 7 } : { dirBound: 5, sectorBound: 4, max: 60 }, quick ? 7 : 3);
  story(t, dies(t.emu));
  f.ok((t.points > 250 && t.nothing > 1) || f.list.length > 0, `${t.points} crash points, and ${t.nothing} damaged frames that were of nothing that was there`);
  // a compaction is killed before it deletes the first name of the segment that it covers, and something else deletes the second one: the start makes it again, and has to have it on the disk before the first one goes
  const u = prepared(E, f, "a second name is made again, "), gone = E.bodyName(2);
  u.emu.before = (ev) => { if (ev.op === "unlink" && ev.arg === E.segName(2)) throw new Error("killed"); };
  f.ok(said(() => u.e.compact()) === "throws killed", `${u.name}the compaction is not killed`);
  u.calm(); u.emu.syncDir(); u.emu.unlink(gone); u.emu.syncDir(); u.taken = 2;
  u.crashes({ dirBound: 5, sectorBound: 2, max: 60 }, 7); u.open(); u.calm();
  f.ok(u.emu.list().includes(gone) && !u.emu.list().includes(E.segName(2)), `${u.name}the files are ${u.emu.list().join()}`);
  // something else deletes the second name while the run serves: a compaction makes it again, and has to have it on the disk before the first one goes
  const v = prepared(E, f, "a second name goes while the run serves, ").open();
  v.emu.unlink(gone); v.emu.syncDir(); v.taken = 2;
  v.crashes({ dirBound: 6, sectorBound: 2, max: 60 }, 7); v.compact(); v.calm();
  f.ok(v.emu.list().includes(gone) && !v.emu.list().includes(E.segName(2)), `${v.name}the files are ${v.emu.list().join()}`);
  f.notes.push(`${t.points + u.points + v.points} crash points, ${t.images + u.images + v.images} images recovered; in ${t.nothing} of them a damaged frame was of nothing that was there`);
}

// ---------------------------------------------------------------------------------------------------------------

// gate full

const err = (code: string) => Object.assign(new Error(code), { code });
/** the files, and how long each is */
const sizes = (f: Real.EngineFS): string => f.list().map((n) => `${n} ${f.read(n).length}`).join(", ");
/** a store with two logs, some records in an older file and some in the open one */
function prepared(E: Eng, f: Fails, name: string): Two {
  const t = new Two(E, new Emu(), f, name).open(), must = (r: string) => { f.ok(r === "ok", `${name}: it is prepared: ${r}`); };
  must(t.change("L", [make("i-L"), { do: "register", group: group("g1") }]));
  must(t.step("B", "x", { L: [app(K1, text(300), t.now), app(K2, text(200), t.now)] }));
  t.compact();
  must(t.step("A", "x", { L: [app(K1, text(250), t.now)] }));
  return t;
}
function gateFull(E: Eng, f: Fails): void {
  Object.assign(E.SIZES, { portion: 1200, room: 4096 });
  const next = (t: Two) => t.step("A", "x", { L: [app(K1, text(900), t.now)] }), leave = (t: Two, n: number) => t.change("L", [{ do: "leave", at: at(n), why: "age" }]);
  const bounds = quick ? { dirBound: 2, sectorBound: 2, max: 5 } : { dirBound: 4, sectorBound: 3, max: 24 };
  const long = (() => { const t = prepared(E, f, "long"), was = t.emu.used(); next(t); return t.emu.used() - was; })();
  let points = 0, images = 0;
  /** once there is room again, everything goes on, and the next run reads what was answered */
  const goes = (t: Two, every = !quick) => {
    if (!every) t.calm();
    t.emu.room = Infinity;
    f.ok(next(t) === "ok", `${t.name}: there is room again`);
    f.ok(t.f.list().some((n) => n === `ROOM-${t.g}` || /^tmp-.*-ROOM/.test(n)), `${t.name}: and a reserve`);
    t.compact(); t.tend(); t.open();
    f.ok(next(t) === "ok", `${t.name}: and the next run goes on`);
    t.calm(); t.same("at the end");
    points += t.points; images += t.images;
  };
  const cuts = [0, 1, 4, 13, 40, 99, 101, 300, 512, 700, 2000, long - 44, long - 1].filter((_, i) => !quick || i % 2 === 1 || i === 0).filter((_, i) => mine(i));
  for (const cut of cuts) for (const eaten of [false, true]) {
    if (f.list.length) return;
    const t = prepared(E, f, `full at ${cut}${eaten ? ", and the reserve is taken by another program" : ""}, `);
    t.emu.room = t.emu.used() + cut;
    if (eaten) t.emu.after = (ev) => { if (ev.op === "unlink" && ev.arg.startsWith("ROOM-")) { t.emu.room = t.emu.used(); t.emu.after = undefined; } };
    t.crashes(bounds, 9);
    const r = next(t);
    if (eaten) {
      // (no room for the next file either: nothing is written, not even what makes room, and nothing that was answered is changed, until there is some; or until the run is killed so. What is there of the frame is cut off, and where it was more than
      // that file takes, there is room for it: then no more than for some of what makes room)
      const was = sizes(t.f), some = t.f.list().includes(E.segName(3)); f.ok(some === cut > 250, `${t.name}the next file is ${some ? "" : "not "}there: ${was}`);
      const got = [next(t), leave(t, 0), t.tick(), t.step("B", "y", {}), said(() => t.e.compact()), said(() => t.e.current())].join();
      f.ok(r === "full" && t.e.failure === null && (some ? got.startsWith("full,") && got.endsWith(",later,true") : got === "full,full,full,full,later,true" && sizes(t.f) === was), `${t.name}no room for the next file either: ${r}, then ${got}; ${was}; ${sizes(t.f)}`);
      t.same("with no room at all");
      // (there is room again before any commit comes: the run stops by itself, and its word of where the log ended is right, or it is killed)
      if (cut % 3 === 1) { t.emu.room = Infinity; if (cut % 2) { t.e.stop(t.g, "over"); t.e.stop(t.g, "over", "B"); t.e.close(); } t.open(); } else if (cut % 3 === 2) { t.emu.room = t.emu.used() + 1500; f.ok(leave(t, t.ref.log("L")!.pieces[0]!.start) === "ok", `${t.name}with a little room what makes more is done`); }
      goes(t);
      continue;
    }
    f.ok(r === "full" && t.e.failure === null, `${t.name}it is ${r}`);
    const was = sizes(t.f);
    // (what is there of the frame has been cut off. Where that is more than the next file takes there is room for the reserve, and the disk is full for a frame as long as that one alone, of which nothing is written now)
    if (t.emu.room - t.emu.used() >= E.SIZES.room) {
      const fits = t.emu.room - t.emu.used() > E.SIZES.room + 1500, got = [next(t), t.step("B", "y", {}), next(t)].join();
      // (the next one is as long but for a few bytes: where all but a few found room it may fit)
      f.ok((cut > 2500 && got.startsWith("ok,")) || got === `full,${fits ? "ok" : "full"},full` && (!fits || (t.f.list().filter((n) => n.startsWith("log-")).join() === "log-000002.viz,log-000003.viz")), `${t.name}once the part is cut off a short one goes on: ${got}; ${sizes(t.f)}`);
      t.same("when it is full for a long one"); goes(t, !quick);
      continue;
    }
    // (but for what is tried, and is not there afterwards)
    f.ok([next(t), t.step("B", "y", {}), t.change("L", [app(K1, null, t.now)])].join() === "full,full,full" && sizes(t.f) === was, `${t.name}while it is, nothing is written: ${was}; ${sizes(t.f)}`);
    f.ok(t.tick() === "ok" && t.change("M", [make("i-M"), { do: "register", group: group("g2") }]) === "ok" && t.change("M", [{ do: "remove", group: "g2" }]) === "ok", `${t.name}the time goes on, and what is no step and brings no body is done`);
    f.ok(leave(t, 0) === "ok" && t.step("B", "x", { L: [{ do: "row", group: "g1", key: K2, row: { c: at(1) } }, { do: "leave", at: at(1), why: "room" }] }) === "ok" && next(t) === "full", `${t.name}what makes room is done`);
    f.ok(["ok", "later"].includes(said(() => t.e.compact())), `${t.name}a compaction`);
    t.same("while it is full"); goes(t, !quick || cut === 99);
  }
  // each operation after the append that found no room fails in its turn
  for (const code of ["ENOSPC", "EIO"]) for (let k = 0, all = false; !all && !f.list.length; k++) {
    if (!mine(k)) continue;
    const t = prepared(E, f, `full, and then ${code} at operation ${k}, `);
    let n = -1;
    t.emu.room = t.emu.used() + 333;
    t.emu.after = undefined;
    const append = t.emu.append.bind(t.emu);
    t.emu.append = (fd, data) => { try { append(fd, data); } catch (e) { n = 0; throw e; } };
    t.crashes(bounds, 9, () => (n >= 0 && n++ === k ? code : undefined));
    const r = next(t);
    all = n <= k;
    f.ok(all ? r === "full" : r === "full" || (r.startsWith(`throws ${code}`) && next(t).startsWith("throws the engine stopped")), `${t.name}it is ${r}`);
    n = -1;
    t.emu.room = Infinity;
    if (r !== "full") t.open();
    goes(t);
    if (all) f.ok(k > 8, `${code}: ${k} operations follow`);
  }
  // All of the frame is there, and the disk says that it had no room. With the next file it is void, as a part of it is. Without one nobody knows what a start would find, so the run ends
  for (const room of [true, false]) {
    const t = prepared(E, f, `the whole frame, and then no room${room ? "" : ", for the next file either"}, `), append = t.emu.append.bind(t.emu);
    t.emu.append = (fd, data) => { append(fd, data); t.emu.append = append; if (!room) t.emu.after = (ev) => { if (ev.op === "unlink" && ev.arg.startsWith("ROOM-")) { t.emu.room = t.emu.used(); t.emu.after = undefined; } }; throw err("ENOSPC"); };
    const r = next(t);
    f.ok(room ? r === "full" && t.e.failure === null : r.startsWith("throws ENOSPC") && t.e.failure !== null, `${t.name}it is ${r}`);
    t.emu.room = Infinity;
    // (then the next start has the frame: the one who sent it was told nothing)
    if (!room) { const e = opened(E, t.f, "w"); f.ok(e.log("L")!.pieces[0]!.records.count === 4, `${t.name}the frame is not there`); continue; }
    goes(t);
  }
  // Another program has the reserve open: its name stays, or it is not deleted at all, and its room is not free. That is no reason to end, and no reason to be full once there is room
  for (const held of ["EBUSY", "EPERM"]) {
    const t = prepared(E, f, `the reserve is open in another program, ${held}, `), name = `ROOM-${t.g}`, { emu } = t, unlink = emu.unlink.bind(emu), create = emu.create.bind(emu);
    emu.unlink = (n) => { if (n !== name) unlink(n); else if (held === "EBUSY") throw err(held); };
    emu.create = (n, b) => { if (n === name && emu.list().includes(n)) throw err(held === "EBUSY" ? "EEXIST" : held); create(n, b); };
    emu.room = emu.used() + 333;
    const got = [next(t), leave(t, 0), next(t)].join();
    f.ok(got === "full,full,full" && t.e.failure === null && emu.list().includes(name), `${t.name}it is ${got}: ${sizes(t.f)}`);
    emu.room = Infinity;
    f.ok(next(t) === "ok" && !t.e.full && emu.list().some((n) => /^tmp-.*-ROOM/.test(n)), `${t.name}there is room again, and the reserve has another name: ${sizes(t.f)}`);
    emu.unlink = unlink; emu.create = create;
    if (held === "EPERM") unlink(name);
    t.compact(); f.ok(!emu.list().includes(name), `${t.name}it is deleted once nobody has it open: ${sizes(t.f)}`);
    goes(t);
    f.ok(!t.f.list().some((n) => /^tmp-.*-ROOM/.test(n)), `${t.name}and the other one at the next start: ${sizes(t.f)}`);
  }
  // no room for the second name: nothing was written, and the segment stays
  if (spread && spread[0] !== 1) { f.notes.push(`${points} crash points, ${images} images recovered`); return; }
  for (const code of ["ENOSPC", "EMFILE"]) {
    const t = prepared(E, f, `no second name, ${code}, `);
    t.open();
    const was = sizes(t.f);
    let once = true;
    t.crashes(bounds, 9, (ev) => (once && ev.op === "link" && ev.arg.includes("body-") ? (once = false, code) : undefined));
    f.ok(next(t) === "full" && !once && sizes(t.f) === was, `${t.name}it is not full, or ${was} are ${sizes(t.f)}`);
    goes(t);
  }
  // a start on a disk that has room for its own file, and not for the reserve
  const t = prepared(E, f, "a start on a full disk, ");
  t.e.close(); t.open(); t.e.close(); // (a reserve that a run left would be room)
  t.emu.room = t.emu.used() + 1500;
  t.crashes(bounds, 9);
  t.open();
  // (and the first thing that a run writes is the time: without it nothing leaves by age)
  { const got = [t.tick(), t.change("L", [app(K1, null, t.now)]), next(t), t.tick(), leave(t, 0)]; f.ok(!t.f.list().includes(`ROOM-${t.g}`) && got.join() === "ok,full,full,ok,ok", `${t.name}it serves what makes room alone: ${got.join()}, ${sizes(t.f)}`); }
  goes(t);
  // and one that has not even room for that: it is full, and then it is not
  const z = prepared(E, f, "a start on a disk with no room at all, ");
  z.e.close(); z.emu.after = (ev) => { if (ev.op === "create" && ev.arg.includes("log-")) z.emu.room = z.emu.used() + 200; }; z.open(); z.emu.after = undefined;
  { const got = [z.tick(), leave(z, 0), next(z)].join(); f.ok(got === "full,full,full" && z.e.failure === null, `${z.name}it is ${got}, ${sizes(z.f)}`); }
  goes(z);
  // what the sync of a frame says is another matter: whether it is on the disk is not known, and the run ends
  const s = prepared(E, f, "a sync that fails, ");
  let armed = true;
  s.crashes(bounds, 9, (ev) => (armed && ev.op === "fdatasync" ? (armed = false, "ENOSPC") : undefined));
  f.ok(next(s).startsWith("throws the process died") && s.e.failure !== null, `${s.name}the run goes on`);
  s.open(); goes(s);
  // And a store without a log is as it was, also for a component that is not the first: the run ends, and nothing else is tried, not even where there is room again a moment later
  for (const c of ["A", "B"]) {
    const emu = new Emu(), e = new E.Engine(emu, optionsOf("p")), v = e.view(c);
    for (const s of [e, e.view("B")]) s.fence(1);
    const T = R.prepare(specOf(v.read("x"), "p.1", 1, {}));
    emu.append = () => { throw Object.assign(new Error("ENOSPC: the log"), { code: "ENOSPC" }); };
    const r = said(() => v.commit("x", 0, 1, T));
    f.ok(r.startsWith("throws ENOSPC") && e.failure !== null && emu.list().join() === "log-000001.viz", `a store without a log, ${c}: a full disk ends the run: ${r}, ${sizes(emu)}`);
  }
  f.notes.push(`${points} crash points, ${images} images recovered; a frame of ${long} bytes`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate back

/** A store whose disk is full, with something in it that could be given back; `free`: the bytes that the disk has then; `won`: the least that has to be given back; `did`: by what */
interface Held { what: string; make: (t: Two) => void; free: number; won: number; did: RegExp }
function gateBack(E: Eng, f: Fails): void {
  const bounds = quick ? { dirBound: 2, sectorBound: 2, max: 5 } : { dirBound: 3, sectorBound: 3, max: 16 }, ROOM = 8192;
  const must = (t: Two, what: string, r: string, want = "ok") => { f.ok(r === want, `${t.name}${what}: ${r}`); };
  const end = (t: Two): number => t.ref.log("L")!.pieces[0]!.end;
  /** messages of so many bytes, each in a step: the offset of the first */
  const put = (t: Two, ...bytes: number[]): number => { const from = end(t); for (const n of bytes) must(t, "a message", t.step("A", "x", { L: [app(K1, text(n), t.now)] })); return from; };
  const go = (t: Two, from: number, to = end(t)): void => { must(t, "they leave", t.change("L", Array.from({ length: to - from }, (_, k) => ({ do: "leave" as const, at: at(from + k), why: "age" as const })))); };
  /** the same in a file of bodies alone, which the snapshot covers */
  const covered = (t: Two, ...bytes: number[]): number => { const from = put(t, ...bytes); t.compact(); return from; };
  const cases: Held[] = [
    { what: "a log of which nothing is needed", make: (t) => { go(t, 0); go(t, put(t, 900, 900, 900, 900)); }, free: 6500, won: 9000, did: /^compact ok(,tend more)*(,tend done)?$/ },
    { what: "a short body in a file with much that is dead", make: (t) => { go(t, 0); const from = put(t, 20, 900, 900, 900, 900, 900); go(t, from + 1); }, free: 7500, won: 9000, did: /^compact ok,tend more,tend more(,tend done)?$/ },
    { what: "a file of bodies of which most have left", make: (t) => { go(t, 0); const from = covered(t, 300, 900, 900, 900, 900, 900); go(t, from + 1); }, free: 2600, won: 15000, did: /^tend more,tend more$/ },
    { what: "two such files", make: (t) => { go(t, 0); const a = covered(t, 300, 900, 900, 900, 900, 900), b = covered(t, 900, 900, 900, 900, 900, 900, 900); go(t, a + 1, a + 6); go(t, b + 1); }, free: 2900, won: 30000, did: /^tend more,tend more,tend more$/ },
    { what: "two such files, and room for the one: once it is gone there is the reserve", make: (t) => { go(t, 0); const a = covered(t, 300, 900, 900, 900, 900, 900), b = covered(t, 900, 900, 900, 900, 900, 900, 900); go(t, a + 1, a + 6); go(t, b + 1); }, free: 2400, won: 18000, did: /^tend more,tend more$/ },
    { what: "a group of many readers that has gone", make: (t) => { go(t, 0); must(t, "messages that stay", t.change("L", Array.from({ length: 10 }, () => app(K1, text(100), t.now)))); must(t, "rows", t.change("L", Array.from({ length: 60 }, (_, k) => ({ do: "row" as const, group: "g1", key: `"reader ${k}"`, row: { c: at(0) } })))); t.compact(); t.tend(); must(t, "it goes", t.change("L", [{ do: "remove", group: "g1" }])); }, free: 7800, won: 2500, did: /^compact ok(,tend done)?$/ },
    { what: "a file of bodies that the last one has just left", make: (t) => { go(t, 0); const from = covered(t, 900, 900, 900); go(t, from); }, free: 1500, won: 8000, did: /^tend more$/ },
  ];
  let points = 0, images = 0, done = 0;
  const ready = (c: Held, name: string): Two => {
    Object.assign(E.SIZES, { portion: 1200, room: ROOM, least: 300 });
    const t = prepared(E, f, `${c.what}, ${name}`);
    c.make(t);
    t.emu.room = t.emu.used() + 10; must(t, "a message on the full disk", t.step("A", "x", { L: [app(K1, text(900), t.now)] }), "full");
    t.emu.room = t.emu.used() + c.free;
    return t;
  };
  /** the next run on the disk as it is, with so much room at the least once it has made its own first file (what a start takes is another gate's) */
  const onIt = (t: Two, free: number): void => {
    const { emu } = t, { room } = emu;
    emu.room = Infinity; emu.after = (ev) => { if (ev.op === "create" && ev.arg.includes("log-")) { emu.room = Math.max(room, emu.used() + free); emu.after = undefined; } };
    t.open(); emu.after = undefined;
  };
  const goes = (t: Two): void => { t.calm(); t.emu.room = Infinity; put(t, 900); t.open(); put(t, 900); points += t.points; images += t.images; };
  for (const [i, c] of cases.entries()) if (mine(i)) {
    const t = ready(c, ""), was = t.emu.used(), { calls } = counted(t.emu);
    t.crashes(bounds, 7);
    const did = t.wins();
    t.calm(); done++;
    const won = was - (t.emu.used() - (t.e.full ? 0 : ROOM));
    f.ok(c.did.test(did) && won >= c.won && !t.e.full, `${t.name}${did} give back ${won} bytes, and the disk is ${t.e.full ? "" : "not "}full: ${sizes(t.f)}`);
    must(t, "and a message is taken", t.step("A", "x", { L: [app(K1, text(200), t.now)] }));
    const all = calls();
    goes(t);
    if (f.list.length) return;
    // a run that is killed there, and the next one on the disk as it is: what it finds it gives back too
    for (let k = 0; k < all; k += quick ? 5 : 1) {
      const u = ready(c, `killed at operation ${k}, `);
      let n = 0;
      u.emu.before = () => { if (n++ === k) throw new Error("killed"); };
      u.wins(); u.calm();
      onIt(u, c.free);
      u.wins();
      f.ok(!u.e.full, `${u.name}the next run is full still: ${sizes(u.f)}`);
      goes(u);
      if (f.list.length) return;
    }
    // each operation fails in its turn: what it was for is not done, or the run ends, and everything is there
    for (const code of ["ENOSPC", "EIO", "EBUSY"]) for (let k = 0, n = 0; n >= k && !f.list.length; k += quick ? 3 : 1) {
      const u = ready(c, `${code} at operation ${k}, `);
      n = 0;
      u.emu.before = (ev) => { if (!["close", "list", "exists", "fstat"].includes(ev.op) && n++ === k) throw err(code); };
      const r = u.wins();
      u.calm(); n--;
      if (/throws/.test(r) || u.e.failure) onIt(u, c.free);
      u.wins();
      u.same("once one operation has failed");
      goes(u);
    }
  }
  f.notes.push(`${done} cases, ${points} crash points, ${images} images recovered`);
  // room for a snapshot, and not for the body that has to be written again after it: nothing is written, since the one without the other gives nothing back
  if (!f.list.length && mine(0)) {
    const c = cases[1]!, t = ready(c, "with no room for that body, "), was = sizes(t.f);
    t.emu.room = t.emu.used() + 2000; t.wins();
    // (what the snapshot takes with the next file, and a little)
    const free = t.e.lack + 200;
    t.e.lack = 0; t.emu.room = t.emu.used() + free;
    const did = t.wins();
    f.ok(did === "compact later" && sizes(t.f) === was && t.e.lack > free, `${t.name}${did}, and it lacks ${t.e.lack} of ${free} bytes: ${was}; ${sizes(t.f)}`);
  }
  if (!f.list.length) rests(E, f, bounds);
  // a long message found no room beside the reserve, and then many records leave by one frame that finds none there either: the reserve is for that one, so the next try of it has it
  if (!f.list.length && mine(1)) {
    Object.assign(E.SIZES, { portion: 1000, room: 12_000, least: 300 });
    const t = prepared(E, f, "the reserve is for what makes room, "), { emu } = t;
    f.ok(t.change("L", Array.from({ length: 120 }, () => app(K1, text(60), t.now))) === "ok", `${t.name}120 messages`);
    const many = [...t.ref.log("L")!.pieces[0]!.records.from(0)].map((r) => r.at).slice(-120), leave = () => t.change("L", many.map((at) => ({ do: "leave" as const, at, why: "age" as const })));
    emu.room = emu.used() + 3500;
    const did = [t.step("A", "x", { L: [app(K1, text(7000), t.now)] })]; t.wins();
    did.push(t.step("A", "x", { L: [app(K1, text(20), t.now)] }), String(t.e.full), leave()); t.wins(); did.push(leave()); t.wins();
    f.ok(did.join() === "full,ok,false,full,ok" && !t.e.full, `${t.name}a long message, a short one, whether it is full, and twice the frame: ${did.join()}, and ${emu.room - emu.used()} bytes are free: ${sizes(t.f)}`);
  }
  // and for the bodies of a file that are written again so that it goes: the disk is full beside the reserve for a long message, and there is no room for them but the reserve (a compaction would do it too, for more)
  if (!f.list.length && mine(2)) {
    Object.assign(E.SIZES, { portion: 1000, room: 12_000, least: 300 });
    const t = prepared(E, f, "the reserve is for bodies that are written again, "), { emu } = t, first = t.ref.log("L")!.pieces[0]!, to = first.start + first.records.count, long = () => t.step("A", "x", { L: [app(K1, text(7000), t.now)] });
    f.ok(t.change("L", [...Array.from({ length: 8 }, () => app(K1, text(300), t.now)), app(K1, text(9000), t.now)]) === "ok", `${t.name}eight short messages and a long one`);
    t.compact(); t.tend();
    const name = E.bodyName(Math.max(...[...places(t.e)].filter(([, n]) => n > 9000).map(([k]) => k)));
    emu.room = emu.used() + 2500;
    const did = [long()]; t.wins(); did.push(t.step("A", "x", { L: [app(K1, text(20), t.now)] }), t.change("L", [{ do: "leave", at: at(to + 8), why: "age" }]), long());
    const had = emu.list().filter((n) => n.startsWith("ROOM-")).length, free = emu.room - emu.used(), { lack } = t.e;
    did.push(t.wins());
    f.ok(did.slice(0, 4).join() === "full,ok,ok,full" && had === 1 && free < 1024 + 8 * 300 && lack === 0 && !/compact|later/.test(did[4]!) && !emu.list().includes(name) && !t.e.full, `${t.name}${did.join()}, ${had} reserve and ${free} bytes free before, and ${name}: ${sizes(t.f)}`);
  }
  if (!f.list.length) walk(E, f);
}
/** Random frames on a disk that is full again and again, as a host takes them: once it is, each step that gives room back is made until none does. Then there is the reserve, or a step found no room for itself, or there is nothing of use to nobody that is worth one:
 *  no file is longer than what is alive in it, or what it takes to write that again, and no rest of a torn frame is left. What was answered is there, with and without a restart */
function walk(E: Eng, f: Fails): void {
  let fulls = 0, taken = 0, lacked = 0, none = 0, points = 0, images = 0;
  const ROOM = 6000;
  for (let seed = 1; seed <= (quick ? 14 : 160) && !f.list.length; seed++) {
    if (!mine(seed)) continue;
    Object.assign(E.SIZES, { portion: 1500, room: ROOM, least: 300 });
    const rnd = numbers(seed * 6007), emu = new Emu(), t = new Two(E, emu, f, `a full disk ${seed}-`).open();
    t.change("L", [make("i-L"), { do: "register", group: group("g1") }]);
    // (in some, a crash before one operation in so many, by numbers of its own, on a disk that has all that was before the frame)
    const crashes = seed % 7 === 0;
    if (crashes) { t.crashes({ dirBound: 2, sectorBound: 2, max: 3 }); const { before } = emu, some = numbers(seed); emu.before = (ev) => { if (some(5) === 0) before!(ev); }; }
    const cut = emu.cut.bind(emu);
    for (let n = 1; n <= (quick ? 60 : 130) && !f.list.length; n++) {
      if (crashes) emu.flush();
      // (a file is open in another program for a while)
      emu.cut = rnd(3) ? cut : () => { throw err("EBUSY"); };
      // (somebody else writes on the disk, and deletes; a start has the room of its first records)
      if (rnd(3) === 0) emu.room = emu.used() + rnd([800, 3000, 9000, 40_000][rnd(4)]!);
      if (rnd(12) === 0) { const { room } = emu; emu.room = Infinity; emu.after = (ev) => { if (ev.op === "create" && ev.arg.includes("log-")) { emu.room = Math.max(room, emu.used() + 1500); emu.after = undefined; } }; if (rnd(2)) t.e.close(); t.open(); emu.after = undefined; }
      else {
        const lists = (): Lists => ({ L: some(t.ref.log("L") as LogOf<unknown>, rnd, t.now, 1 + rnd(6)) }), r = rnd(5) ? t.step(rnd(2) ? "A" : "B", "x", rnd(9) ? lists() : { L: [app(K1, text(crashes ? 3000 : 6000 + rnd(9000)), t.now)] }) : t.change("L", lists().L!);
        t.now += rnd(20);
        if (!f.ok(r === "ok" || r === "full", `${t.name}, operation ${n}: ${r}`)) break;
        if (r === "full") fulls++; else if (t.e.full) taken++;
      }
      emu.cut = cut;
      if (!t.same(`operation ${n}`) || !t.e.full) continue;
      const was = emu.used(), did = t.wins();
      if (!f.ok(!/throws|fenced/.test(did), `${t.name}, operation ${n}: ${did}`)) break;
      if (!t.e.full) continue;
      const { lack } = t.e;
      t.e.lack = 0;
      const alive = places(t.e), many = new Map<number, number>(), own = Math.max(...t.f.list().map((x) => Number(/^log-(\d+)/.exec(x)?.[1] ?? 0))), base = Math.max(0, ...t.f.list().map((x) => Number(/^BASE-(\d+)/.exec(x)?.[1] ?? 0)));
      for (const name of t.e.logs()) for (const { place } of logOf(t.e as unknown as Full, name).things()) if (place) many.set(place.n, (many.get(place.n) ?? 0) + 1);
      if (lack) {
        lacked++;
        // (the reserve is for it too)
        const reserve = t.f.list().filter((x) => x.includes("ROOM")).reduce((n, x) => n + t.f.read(x).length, 0), free = emu.room - emu.used() + reserve;
        f.ok(free < lack + 2048, `${t.name}, operation ${n}: ${did}: a step lacked ${lack} bytes, and ${free} are free, ${reserve} of them in the reserve`);
        // what a host is told of it: each file without what is needed of it
        const files = t.f.list().flatMap((x) => { const k = Number(/^(?:log|body)-(\d+)/.exec(x)?.[1] ?? 0); return k && x.startsWith("log-") === k > base ? [[k, t.f.read(x).length] as const] : []; });
        const gone = files.reduce((n, [k, size]) => { const takes = 1024 + (alive.get(k) ?? 0) + 128 * (many.get(k) ?? 0); return n + (!alive.has(k) ? size : size - takes >= Math.max(300, takes) ? size - takes : 0); }, 0);
        f.ok(t.e.unused().bytes === gone, `${t.name}, operation ${n}: ${t.e.unused().bytes} bytes are said to be of no use, and ${gone} are: ${sizes(t.f)}`);
        continue;
      }
      none++;
      for (const x of t.f.list()) if (/^(log|body)-/.test(x)) { const all = t.f.read(x), end = E.scan(all).frames.at(-1)!.end; f.ok(all.length === end, `${t.name}, operation ${n}: ${all.length - end} bytes of a torn frame are left in ${x}`); }
      for (const k of bodyFiles(t.f)) if (k !== own && k <= base) {
        const size = t.f.read(E.bodyName(k)).length, takes = 1024 + (alive.get(k) ?? 0) + 128 * (many.get(k) ?? 0);
        f.ok(alive.has(k) ? size - takes < Math.max(300, takes) : size <= 1024, `${t.name}, operation ${n}: after ${did || "nothing"} (${was - emu.used()} bytes) ${t.f.list().join()}: of ${size} bytes in ${E.bodyName(k)} ${alive.get(k) ?? 0} are alive`);
      }
    }
    if (f.list.length) return;
    t.calm(); points += t.points; images += t.images; t.emu.room = Infinity;
    f.ok(t.step("A", "x", { L: [app(K1, text(900), t.now)] }) === "ok", `${t.name}with room`);
    t.open(); t.compact(); t.tend(); t.dense(); t.open(); t.same("at the end"); t.end();
  }
  f.ok(spread !== null || (fulls > 50 && taken > 20 && lacked > 10 && none > 10), `of each kind: ${[fulls, taken, lacked, none].join()}`);
  f.notes.push(`random frames on a disk that is full again and again: ${fulls} answers "full", ${taken} frames taken while it was; ${lacked} times a step found no room, and ${none} times nothing was of no use; ${points} crash points, ${images} images recovered`);
}
/** how many operations there were since */
const counted = (emu: Emu): { calls: () => number } => { let n = 0; const { after } = emu; emu.after = (e) => { n++; after?.(e); }; return { calls: () => { emu.after = after; return n; } }; };

/** What is left of a torn frame: it is cut off by the run that met the full disk, or by the next start; and a file that another program has open, later */
function rests(E: Eng, f: Fails, bounds: { dirBound: number; sectorBound: number; max: number }): void {
  const ROOM = 4096, next = (t: Two, n = 9000) => t.step("A", "x", { L: [app(K1, text(n), t.now)] }), long = (t: Two, f: string) => t.emu.bytes(f).length;
  Object.assign(E.SIZES, { portion: 1200, room: ROOM, least: 300 });
  let points = 0, images = 0;
  // (`when`: the run is killed before it cuts, before it makes its next segment, or not at all; or its cut is refused)
  for (const [i, [when, code]] of ([["cut"], ["create tmp"], [""], ["refused", "EBUSY"], ["refused", "UNKNOWN"], ["refused", "EIO"]] as [string, string?][]).entries()) for (const eaten of [false, true]) if (mine(2 * i + Number(eaten))) {
    const t = prepared(E, f, `what is left of a long frame, ${when ? `${code ? `the cut is refused (${code})` : `killed before "${when}"`}` : "cut"}${eaten ? ", and the reserve is taken by another program" : ""}, `), { emu } = t, cut = emu.cut.bind(emu);
    emu.room = emu.used() + 7500;
    if (eaten) emu.after = (ev) => { if (ev.op === "unlink" && ev.arg.startsWith("ROOM-")) { emu.room = emu.used(); emu.after = undefined; } };
    t.crashes(bounds, 9);
    const { before } = emu;
    let torn = false;
    if (code) emu.cut = () => { throw err(code); };
    else if (when) emu.before = (ev) => { before!(ev); if (ev.op === "append") torn = true; else if (torn && `${ev.op} ${ev.arg}`.startsWith(when)) throw new Error("killed"); };
    const r = next(t), name = E.segName(2), all = long(t, name);
    emu.cut = cut;
    if (!when) f.ok(r === "full" && all < 3000, `${t.name}${r}, and the file has ${all} bytes: ${sizes(t.f)}`);
    else f.ok((when === "refused" ? r === "full" : r === "throws killed") && all > 8000 === !(eaten && when === "create tmp" && all < 8000), `${t.name}${r}, and the file has ${all} bytes`);
    if (r === "full") f.ok(t.e.current(), `${t.name}the run takes itself for fenced`);
    if (when) {
      // the next start, on the disk as it is, but for the room of its own first files
      if (when !== "refused") { emu.before = before; emu.room = Infinity; emu.after = (ev) => { if (ev.op === "create" && ev.arg.includes("log-")) { emu.room = emu.used() + 1500; emu.after = undefined; } }; t.open(); }
      else if (eaten) { emu.room = emu.used() + 1500; f.ok(t.tick() === "ok", `${t.name}the time`); }
      if (when === "refused") t.wins();
      f.ok(long(t, name) < 3000, `${t.name}the file has ${long(t, name)} bytes once it can be cut: ${sizes(t.f)}`);
    }
    f.ok(next(t, 200) === "ok" && !t.e.full, `${t.name}then a short message is taken: ${sizes(t.f)}`);
    t.same("with what was left cut off");
    t.calm(); emu.room = Infinity;
    f.ok(next(t) === "ok", `${t.name}and a long one, with more room`); t.compact(); t.tend(); t.open(); t.same("at the end");
    points += t.points; images += t.images;
    if (f.list.length) return;
  }
  // and where the run that could not cut it is over, the files have been written anew, and the next start met a disk with room: once it is full
  if (mine(0)) {
    const t = prepared(E, f, "what an older run has left of a long frame, "), { emu } = t, cut = emu.cut.bind(emu), name = E.bodyName(2);
    emu.room = emu.used() + 7500; emu.cut = () => { throw err("EBUSY"); };
    f.ok(next(t) === "full", `${t.name}it is full`);
    emu.room = Infinity; f.ok(next(t, 20) === "ok" && t.e.compact() === "ok", `${t.name}it goes on`); t.open();
    emu.cut = cut;
    const was = long(t, name);
    emu.room = emu.used() + 10; f.ok(next(t, 900) === "full", `${t.name}it is full again`); emu.room = emu.used() + 1500;
    const did = t.wins();
    f.ok(was > 8000 && long(t, name) < 3000, `${t.name}the file had ${was} bytes, and ${long(t, name)} after ${did}: ${sizes(t.f)}`);
  }
  // a start that may not cut what a killed run has left serves all the same, and cuts it once it may
  for (const [i, code] of ["EBUSY", "UNKNOWN", "EIO"].entries()) if (mine(i) && !f.list.length) {
    const t = prepared(E, f, `what a killed run has left, and the cut at the start is refused (${code}), `), { emu } = t, cut = emu.cut.bind(emu), name = E.segName(2);
    emu.room = emu.used() + 7500; emu.before = (ev) => { if (ev.op === "cut") throw new Error("killed"); };
    f.ok(next(t) === "throws killed", `${t.name}it is killed`); t.calm();
    emu.room = Infinity; emu.after = (ev) => { if (ev.op === "create" && ev.arg.includes("log-")) { emu.room = emu.used() + 1500; emu.after = undefined; } };
    emu.cut = () => { throw err(code); };
    f.ok(said(() => { t.open(); return "serves"; }) === "serves" && t.e.full && t.tick() === "ok", `${t.name}the start, with ${long(t, name)} bytes in the file`);
    const was = long(t, name);
    emu.cut = cut; t.wins();
    f.ok(was > 8000 && long(t, name) < 3000, `${t.name}the file had ${was} bytes, and has ${long(t, name)}: ${sizes(t.f)}`);
  }
  // Something else deletes the first name of a file that holds such a rest: the cut by the second one gives the room back. And what makes up for it is made with the room of the reserve, which is there again after it, also where it found no room
  for (const [i, some] of [true, false].entries()) if (mine(i) && !f.list.length) {
    E.SIZES.room = some ? 8000 : 1000;
    const t = prepared(E, f, `a file with such a rest is deleted, and there is ${some ? "" : "no "}room for what makes up for it, `), { emu } = t, cut = emu.cut.bind(emu), name = E.bodyName(2);
    emu.room = emu.used() + 7500; emu.cut = () => { throw err("EBUSY"); };
    f.ok(next(t) === "full", `${t.name}it is full`);
    emu.cut = cut; emu.unlink(E.segName(2));
    const was = long(t, name), did = t.wins();
    f.ok(was > 8000 && long(t, name) < 3000 && !t.e.full && [...t.e.missing].join() === E.segName(2) && did === "tend more", `${t.name}the file had ${was} bytes, and has ${long(t, name)} after ${did}: ${sizes(t.f)}`);
    emu.room = emu.used() + (some ? 2500 : 300);
    t.e.lack = 0; const r = said(() => t.e.compact()), bytes = some ? t.e.sizes().base : t.e.sizes().need;
    f.ok(r === (some ? "ok" : "later") && bytes > (some ? 2500 : 1300) && !t.e.full && emu.list().includes(`ROOM-${t.g}`) && t.e.missing.size === (some ? 0 : 1) && t.e.lack === 0, `${t.name}${r}, for ${bytes} bytes, and it is ${t.e.full ? "" : "not "}full: ${sizes(t.f)}`);
    emu.room = Infinity;
    if (!some) f.ok(t.e.compact() === "ok", `${t.name}with more room`);
    f.ok(next(t, 200) === "ok", `${t.name}it goes on`); t.open(); t.same("at the end");
  }
  f.notes.push(`what is left of a torn frame: ${points} crash points, ${images} images recovered`);
}

/** What a compaction is paid with (log-store.md 6). A host that asks for one as soon as it may, with no floor: right after one nothing counts for the next, whatever it wrote itself (the programs of all components in the first frame of its segment, and
 *  the bodies written again), so the next one comes when others have written more than its snapshot. Then all snapshots but the last are no longer than what others wrote, and a body counts once more when it leaves where it was written again. Also on a
 *  disk that is full, where one comes only if it gives back more than it takes */
function paid(E: Eng, f: Fails): void {
  const was = { ...E.SIZES };
  for (const [what, programs, portion, full] of [["small programs", 10, 700, false], ["programs that are longer than all that is alive", 9000, 700, false], ["bodies that are written again", 10, 5000, false], ["a full disk", 9000, 700, true]] as [string, number, number, boolean][]) {
    Object.assign(E.SIZES, { portion, room: full ? 300_000 : 2048 });
    const emu = new Emu(), name = `what a compaction is paid with, ${what}`, p = "p".repeat(programs), e = new E.Engine(emu, { nonce: "p", store: "S", first: "A", program: { p }, parts: [{ name: "B", program: { p } }] });
    let others = 0, own = false, made = 0, snaps = 0, last = 0;
    const count = <A extends unknown[]>(go: (...a: A) => void) => (...a: A): void => { go(...a); const n = (a[1] as Uint8Array).length; if (!own && !/ROOM/.test(String(a[0]))) others += n; else if (/BASE-/.test(String(a[0]))) { snaps += n; last = n; } };
    emu.create = count(emu.create.bind(emu)); emu.append = count(emu.append.bind(emu));
    e.fence(1);
    const h = new Hand(e, "p");
    f.ok(h.change("L", [make("i")]) === "ok", `${name}: a log`);
    const host = (): void => {
      for (let k = 0; ; k++) {
        const { base, log } = e.sizes();
        if (log <= base) return;
        if (k > 1) { f.ok(false, `${name}: after ${made} compactions the next one is due at once: ${plain(e.sizes())}`); return; }
        own = true; const r = h.compact(); own = false;
        if (r === "later" && full) return;
        made++;
        f.ok(r === "ok" && e.sizes().log === 0, `${name}: after a compaction (${r}), ${plain(e.sizes())} count for the next one`);
      }
    };
    for (let k = 0; k < 300 && !f.list.length; k++) {
      if (full && k === 40) { emu.room = emu.used() + 60_000; f.ok(h.change("L", [h.app(K1, 200_000)]) === "full" && e.full, `${name}: the disk is full`); }
      const oldest = h.s.log("L")!.pieces[0]!.records.from(0)[Symbol.iterator]().next().value as { at: Position } | undefined, leaves = oldest && (k > 12 || full) ? [{ do: "leave" as const, at: oldest.at, why: "age" as const }] : [];
      const r = full && k >= 40 ? h.change("L", leaves) : h.commit("x", { L: [h.app(K1, 100 + (k * 37) % 900), ...leaves] });
      f.ok(r === "ok", `${name}: the step ${k} is ${r}`);
      host();
    }
    f.ok(made > (full ? 1 : 8) && snaps - last < 2 * others, `${name}: ${made} compactions with snapshots of ${snaps} bytes, for ${others} bytes of others`);
  }
  // A body that was written again counts once it has left, with no more than the frame that took it away beside it
  Object.assign(E.SIZES, { portion: 5000, room: 2048 });
  const b = prepared(E, f, "written again and gone, "), its = b.ref.log("L")!.pieces[0]!.start + b.ref.log("L")!.pieces[0]!.records.count;
  f.ok(b.step("A", "x", { L: [app(K1, text(3000), b.now)] }) === "ok", `${b.name}a step`);
  b.compact(); b.tend();
  const still = b.e.sizes().log;
  b.change("L", [{ do: "leave", at: at(its), why: "age" }]);
  const gone = b.e.sizes().log;
  f.ok(still === 0 && gone > 3000 && gone < 4000, `${b.name}${still} bytes count while the body is there, and ${gone} once it has left`);
  // On a full disk with bodies in the segment that are needed, and that are most of it: it stays for them, so a snapshot takes room and gives little back. It is not written, and nobody is told that it found no room. Once the last body has left it is, and there is more room than before
  Object.assign(E.SIZES, { portion: 700, room: 300_000 });
  const t = prepared(E, f, "nothing to win, "), { emu } = t;
  for (let k = 0; k < 9; k++) t.step("A", "x", { L: [app(K1, text(5000), t.now)] });
  emu.room = emu.used();
  f.ok(t.step("A", "x", { L: [app(K1, text(900), t.now)] }) === "full", `${t.name}the disk is full`);
  emu.room = emu.used() + 60_000;
  const leave = (n: number) => t.change("L", [{ do: "leave", at: at(n), why: "age" }]), ends = t.ref.log("L")!.pieces[0]!.records.count, first = t.ref.log("L")!.pieces[0]!.start;
  leave(first); leave(first + 1);
  const did = t.wins(), { base, log, spare } = t.e.sizes();
  f.ok(did === "tend more" && t.e.full && log < base && !spare, `${t.name}but for the file that has no body: ${did}, and then ${plain(t.e.sizes())}`);
  const files = sizes(t.f), used = emu.used(), r = t.e.compact();
  f.ok(r === "later" && t.e.hindered === undefined && sizes(t.f) === files && t.e.sizes().need > 0, `${t.name}a compaction is ${r} (${said(() => t.e.hindered)}): ${files}; ${sizes(t.f)}`);
  for (let n = first + 2; n < first + ends; n++) leave(n);
  t.compact();
  f.ok(emu.used() < used - 9 * 900 && t.e.sizes().need === 0, `${t.name}once the last one has left there are ${used - emu.used()} bytes more`);
  Object.assign(E.SIZES, was);
}

// ---------------------------------------------------------------------------------------------------------------
// gate fence

/** a run without the model, for one that is replayed: each operation reads what the engine has */
class Hand {
  n = 0;
  now = 5000;
  readonly s: Full;
  constructor(readonly e: Real.Engine, readonly name: string) { this.s = e as unknown as Full; this.now = Math.max(this.now, this.s.times().least); }
  private c(): string { return R.commitId(this.name, ++this.n); }
  commit(x: string, lists: Lists): string {
    const D = this.s.read(x), v = D.state?.v ?? 0, c = this.c(), g = this.e.generation(), now = this.now += 7;
    return this.s.commit(x, v, g, R.prepare(specOf(D, c, g, { clock: { now, next: now }, logs: Object.entries(lists).map(([name, l]) => R.partOf(name, this.s.log(name), l, { gen: g, c, by: { x, v: v + 1 } })) })));
  }
  change(log: string, list: Change[]): string {
    const c = this.c(), g = this.e.generation(), now = this.now += 7;
    return this.s.change(g, { c, clock: { now, next: now }, log: R.partOf(log, this.s.log(log), list, { gen: g, c }).part });
  }
  app(key: string, n: number): Change { return app(key, text(n), this.now + 7); }
  compact(): string { const r = this.e.compact(); if (r !== "ok") return r; let w = this.e.tend(); while (w === "more") w = this.e.tend(); return w === "done" ? "ok" : w; }
}
interface Done { what: string; ans: string; from: number }
function gateFence(E: Eng, f: Fails): void {
  Object.assign(E.SIZES, { portion: 1000, room: 512 });
  let setup = 0;
  const older = (fsys: ActorFS): Done[] => {
    const out: Done[] = [], h = new Hand(opened(E, fsys, "w"), "w"), run = (what: string, go: () => string) => { const from = fsys.k; out.push({ what, from, ans: go() }); };
    run("make", () => h.change("L", [make("i")]));
    run("step", () => h.commit("x", { L: [h.app(K1, 300)] }));
    setup = fsys.k;
    run("step", () => h.commit("x", { L: [h.app(K2, 500)] }));
    run("compact", () => h.compact());
    run("step", () => h.commit("x", { L: [{ do: "leave", at: at(0), why: "room" }, h.app(K1, 400)] }));
    run("leave", () => h.change("L", [{ do: "leave", at: h.s.log("L")!.pieces[0]!.records.from(0)[Symbol.iterator]().next().value!.at, why: "room" }]));
    run("step", () => h.commit("x", { L: [h.app(K2, 20)] }));
    run("compact", () => h.compact());
    run("step", () => h.commit("x", {}));
    return out;
  };
  const later = (fsys: ActorFS): { last: string } => {
    const e = new E.Engine(fsys, { ...optionsOf("n") });
    for (const s of [e, e.view("B")]) if (s.fence(2) !== "ok") throw new Error("the later run is fenced");
    const h = new Hand(e, "n"), end = h.s.log("L")!.pieces[0]!.end, must = (r: string) => { if (r !== "ok") throw new Error(`the later run: ${r}`); };
    must(h.commit("y", { L: [h.app(K1, 200)] }));
    must(h.compact());
    must(h.change("L", [{ do: "leave", at: at(end), why: "room" }, h.app(K2, 350)]));
    must(h.compact());
    must(h.commit("y", { L: [h.app(K2, 30)] }));
    return { last: stateOf(h.s) };
  };
  const ops = (() => { const h: Rec[] = []; const r = step(new Emu(), "W", older, h, Infinity, []); f.ok(r.status === "done" && r.value.every((d) => d.ans === "ok"), `the older run alone: ${plain(r.status === "done" ? r.value : String((r as { error?: unknown }).error))}`); return h.length; })();
  let schedules = 0, fenced = 0;
  /** the older run stopped at its operation `i`, the later one at its `j`, the older one then to its end, and the later one */
  const one = (i: number, j: number): boolean => {
    schedules++;
    const emu = new Emu(), hw: Rec[] = [], hn: Rec[] = [], log: Entry[] = [], where = `the older run stopped at operation ${i}, the later one at ${j}`;
    step(emu, "W", older, hw, i, log);
    step(emu, "N", later, hn, j, log);
    const w = step(emu, "W", older, hw, Infinity, log), n = step(emu, "N", later, hn, Infinity, log);
    const wrong = (r: typeof w | typeof n) => (r.status === "error" ? (r.error as Error).message : r.status);
    if (!f.ok(w.status === "done" && n.status === "done", `${where}: ${wrong(w)}, ${wrong(n)}`) || w.status !== "done" || n.status !== "done") return false;
    const oks = w.value.filter((d) => d.what === "step" && d.ans === "ok").length;
    fenced += w.value.filter((d) => d.ans === "fenced").length;
    if (j === Infinity) f.ok(w.value.every((d) => d.from < i || d.ans === "fenced"), `${where}: an operation after the fence is not fenced: ${plain(w.value)}`);
    try {
      const copy = emu.clone(), r = opened(E, copy, "r"), v = r.version("x");
      f.ok(stateOf(r as unknown as Full) === n.value.last && !checks(r as unknown as Full).length, `${where}: the run after both has ${differ(stateOf(r as unknown as Full), n.value.last)}`);
      f.ok(v >= oks && v <= oks + 1, `${where}: ${oks} steps were answered, and the version is ${v}`);
      f.ok(plain(bodyFiles(copy)) === plain([...places(r).keys()].sort((a, b) => a - b)), `${where}: the second names ${bodyFiles(copy).join()}, and bodies in ${[...places(r).keys()].join()}`);
      // (what the older run made as it was fenced went with a compaction of the later one)
      const stays = bodyFiles(emu).filter((k) => !places(r).has(k));
      f.ok(!stays.length, `${where}: names that nobody reads stay: ${stays.join()}`);
    } catch (e) { f.ok(false, `${where}: the run after both: ${(e as Error).message}`); }
    return !f.list.length;
  };
  const turns = (() => { const emu = new Emu(), h: Rec[] = []; step(emu, "W", older, [], setup, []); step(emu, "N", later, h, Infinity, []); return h.length; })();
  for (let i = setup; i <= ops; i++) if (!one(i, Infinity)) return;
  // (and each place where the older one is about to make a second name, which the later one's start does not know of)
  const links = (() => { const h: Rec[] = []; step(new Emu(), "W", older, h, Infinity, []); return h.flatMap((r, i) => (i >= setup && / body-/.test(r.desc) && r.desc.startsWith("link") ? [i] : [])); })();
  f.ok(links.length > 1, `${links.length} second names of the older run`);
  for (const i of links) for (let j = 0; j < turns; j += quick ? 4 : 1) if (!one(i, j)) return;
  for (let i = setup; i <= ops; i += quick ? 9 : 2) for (let j = (i * 7) % (quick ? 11 : 3); j < turns; j += quick ? 23 : 5) if (!one(i, j)) return;
  f.ok(fenced > 100, `only ${fenced} operations were fenced`);
  f.notes.push(`${ops - setup} operations of the older run, ${turns} of the later one, ${schedules} schedules`);
  cutting(E, f);
  if (!f.list.length) heldUp(E, f);
  if (!f.list.length) nameless(E, f);
}
/** A start that is stopped at each of its operations while a later run takes the folder, answers messages and, or not, writes the files anew. What it has found by then, and the list of the files that it has made, are older than that run's: so it says
 *  that it is fenced, and deletes and cuts nothing that the later one reads, not at the start and not later. The run before both is alive: it is about to append, or there is a part of its frame, which the start takes for a torn one and the later run
 *  reads whole */
function heldUp(E: Eng, f: Fails): void {
  let setup = 0, schedules = 0, fenced = 0, behind = 0;
  const first = (fsys: ActorFS): void => {
    const append = fsys.append.bind(fsys);
    fsys.append = (fd, b) => { if (b.length < 3000) append(fd, b); else { append(fd, b.subarray(0, 900)); append(fd, b.subarray(900)); } };
    const h = new Hand(opened(E, fsys, "a"), "a");
    h.change("L", [make("i")]); setup = fsys.k;
    h.commit("x", { L: [h.app(K1, 4000)] });
  };
  const start = (name: string, g: number, goesOn: (h: Hand, e: Real.Engine) => string) => (fsys: ActorFS): string => {
    const e = new E.Engine(fsys, optionsOf(name));
    return [e, e.view("B")].some((s) => s.fence(g) !== "ok") ? "fenced" : goesOn(new Hand(e, name), e);
  };
  // (its first message has no room for the second name of its segment: the disk is full, and it does what gives room back)
  const held = start("b", 2, (h, e) => { const r = h.change("L", [h.app(K2, 20)]); for (let k = 0; k < 4 && e.full; k++) e.tend(); return r; });
  // (its last message is long enough to stay where it is once the files are written anew: then the second name of a segment that has no other is all that there is of it)
  const later = (anew: boolean) => start("c", 3, (h) => {
    const r = [h.change("L", [h.app(K1, 50)]), ...(anew ? [h.compact(), h.change("L", [h.app(K2, 2500)]), h.compact()] : [])];
    return r.every((x) => x === "ok") ? stateOf(h.s) : r.join();
  });
  // (`tight`: there is no room for the reserve of the start, so it cuts what it takes for the rest of a torn frame; the run before it writes the other part of it after that)
  const one = (i: number, a: number, anew: boolean, tight = false): boolean => {
    schedules++;
    Object.assign(E.SIZES, { portion: 1000, room: 512 });
    const emu = new Emu(), ha: Rec[] = [], hb: Rec[] = [], hc: Rec[] = [], log: Entry[] = [], where = `a start stopped at operation ${i}, the run before it at ${a}, the later one ${anew ? "writes the files anew" : "answers alone"}${tight ? ", a full disk" : ""}`;
    const full = (on: boolean): void => { if (tight) { E.SIZES.room = on ? 1_000_000 : 512; emu.room = on ? emu.used() + 100_000 : Infinity; } };
    emu.older = tight;
    step(emu, "A", first, ha, a, log);
    full(true); step(emu, "B", held, hb, i, log); full(false);
    const cut = log.some((e) => e.desc.startsWith("cut ")), from = log.length;
    step(emu, "A", first, ha, Infinity, log);
    if (cut && log.slice(from).some((e) => e.desc.startsWith("append "))) behind++;
    const c = step(emu, "C", later(anew), hc, Infinity, log), link = emu.link.bind(emu);
    emu.link = (from, to) => { if (to.startsWith("body-")) throw err("ENOSPC"); link(from, to); };
    full(true); const b = step(emu, "B", held, hb, Infinity, log); full(false);
    emu.link = link;
    if (!f.ok(b.status === "done" && c.status === "done", `${where}: ${[b, c].map((r) => (r.status === "error" ? (r.error as Error).message : r.status)).join()}`) || b.status !== "done" || c.status !== "done") return false;
    if (b.value === "fenced") fenced++;
    try { const r = opened(E, emu.clone(), "r"); f.ok(stateOf(r as unknown as Full) === c.value && !checks(r as unknown as Full).length, `${where}: the run after them has ${differ(stateOf(r as unknown as Full), c.value)}`); }
    catch (e) { f.ok(false, `${where}: the run after them: ${(e as Error).message}`); }
    return !f.list.length;
  };
  const all: Rec[] = []; step(new Emu(), "A", first, all, Infinity, []);
  const mid = all.findIndex((r, i) => i >= setup && r.desc.startsWith("append "));
  const ops = (() => { const emu = new Emu(), h: Rec[] = []; step(emu, "A", first, [], mid, []); step(emu, "B", held, h, Infinity, []); return h.length; })();
  // (stopped before its first operation it is a later start than the other one, and is refused)
  for (const a of [setup, mid, mid + 1, Infinity]) for (const anew of [false, true]) for (let i = 1; i < ops; i++) if (!one(i, a, anew)) return;
  for (const anew of [false, true]) for (let i = 1; i < ops + 2; i++) if (!one(i, mid + 1, anew, true)) return;
  f.ok(behind > 2, `the run before went on behind a cut ${behind} times`);
  f.ok(fenced > schedules / 2, `only ${fenced} of ${schedules} starts were fenced`);
  f.notes.push(`a start that is held up: ${ops} operations, ${schedules} schedules`);
}
/** Two starts that overlap, where something else has deleted the second name of a file of bodies: each gives it again. The one before is stopped at each of its operations, and the later one at each of its own; that one answers a message and writes the files
 *  anew. The one before is fenced, or ends before the later one begins; the later one goes on; and the next start has every body. `cut`: the snapshot covers that file, and the run that made it was killed before it deleted the first name.
 *  Then the later start deletes that one, and the second name may be one that the other start gave a moment ago: with a loss of power right after it */
function nameless(E: Eng, f: Fails): void {
  let schedules = 0, met = 0, images = 0;
  Object.assign(E.SIZES, { portion: 100_000, room: 512, least: 300 });
  const base = (cut: boolean): Emu => {
    const emu = new Emu(), h = new Hand(opened(E, emu, "p"), "p");
    emu.older = true;
    h.change("L", [make("i")]);
    for (let k = 0; k < 3; k++) h.commit("x", { L: [h.app(K1, 60)] });
    if (cut) { emu.before = (ev) => { if (ev.op === "unlink" && ev.arg === E.segName(1)) throw new Error("killed"); }; said(() => h.compact()); emu.before = undefined; }
    emu.unlink(E.bodyName(1)); emu.syncDir();
    return emu;
  };
  const start = (name: string, g: number, goesOn: (h: Hand) => string) => (fsys: ActorFS): string => {
    const e = new E.Engine(fsys, optionsOf(name));
    return [e, e.view("B")].some((s) => s.fence(g) !== "ok") ? "fenced" : goesOn(new Hand(e, name));
  };
  const before = start("b", 2, (h) => h.commit("x", { L: [h.app(K1, 50)] })), later = start("c", 3, (h) => [h.commit("x", { L: [h.app(K1, 50)] }), h.compact(), h.commit("x", { L: [h.app(K1, 50)] })].join());
  const whole = (fs: Real.EngineFS): string => said(() => { const s = opened(E, fs, "r") as unknown as Full; return `${stateOf(s).length > 0 && logOf(s, "L").pieces[0]!.records.count} messages${checks(s).join()}`; });
  for (const cut of [false, true]) {
    const length = (a: typeof before): number => { const h: Rec[] = []; step(base(cut), "x", a, h, Infinity, []); return h.length; }, lb = length(before), lc = length(later);
    for (let j = 1; j < lb; j++) for (let k = 1, over = false; !over; k += quick ? 4 : 1) {
      schedules++;
      const emu = base(cut), hb: Rec[] = [], hc: Rec[] = [], where = `no second name${cut ? ", and a snapshot" : ""}, a start stopped at operation ${j}, the later one at ${k}`;
      step(emu, "B", before, hb, j, []);
      over = step(emu, "C", later, hc, k, []).status !== "paused" || k > lc + 20;
      const b = step(emu, "B", before, hb, Infinity, []), c = step(emu, "C", later, hc, Infinity, []), of = (o: typeof b): string => (o.status === "done" ? o.value : o.status === "error" ? (o.error as Error).message : o.status);
      if ([hb, hc].some((h) => h.some((r) => r.code && /^link log-\S+ body-/.test(r.desc)))) met++;
      // (a message of the one that is fenced is there, if it was written before the later one read that file)
      const first = of(b), is = whole(emu);
      if (!f.ok(["fenced", "ok"].includes(first) && of(c) === "ok,ok,ok" && (is === "6 messages" || (first === "fenced" && is === "5 messages")), `${where}: the first one ${first}, the later one ${of(c)}, and then ${is}`)) return;
    }
  }
  const gives = ((): number => { const h: Rec[] = []; step(base(true), "B", before, h, Infinity, []); return h.findIndex((r) => r.desc === `link ${E.segName(1)} ${E.bodyName(1)}`); })();
  for (let k = 1, over = false; !over; k++) {
    const emu = base(true), hb: Rec[] = [], hc: Rec[] = [];
    step(emu, "B", before, hb, gives, []);
    step(emu, "C", later, hc, k, []);
    if ((over = hc.some((r) => r.desc === `unlink ${E.segName(1)}`))) break;
    step(emu, "B", before, hb, 1, []);
    while (hc.at(-1)?.desc !== `unlink ${E.segName(1)}`) if (step(emu, "C", later, hc, 1, []).status !== "paused") { f.ok(false, `no second name, and a snapshot: the later start, begun for ${k} operations, does not delete the first name`); return; }
    for (const { fs: img } of emu.images({ dirBound: 4, sectorBound: 0, max: 60 })) { images++; const is = whole(img); if (!f.ok(is === "3 messages", `no second name, and a snapshot, the later start stopped at operation ${k}, the other one gives the name, and a loss of power once the first name is deleted: ${is}`)) return; }
  }
  f.ok(met > 10 && images > 20, `two starts gave the same name ${met} times, and ${images} losses of power`);
  f.notes.push(`two starts and no second name: ${schedules} schedules, ${met} where one comes too late, ${images} losses of power`);
}
/** A start on a full disk cuts off what is behind the seals that it makes, and is stopped at each of its operations: the run before it goes on writing, and a third one takes the folder, which may have read that file before the seal was there. What the third
 *  one has read is there still, whoever cuts */
function cutting(E: Eng, f: Fails): void {
  let setup = 0, schedules = 0, cuts = 0;
  const first = (fsys: ActorFS): void => {
    const h = new Hand(opened(E, fsys, "a"), "a");
    h.commit("x", { L: [h.app(K1, 300)] }); setup = fsys.k;
    for (const n of [400, 20]) h.commit("x", { L: [h.app(K2, n)] });
  };
  const start = (name: string, g: number) => (fsys: ActorFS): string => {
    const e = new E.Engine(fsys, optionsOf(name));
    if ([e, e.view("B")].some((s) => s.fence(g) !== "ok")) return "fenced";
    const h = new Hand(e, name), r = h.commit("y", { L: [h.app(K1, 50)] });
    return r === "ok" || r === "full" ? stateOf(h.s) : r;
  };
  /** a store with a file of a run that was killed after a part of a frame, one of a run that is alive, and no room for a reserve */
  const disk = (): { emu: Emu; ha: Rec[] } => {
    Object.assign(E.SIZES, { portion: 1000, room: 512 });
    const emu = new Emu(), h = new Hand(opened(E, emu, "p"), "p"), ha: Rec[] = [];
    h.change("L", [make("i")]); h.commit("x", { L: [h.app(K1, 300)] });
    const { append } = emu;
    emu.append = (fd, data) => { append.call(emu, fd, data.subarray(0, 700)); throw new Error("killed"); };
    said(() => h.commit("x", { L: [h.app(K1, 2000)] }));
    emu.append = append;
    step(emu, "A", first, ha, 0, []);
    const all: Rec[] = []; step(emu.clone(), "A", first, all, Infinity, []);
    // (it is stopped where it has found itself the last run, and is about to write its next frame)
    step(emu, "A", first, ha, all.findIndex((r, i) => i >= setup && r.desc.startsWith("append ")), []);
    E.SIZES.room = 1_000_000; emu.room = emu.used() + 100_000;
    return { emu, ha };
  };
  const one = (i: number, a: number, j: number): boolean => {
    schedules++;
    const { emu, ha } = disk(), hb: Rec[] = [], hc: Rec[] = [], where = `a start stopped at operation ${i}, the run before it ${a} operations later, and the third one at ${j}`, log: Entry[] = [];
    step(emu, "B", start("b", 3), hb, i, log);
    step(emu, "A", first, ha, a, log);
    step(emu, "C", start("c", 4), hc, j, log);
    const b = step(emu, "B", start("b", 3), hb, Infinity, log), c = step(emu, "C", start("c", 4), hc, Infinity, log);
    step(emu, "A", first, ha, Infinity, log);
    cuts += log.filter((e) => e.desc.startsWith("cut ")).length;
    if (!f.ok(b.status === "done" && c.status === "done", `${where}: ${[b, c].map((r) => (r.status === "error" ? (r.error as Error).message : r.status)).join()}`) || b.status !== "done" || c.status !== "done") return false;
    const last = c.value === "fenced" ? b.value : c.value;
    try { const r = opened(E, emu.clone(), "r"); f.ok(stateOf(r as unknown as Full) === last && !checks(r as unknown as Full).length, `${where}: the run after them has ${differ(stateOf(r as unknown as Full), last)}`); }
    catch (e) { f.ok(false, `${where}: the run after them: ${(e as Error).message}`); }
    return !f.list.length;
  };
  const many = (name: string, g: number): number => { const { emu } = disk(), h: Rec[] = []; step(emu, name, start(name, g), h, Infinity, []); return h.length; }, ops = many("b", 3), turns = many("c", 4);
  for (let i = 0; i <= ops; i++) for (const a of quick ? [0, 2, Infinity] : [0, 1, 2, 3, 4, 5, 6, Infinity]) for (const j of quick ? [Infinity, (i * 7 + 3) % turns] : [Infinity, ...Array.from({ length: Math.ceil(turns / 4) }, (_, k) => k * 4 + (i % 4))]) if (!one(i, a, j)) return;
  f.ok(cuts > schedules, `only ${cuts} cuts in ${schedules} schedules`);
  f.notes.push(`a start that cuts: ${ops} operations, ${schedules} schedules, ${cuts} cuts`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate parts

function gateParts(E: Eng, f: Fails): void {
  Object.assign(E.SIZES, { portion: 800, room: 512 });
  const json = (v: unknown) => JSON.stringify(v, (_, e: unknown) => (e === undefined ? "nothing" : e));
  const program = (p: string) => ({ p }), is = (what: string, got: unknown, want: unknown) => { f.ok(json(got) === json(want), `${what}: ${json(got)}, and not ${json(want)}`); };
  const engine = (fsys: Emu, nonce: string, o: Partial<Real.EngineOptions> = {}) => { const { first, parts, ...rest } = { ...optionsOf(nonce), ...o }; return new E.Engine(fsys, { ...rest, ...(first !== undefined && { first }), ...(parts && { parts }) }); };
  const own = (s: Store, x: string, g: number, c: string) => { const D = s.read(x), v = D.state?.v ?? 0; return s.commit(x, v, g, R.prepare(specOf(D, c, g, {}))); };
  // a folder of one component, as it always was, whose last run was killed
  const emu = new Emu(), old = new E.Engine(emu, { nonce: "o", store: "S", program: program("a") });
  old.fence(1); own(old, "x", 1, "o.1"); own(old, "y", 1, "o.2"); old.compact(); own(old, "x", 1, "o.3");
  const was = new Map(emu.list().map((n) => [n, emu.bytes(n)])), its = old.look("nobody");
  is("a folder of one has no components on record", [old.components(), old.recorded().parts, its.list()], [[], [], []]);
  const e = engine(emu, "n");
  is("before the first start with two", [e.look().list(), e.look("B").list(), e.components(), e.program()], [["x", "y"], [], [], program("a")]);
  e.fence(2); const B = e.view("B"); is("the fence of the second one", [B.fence(2), B.fence(2), e.fence(2)], ["ok", "fenced", "fenced"]);
  is("its instances are as they were", [e.version("x"), e.version("y"), B.list(), e.components(), e.recorded().parts], [2, 1, [], ["A", "B"], [{ name: "A", program: program("a") }, { name: "B", program: program("b") }]]);
  for (const [n, b] of was) f.ok(emu.list().includes(n) && b.equals(emu.bytes(n)), `the file ${n} is another`);
  f.ok(said(() => e.view("C")).startsWith("throws this run does not serve the component C") && e.view("A") === e, "a component that is not served");
  is("one name, two instances", [own(B, "x", 2, "n.1"), own(e, "x", 2, "n.2"), B.read("x").state?.v, e.version("x"), B.list()], ["ok", "ok", 1, 3, ["x"]]);
  // the programs on record, of each component that of its last commit
  const programs = (s: Real.Engine) => [s.program(), s.program("B"), s.program("C")];
  is("the program of each", programs(e), [program("a"), program("b"), undefined]);
  e.compact(); e.close();
  const e3 = engine(emu, "n3", { parts: [{ name: "B", program: program("b2") }, { name: "C", program: program("c") }] });
  is("before another program has made a commit", [e3.look("B").list(), ...programs(e3)], [["x"], program("a"), program("b"), undefined]);
  e3.fence(3); for (const c of ["B", "C"]) e3.view(c).fence(3);
  is("after its start", programs(e3), [program("a"), program("b"), undefined]);
  is("a step of it, and one of a third component", [own(e3.view("B"), "x", 3, "n3.1"), own(e3.view("C"), "x", 3, "n3.2"), ...programs(e3), e3.components()], ["ok", "ok", program("a"), program("b2"), program("c"), ["A", "B", "C"]]);
  // a run that does not serve the first one leaves it as it is, and says so to the next
  const e4 = engine(emu, "n4", { program: undefined, parts: [{ name: "C", program: program("c") }] });
  e4.view("C").fence(4);
  f.ok(said(() => e4.view("A")).startsWith("throws this run does not serve") && said(() => e4.view("B")).startsWith("throws this run does not serve"), "a component on record that the run does not serve");
  is("without the first one", [own(e4.view("C"), "x", 4, "n4.1"), e4.compact(), own(e4.view("C"), "x", 4, "n4.2"), e4.recorded().parts], ["ok", "ok", "ok", [{ name: "A" }, { name: "B" }, { name: "C", program: program("c") }]]);
  const e5 = engine(emu, "n5", { parts: [{ name: "C", program: program("c") }, { name: "B", program: program("b3") }] });
  is("its instances, and the programs, are there", [e5.look().list(), ...programs(e5), e5.components()], [["x", "y"], program("a"), program("b2"), program("c"), ["A", "B", "C"]]);
  e5.fence(5); e5.view("C").fence(5);
  is("each has its own", [e5.version("x"), e5.version("x", "B"), e5.version("x", "C")], [3, 2, 3]);
  // the stop record of a run, and a component that comes when it is written
  e5.stop(5, { reason: "a" }); is("one has stopped", [e5.stops().stopped, e5.serving()], [[], ["C"]]);
  e5.stop(5, { reason: "again" }); e5.view("C").stop(5, { reason: "c" });
  is("both have", [e5.stops().stopped, e5.stopRecord(5), e5.view("C").stopRecord(5), e5.view("B").stopRecord(5), e5.view("B").fence(5), e5.serving()], [[5], { reason: "a" }, { reason: "c" }, { reason: "a stop of a run that did not serve this component" }, "fenced", []]);
  const m = new R.MemoryStore(); m.fence(1); m.stop(1, {});
  is("the same of the model", m.view("B").fence(1), "fenced");
  e5.close();

  // A last frame that may have been answered, damaged on the disk: each kind of it stops what it is of, and nothing else. Without the side file it counts as not made, and every body that it took away is there again
  // (of what was there before it. `at`: where in the frame the damage is, by a text behind it; else near its end)
  const many = Array.from({ length: 40 }, (_, i) => `n${i}`), all = ["L", "M", ...many], both = (t: Two) => t.step("A", "x", { N: [make("i-N"), app(K1, text(200), t.now)], L: [app(K1, text(200), t.now), { do: "leave", at: at(0), why: "room" }] });
  const kinds: [what: string, go: (t: Two) => string, of: [a: string[], b: string[], logs: string[]], at?: string][] = [
    ["a step that makes a log and changes another one, damaged in the part of the new one", both, [["x"], [], ["L"]], '"log":"N"'],
    ["a step that makes a log and changes another one, damaged in the part of the old one", both, [["x"], [], ["L"]], '"log":"L"'],
    ["the making of a log", (t) => t.change("N", [make("i-N"), { do: "register", group: group("g9") }]), [[], [], []]],
    ["the clock alone", (t) => t.tick(), [[], [], []]],
    ["a step of the first component on one log", (t) => t.step("A", "x", { L: [app(K1, text(200), t.now)] }), [["x"], [], ["L"]]],
    ["a step of the other one on two", (t) => t.step("B", "x", { M: [app(K1, text(200), t.now)], L: [app(K1, 1, t.now)] }), [[], ["x"], ["L", "M"]]],
    ["a step of the other one on none", (t) => t.step("B", "y", {}), [[], ["y"], []]],
    ["a change of a log, by which a body goes, the last one in its file", (t) => t.change("L", [{ do: "leave", at: at(0), why: "age" }, { do: "leave", at: at(1), why: "age" }]), [[], [], ["L"]]],
    ["a step on more logs than the head of a frame can name", (t) => t.step("A", "y", Object.fromEntries(many.map((n) => [n, [app(K1, 1, t.now)]]))), [["y"], [], all]],
    ["the bodies written again", (t) => { const r = said(() => t.e.tend()); return r === "more" ? "ok" : r; }, [[], [], []]],
  ];
  for (const [what, go, [a, b, logs], where] of kinds) {
    const t = prepared(E, f, `${what}, `), must = (r: string) => { f.ok(r === "ok", `${t.name}${r}`); };
    must(t.change("M", [make("i-M")]));
    if (logs.length > 2) for (const n of many) must(t.change(n, [make(n)]));
    must(t.step("B", "x", {})); must(t.step("A", "y", {}));
    if (what.startsWith("the bodies")) t.compact();
    const was = t.state, now = () => { const r = go(t); t.same(what); return r; };
    must(now());
    const name = t.f.list().filter((n) => /^log-/.test(n)).pop()!, file = t.emu.bytes(name), last = E.scan(file).frames.at(-1)!, empty = !what.startsWith("the bodies") && !a.length && !b.length && !logs.length;
    if (where) {
      // (its header names one instance and these logs, and not the one that it makes; and where the header itself is damaged nobody knows what it is of)
      f.ok(plain(last.of?.logs) === "[0]", `${t.name}the header names ${plain(last.of)}`);
      const head = new Two(E, t.emu.clone(), f, "head"), b = Buffer.from(file); b[last.start + 15]! ^= 1; head.emu.damage(name, b);
      f.ok(said(() => opened(E, head.f, "z")).startsWith("throws unreadable: "), `${t.name}a header that is damaged: ${said(() => opened(E, head.f, "z"))}`);
    }
    file[where ? file.indexOf(where, last.start) + 7 : file.length - 60]! ^= 1;
    t.emu.damage(name, file);
    const run = (nonce: string) => { const r = opened(E, t.f, nonce); return { r, says: [r.quarantined().map((q) => q.x), r.quarantined("B").map((q) => q.x), r.doubted().map((d) => d.log).sort()] }; };
    for (const again of ["", ", after another start", ", after a compaction"]) {
      const { r, says } = run("d"), tails = t.f.list().filter((x) => x.startsWith("tail-")).length;
      // (of nothing that was there: it is told once, by the start that finds it, and has no side file)
      is(`${t.name}what is told of it${again}`, [tails, r.report.empty.map((e) => e.file)], [a.length + b.length + logs.length ? 1 : 0, empty && !again ? [name] : []]);
      is(`${t.name}what is stopped${again}`, says, [a, b, [...logs].sort()]);
      f.ok(stateOf(r as unknown as Full) === was, `${t.name}it counts as not made${again}: ${differ(stateOf(r as unknown as Full), was)}`);
      if (again === ", after another start") f.ok(r.compact() === "ok", `${t.name}a compaction`);
    }
    // a log that is made later is not stopped for it, whatever its number, name and place, in this run and in the next ones
    const later = new Two(E, t.emu.clone(), f, "later"), h = new Hand(opened(E, later.f, "l"), "l"), shut = (e: Real.Engine) => e.doubted().map((d) => d.log).sort(), before = shut(h.e);
    for (const name of ["N", "Z"]) f.ok(h.change(name, [make(`later-${name}`)]) === "ok" && h.commit("z", { [name]: [h.app(K1, 9)] }) === "ok", `${t.name}a log that is made later`);
    const seen = [before, shut(h.e), h.compact(), shut(opened(E, later.f, "l2")), shut(opened(E, later.f, "l3"))], want = [...logs].sort();
    is(`${t.name}the logs that are stopped once others were made`, seen, [want, want, "ok", want, want]);
    for (const n of t.f.list().filter((x) => x.startsWith("tail-"))) t.f.unlink(n);
    const { r, says } = run("e");
    is(`${t.name}without the side file`, says, [[], [], []]);
    f.ok(stateOf(r as unknown as Full) === was && goesOn(E, r, was) === null, `${t.name}it goes on from there`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// gate edges

/** Where one open file takes the place of another, an error at each call of the file system: one of the engine's own, before the call, as a full stack gives at any; or, where a file is closed, one of the disk, after which its number is no
 *  file's any more. And one as the next segment is noted (the call 0). Then the run is over, with each file closed, and once; nothing asks for what is not there; and the next start has what was answered */
function handsOver(E: Eng, f: Fails): void {
  type Inner = { fd: number; n: number; files: Map<number, unknown> };
  const ways: [string, (t: Two) => unknown][] = [
    ["a compaction", (t) => t.e.compact()],
    ["an append on a full disk", (t) => { t.emu.room = t.emu.used() + 100; return t.step("A", "x", { L: [app(K1, text(900), t.now)] }); }],
    ["a second fence of a run", (t) => t.e.fence(9)],
    ["a start", (t) => { t.e = new E.Engine(t.emu, optionsOf("new")); return t.e.fence(9); }],
  ];
  for (const [what, go] of ways) for (let k = what === "a second fence of a run" || what === "a start" ? 1 : 0, on = true; on; k++) {
    const t = prepared(E, f, `${what}, an error at the call ${k}, `), emu = t.emu as unknown as { run: (e: { op: string; arg: string }, go: () => unknown) => unknown }, { run } = emu, open = new Set<number>(), twice: string[] = [];
    if (what === "a start") t.e.close(); else open.add((t.e as unknown as Inner).fd);
    let n = 0, hit = "", armed = true;
    emu.run = (e, its) => {
      const now = armed && ++n === k;
      if (now) { hit = e.op; armed = false; }
      if (now && e.op !== "close") throw new RangeError("the stack is full");
      if (e.op === "close" && !open.delete(Number(e.arg))) twice.push(e.arg);
      const r = run.call(t.emu, e, its);
      if (e.op === "open") open.add(r as number);
      if (now) throw err("EIO");
      return r;
    };
    const was = (t.e as unknown as Inner).n;
    if (k === 0) { const { files } = t.e as unknown as Inner, set = files.set; files.set = () => { files.set = set; hit = "set"; throw new RangeError("the stack is full"); }; }
    const r = said(() => go(t)), its = t.e as unknown as Inner;
    armed = false; on = k === 0 || hit !== "";
    if (hit) {
      f.ok(r.startsWith("throws") && said(() => t.e.compact()).includes("the engine stopped"), `${t.name}${hit}: ${r}, and then ${said(() => t.e.compact())}`);
      f.ok(!said(() => plain([t.e.sizes(), t.e.full])).startsWith("throws"), `${t.name}${hit}: what counts is asked for, ${said(() => plain(t.e.sizes()))}`);
      f.ok(what === "a start" ? its.fd >= 0 || !open.size : open.has(its.fd), `${t.name}${hit}: the run's own file is ${its.fd}, and ${[...open].join()} are open`);
      if (hit === "set") f.ok(its.n === was + 1, `${t.name}the run is in the segment ${its.n}, after ${was}`);
    } else f.ok(!r.startsWith("throws"), `${t.name}${r}`);
    said(() => { t.e.close(); return ""; });
    f.ok(!open.size && !twice.length, `${t.name}${hit}: ${[...open].join()} are open after the end, and ${twice.join()} were closed twice`);
    emu.run = run; t.emu.room = Infinity;
    t.open();
    if (f.list.length) return;
  }
}
function gateEdges(E: Eng, f: Fails): void {
  // a file of a real folder that is cut, while it is open to append: never longer than it was
  const on = tmpDir("cut"); fs.mkdirSync(on);
  const real = new E.RealFS(on), long = (): number => real.read("a").length;
  real.create("a", Buffer.from("0123456789"));
  const fd = real.openAppend("a"), lengths = [20, 10, 6].map((n) => { real.cut("a", n); return long(); });
  f.ok(lengths.join() === "10,10,6" && real.read("a").toString() === "012345" && real.fstat(fd).size === 6, `a file of 10 bytes, cut at 20, 10 and 6, has ${lengths.join()}: ${real.read("a").toString()}`);
  real.close(fd);
  // the files that `readAt` keeps open: none is lost where it is not noted, or has no room in the memory, and one that is not closed keeps no other open
  {
    const open = new Set<number>(), { openSync, closeSync } = fs, names = ["a", "c", "d"], { reading } = real as unknown as { reading: Map<string, number> };
    for (const n of names.slice(1)) real.create(n, Buffer.from("0123456789"));
    fs.openSync = ((...a: Parameters<typeof openSync>) => { const n = openSync(...a); open.add(n); return n; }) as typeof openSync;
    fs.closeSync = (n) => { closeSync(n); open.delete(n); if (n === bad) throw err("EIO"); };
    let bad = -1;
    try {
      const whys = [said(() => real.readAt("c", 0, 2 ** 53)), (reading.set = () => { throw new RangeError("the stack is full"); }, said(() => real.readAt("c", 0, 3)))];
      delete (reading as Partial<typeof reading>).set;
      f.ok(whys.every((w) => w.startsWith("throws")) && !open.size, `a file that is read and not noted: ${whys.join("; ")}, and ${open.size} are open`);
      for (const n of names) real.readAt(n, 0, 3);
      bad = [...open][0]!;
      const r = said(() => { real.release(); return "released"; });
      f.ok(r.includes("EIO") && !open.size && !reading.size, `three files, and the disk fails as the first is closed: ${r}, and ${open.size} are open`);
    } finally { Object.assign(fs, { openSync, closeSync }); for (const n of open) closeSync(n); }
  }
  const none = said(() => { real.cut("b", 1); return "nothing"; }); f.ok(none.includes("ENOENT"), `a file that is not there is cut: ${none}`);
  Object.assign(E.SIZES, { portion: 700, room: 300 });
  handsOver(E, f);
  const stops = (what: string, t: Two, why: string) => { const r = said(() => opened(E, t.f, "z")); f.ok(r.startsWith("throws") && r.includes(why), `${what}: ${r}`); };
  // a second name that something else deleted: it is made again while the first one is there, and after that the bodies are gone
  const t = prepared(E, f, "a name is deleted, "), own = (n: number) => E.bodyName(n), [covered, open] = bodyFiles(t.f);
  f.ok(covered === 1 && open === 2, `${t.name}the names are ${bodyFiles(t.f).join()}`);
  t.f.unlink(own(open!)); t.open(); f.ok(bodyFiles(t.f).join() === "1,2", `${t.name}the one of the open segment: ${bodyFiles(t.f).join()}`);
  // (and a look, which changes nothing of the folder, reads the log as if it were there)
  t.f.unlink(own(open!));
  const look = t.e.look(); f.ok(look.log("L")!.pieces[0]!.records.count === 3 && bodyFiles(t.f).join() === "1", `${t.name}a look`);
  t.open();
  const lack = new Two(E, t.emu.clone(), f, "lack"); lack.f.unlink(own(covered!));
  stops("the bodies of a snapshot are gone", lack, "body-000001.viz is gone: 2 records of the logs have their bodies there");
  // On Windows a name that was deleted stays in the list until nobody has the file open, and nothing can be done with it. The first name stays as long, with the files of the log after it, at a compaction and at a start; then the second one is made again
  for (const by of ["a compaction", "a start"]) {
    const w = prepared(E, f, `a name on its way out, ${by}, `).open(), { emu } = w, name = own(2), { readAt, link, unlink, cut } = emu, no = (n: string): void => { if (n === name) throw err("EPERM"); }, all = (e: Real.Engine): string => `${stateOf(e as unknown as Full) === w.state} ${checks(e as unknown as Full).length}`;
    if (by === "a start") { emu.before = (ev) => { if (ev.op === "unlink" && ev.arg === E.segName(2)) throw new Error("killed"); }; f.ok(said(() => w.e.compact()) === "throws killed", `${w.name}the compaction is not killed`); emu.before = undefined; }
    Object.assign(emu, { readAt: (n: string, at: number, len: number) => { no(n); return readAt.call(emu, n, at, len); }, link: (a: string, b: string) => { no(b); link.call(emu, a, b); }, unlink: (n: string) => { no(n); unlink.call(emu, n); }, cut: (n: string, len: number) => { no(n); cut.call(emu, n, len); } });
    const e = by === "a start" ? opened(E, w.f, "w") : w.e, r = by === "a start" ? "ok" : said(() => e.compact()), there = emu.list().filter((n) => n.startsWith("log-")).join();
    f.ok(r === "ok" && e.failure === null && there === [2, 3, 4, ...(by === "a start" ? [5] : [])].map(E.segName).join() && e.kept === 2 && [...e.only.keys()].join() === "2" && !e.gone.size, `${w.name}${r}, ${e.kept} stay: ${there}`);
    Object.assign(emu, { readAt, link, unlink, cut }); emu.unlink(name);
    f.ok(said(() => e.compact()) === "ok" && e.kept === 0 && !e.only.size && bodyFiles(w.f).includes(2) && !emu.list().includes(E.segName(2)) && all(e) === "true 0" && all(opened(E, w.f, "x")) === "true 0", `${w.name}and once that program has closed it: ${emu.list().join()}, ${all(e)}`);
  }
  // every file of the log is gone but that one, and the newest of them alone
  const rest = new Two(E, t.emu.clone(), f, "rest"); for (const n of rest.f.list()) if (!/^body-/.test(n)) rest.f.unlink(n);
  const r = new E.Engine(rest.f, { nonce: "l" });
  f.ok(r.lost() === "body-000002.viz, a second name of log-000002.viz, is there, and neither that one nor any after it is", `what tells that the log is gone: ${r.lost()}`);
  // a body whose bytes are others: the one who asks is told, and everything else goes on
  const b = t.emu.bytes(own(covered!)), i = b.indexOf("The t\u00e9xt"); b[i]! ^= 1; t.emu.damage(own(covered!), b);
  f.ok(said(() => t.e.body("L", at(0))).includes("is not the one that was written") && t.e.failure === null, `a body with other bytes: ${said(() => t.e.body("L", at(0)))}`);
  f.ok(t.e.body("L", [0, 0, 0, 77]) === undefined && t.e.body("nolog", at(0)) === undefined, "no record is there");
  f.ok(said(() => t.e.compact()) === "ok" && said(() => { let w = t.e.tend(); for (let k = 0; w === "more" && k < 50; k++) w = t.e.tend(); return w; }) === "done", "the bodies are written again, but for that one");
  f.ok(said(() => t.e.body("L", at(0))).includes("is not the one") && plain(t.e.body("L", at(1))) === plain(text(200)) && plain(t.e.body("L", at(2))) === plain(text(250)), "it stays as it is, and the others are read");
  // what was still to be written again when the next compaction comes is not all that there is to do; and a file that the log needs all the same is left alone
  const w = prepared(E, f, "written again, ");
  f.ok(w.step("A", "x", { L: Array.from({ length: 6 }, () => app(K1, text(500), w.now)) }) === "ok", `${w.name}a step`);
  w.compact(); f.ok(w.e.tend() === "more", `${w.name}one frame, and more to come`);
  f.ok(w.step("A", "x", { L: [app(K2, text(900), w.now), app(K2, text(300), w.now)] }) === "ok" && w.change("L", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n): Change => ({ do: "leave", at: at(n), why: "age" }))) === "ok", `${w.name}the most of it leaves`);
  w.compact(); w.tend(); w.dense();
  w.emu.room = w.emu.used(); f.ok(w.step("A", "x", { L: [app(K1, 1, w.now)] }) === "full", `${w.name}the disk is full`); w.emu.room = Infinity;
  f.ok(w.step("A", "x", {}) === "ok" && w.e.tend() === "done", `${w.name}a file above the snapshot is written again`);
  // many starts, each with a file of its own that is short and of which the most is a body: they become one
  Object.assign(E.SIZES, { portion: 6000 });
  const s = prepared(E, f, "many starts, ");
  for (let k = 0; k < 4; k++) { s.open(); f.ok(s.step("A", "x", { L: [app(K1, text(2000), s.now)] }) === "ok", `${s.name}a step`); }
  const many = bodyFiles(s.f).length;
  s.compact(); s.tend(); s.dense();
  f.ok(s.step("A", "x", {}) === "ok" && many === 6 && bodyFiles(s.f).length === 1, `${s.name}${many} files of bodies, and ${bodyFiles(s.f).length} once they are written again`);
  Object.assign(E.SIZES, { portion: 700 });
  paid(E, f);
  // the open segment of a run whose first name is gone: a later run took it away, and the second name says nothing
  const u = prepared(E, f, "the first name goes, ");
  u.f.unlink(E.segName(2));
  f.ok(u.e.current() === false && u.step("A", "x", {}) === "fenced", `${u.name}the run is not fenced`);
  // a commit whose records say another generation than it: refused before anything is written, since the next start reads the one of the frame
  const other = prepared(E, f, "records of another generation, "), got = other.step("A", "x", { L: [app(K1, text(200), other.now)] }, { wrong: { its: 1 } });
  f.ok(got === "throws a commit of the generation 1 on a store with a log, whose record says 2", `${other.name}it is ${got}`);
  other.same("and nothing of it is there"); other.open(); other.end();
  // a log that no program of this version writes: a frame of a component that is not on record, and one that names another instance than its body
  const say = (x: string, of: number[], body: Record<string, unknown>) => { const q = prepared(E, f, "q"), n = `log-${String(2).padStart(6, "0")}.viz`, was = q.emu.bytes(n); q.emu.damage(n, Buffer.concat([was, E.placed(was.length, E.wideFrame(7, x, of, 1, [plain(body)], []).frame)])); return said(() => opened(E, q.f, "z")); };
  const body = { c: "z", clock: { now: 9000, next: 9000 }, g: 1, logs: [], nonce: "q1", of: 0 };
  for (const [what, x, of, more, why] of [["a whole one", "", [0], {}, ""], ["a component that is not on record", "", [5], { of: 5 }, "is of the component 5, and none has this number"], ["another instance", "x", [0], {}, 'is of "x" of the component 0 by its header, and of "" of 0 by its body'], ["another component", "", [1], {}, 'is of "" of the component 1 by its header'], ["another generation", "", [0], { g: 2 }, "a frame of generation 2 in a segment of generation 1"], ["another version", "x", [0], { x: "x", expect: 5, T: { state: { c: "z" } } }, "second-writer"], ["a log's count", "", [0, 0], { logs: [{ log: "L", seen: 1, sum: "0".repeat(64), changes: [] }] }, "second-writer"], ["a sum", "", [0, 0], { logs: [{ log: "L", seen: 3, sum: "0".repeat(64), changes: [] }] }, "the sum that a part names is not that of its changes"]] as [string, string, number[], Record<string, unknown>, string][]) {
    const got = say(x, of, { ...body, ...more });
    f.ok(why ? got.startsWith("throws") && got.includes(why) : !got.startsWith("throws"), `a log written by hand, ${what}: ${got.slice(0, 300)}`);
  }
  // A build from before the release of 0.2.0 named the log in the header too that the frame made, by the number that it was to get, and had "*" alone for too many. Such a frame is read, since its body says what it did. Damaged it is refused, with words: which
  // logs were there before it is not in it. The same of a side file that such a build made
  const n = E.segName(2), made = R.partOf("N", undefined, [make("i-N")], { gen: 1, c: "z" }).part, star = (b: Buffer): Buffer => {
    const end = b.indexOf(0x2e, 13), head = Buffer.from(b.subarray(0, end + 1).toString("latin1").replace(/,0,[\d,*]+\.$/, ",0,*."), "latin1"), text = b.subarray(end + 44, -43), sha = (...p: Buffer[]) => Buffer.from(createHash("sha256").update(Buffer.concat(p)).digest("base64url"), "latin1");
    return Buffer.concat([head, sha(head), text, sha(head, text)]);
  };
  for (const any of [false, true]) {
    const { frame } = E.wideFrame(7, "", [0, 1], 1, [plain({ ...body, logs: [made] })], []), its = any ? star(frame) : frame, form = any ? "\"*\" alone" : "the number of the log that it makes", said1 = (g: Two) => said(() => { const e = opened(E, g.f, "z"); return [e.logs().join(), e.doubted().length]; });
    const g = prepared(E, f, "g"), was = g.emu.bytes(n), at = Buffer.concat([was, E.placed(was.length, its)]), bad = Buffer.from(at); bad[bad.length - 60]! ^= 1;
    const whole = new Two(E, g.emu.clone(), f, "whole"); whole.emu.damage(n, at);
    f.ok(said1(whole) === "L,N,0", `an older header, ${form}: ${said1(whole)}`);
    const last = new Two(E, g.emu.clone(), f, "last"); last.emu.damage(n, bad);
    f.ok(said1(last).includes("from before the release of 0.2.0") && !last.f.list().some((x) => x.startsWith("tail-")), `an older header, ${form}, damaged: ${said1(last)}`);
    // (its side file: while the segment is there, and once a compaction has taken it away and the log is there by another frame)
    for (const later of [false, true]) {
      g.emu.create(`tail-2-${was.length}.viz`, bad.subarray(was.length));
      const r = said1(g);
      f.ok(r.includes(`tail-2-${was.length}.viz`) && r.includes("from before the release of 0.2.0"), `the side file of an older header, ${form}${later ? ", later" : ""}: ${r}`);
      g.f.unlink(`tail-2-${was.length}.viz`);
      if (!later) { g.open(); g.compact(); g.open(); }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// gate form

/** the hash of the files of the chain of gate `crash`, as the first version that had logs wrote them: one that writes others has another number of the format, and reads these (log-store.md 4).
 *  (Set again once, before any version had logs: `hprev` is the `hstate` of the commit before, item2-proof.md I2-F5 (a). The frames, their places and lengths stayed the same, and four hashes in them changed. And a second time,
 *  also before: the header of a frame names the logs alone that were there before it, so that a damaged one that makes a log stops nothing. With the number of the log that it makes put back into it the hash is the one before, 622cafd0...) */
const FORM = "c0f7df5f1c1cf79ded6466614c650f265cd8f77e7a711972f9c49a1b8f481fc5";
function gateForm(E: Eng, f: Fails): void {
  Object.assign(E.SIZES, { portion: 1200, room: 2048 });
  const t = new Two(E, new Emu(), f, "c"), files = new Map<string, Buffer>();
  // (each file as it was last, also when it is gone; the reserve is of random bytes, and the temporary files have another name later)
  t.emu.after = undefined;
  const { emu } = t, unlink = emu.unlink.bind(emu);
  emu.unlink = (name) => { files.set(name, emu.bytes(name)); unlink(name); };
  story(t, dies(emu));
  for (const n of emu.list()) files.set(n, emu.bytes(n));
  const all = [...files].filter(([n]) => !/^(ROOM|tmp)-/.test(n)).sort(([a], [b]) => (a < b ? -1 : 1)), types = new Set<number>();
  for (const [n, b] of all) if (/^(log|BASE)-/.test(n)) { f.ok(b.subarray(0, 4).toString("latin1") === "VIZ1", `${n} does not begin with the number of its format`); for (const fr of E.scan(b).frames) types.add(fr.type); }
  f.ok(plain([...types].sort()) === plain([1, 2, 3, 4, 5, 6, 7, 8, 9]), `the kinds of frames in it: ${[...types].sort().join()}`);
  const is = hashText(all.map(([n, b]) => `${n} ${b.toString("base64")}`).join("\n"));
  f.ok(is === FORM, `the files of a store with logs are not those of the version that wrote them first: ${is}`);
  // and a frame, byte by byte, by what log-store.md 4 says
  const log = files.get("log-000001.viz")!, wide = E.scan(log).frames.find((x) => x.type === 7 && x.x === "y")!, head = log.subarray(wide.start, log.indexOf(".", wide.start) + 1), b = log.subarray(wide.start + head.length + 43, wide.end - 43);
  const first = parseInt(b.subarray(0, 8).toString("latin1"), 16), texts = b.subarray(8 + first).toString("utf8");
  f.ok(head.toString("latin1") === `VIZ1\u0007${b.length.toString(16).padStart(8, "0")}${Buffer.from("y").toString("base64url")},0,0,1.`, `the header of a step on two logs: ${JSON.stringify(head.toString("latin1"))}`);
  f.ok(b.subarray(8, 8 + first).toString("utf8") === plain(wide.body) && texts === plain(text(900)) + plain(text(40)) + plain({ m: 1 }) && !plain(wide.body).includes("The t\u00e9xt"), "its body: the length of the first part, that part, and the texts of its records behind it");
}

// ---------------------------------------------------------------------------------------------------------------

type Gate = (E: Eng, f: Fails) => void | Promise<void>;
const GATES: [string, Gate][] = [["model", gateModel], ["crash", gateCrash], ["full", gateFull], ["back", gateBack], ["fence", gateFence], ["parts", gateParts], ["edges", gateEdges], ["form", gateForm]];
const REAL: [string, Gate][] = [["killed", gateKilled]];

// ---------------------------------------------------------------------------------------------------------------
// gate killed

/** the run that is killed: it appends, makes room, writes all anew and the bodies again, and prints each answer as it has it: the number of the step, and the version and the end of the log */
function kid(E: Eng, dir: string, nonce: string): void {
  Object.assign(E.SIZES, { portion: 1 << 14, room: 1 << 14 });
  const e = opened(E, new E.RealFS(dir), nonce);
  let now = e.times().least, n = 0;
  const clock = (): R.Clock => ({ now: ++now, next: now + 1000 }), say = (what: string) => fs.writeSync(1, `${what}\n`);
  const keeps = (r: CommitResult) => { if (r !== "ok") { say(`end ${r}`); process.exit(3); } };
  if (!e.log("L")) keeps(e.change(e.last(), { c: `${nonce}.${++n}`, clock: clock(), log: R.partOf("L", undefined, [make("i")], { gen: e.last(), c: `${nonce}.${n}` }).part }));
  say("ready");
  for (let k = 0; ; k++) {
    const D = e.read("x"), v = (D.state?.v ?? 0) + 1, log = e.log("L")!, p = log.pieces[0]!, c = `${nonce}.${++n}`, t = clock(), old = p.records.count > 40 ? [...p.records.from(0)].slice(0, 20) : [];
    const made = R.partOf("L", log, [...old.map((r): Change => ({ do: "leave", at: r.at, why: "room" })), app(K1, { v, text: "t".repeat((v * 97) % 900) }, t.now)], { gen: e.last(), c, by: { x: "x", v } });
    keeps(e.commit("x", v - 1, e.last(), R.prepare(specOf(D, c, e.last(), { payload: { v }, logs: [made], clock: t }))));
    say(`ok ${v} ${p.end + 1}`);
    if (k % 7 === 6) { keeps(e.compact() === "fenced" ? "fenced" : "ok"); while (e.tend() === "more") /* until none is half empty */; }
  }
}
async function gateKilled(E: Eng, f: Fails): Promise<void> {
  const dir = tmpDir("killed"), rnd = numbers(7), rounds = quick ? 6 : 40;
  fs.mkdirSync(dir);
  let last = 0, steps = 0;
  for (let k = 1; k <= rounds; k++) {
    const p = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "--child", dir, `k${k}`], { stdio: ["ignore", "pipe", "inherit"] }), lines: string[] = [];
    let rest = "";
    const ready = new Promise<void>((go) => { p.stdout.on("data", (d: Buffer) => { const all = (rest + d.toString("latin1")).split("\n"); rest = all.pop()!; lines.push(...all); if (lines.includes("ready")) go(); }); p.on("exit", () => go()); });
    const over = new Promise<void>((go) => p.on("close", () => go()));
    await ready; await new Promise((r) => setTimeout(r, 5 + rnd(250)));
    p.kill("SIGKILL"); await over;
    const said = lines.filter((l) => l.startsWith("ok ")).map((l) => Number(l.split(" ")[1])), answered = said.at(-1) ?? last;
    if (!f.ok(lines.includes("ready") && !lines.some((l) => l.startsWith("end")), `round ${k}: ${lines.slice(-2).join("; ")}`)) return;
    const e = opened(E, new E.RealFS(dir), `r${k}`), v = e.version("x"), log = e.log("L")!, bad = checks(e as unknown as Full), piece = log.pieces[0]!;
    f.ok(v >= answered && v <= answered + 1 && piece.end === v && !bad.length && !e.quarantined().length, `round ${k}: ${answered} steps were answered; the version is ${v}, and the log's end ${piece.end}; ${bad.join("; ")}`);
    for (const r of piece.records.from(0)) { const b = e.body("L", r.at) as { v: number; text: string }; f.ok(b.v === r.at[3] + 1 && b.text === "t".repeat((b.v * 97) % 900), `round ${k}: the record ${r.at[3]} has another body: ${plain(b).slice(0, 80)}`); }
    const own = bodyFiles(new E.RealFS(dir) as unknown as Emu), used = [...places(e).keys()].sort((a, b) => a - b);
    f.ok(plain(own) === plain(used), `round ${k}: the second names ${own.join()}, and bodies in ${used.join()}`);
    e.close();
    steps += v - last; last = v;
    if (f.list.length) return;
  }
  f.ok(steps > rounds * 5, `only ${steps} steps in ${rounds} rounds`);
  f.notes.push(`${rounds} runs killed, ${steps} steps`);
}

// ---------------------------------------------------------------------------------------------------------------
// what an opening costs (log-store.md 3): a log of `n` records on a real folder

function measure(E: Eng, n: number): void {
  const dir = tmpDir("measure"), cpu = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; }, mb = (b: number) => `${(b / 1024 / 1024).toFixed(0)} MiB`;
  const clock = () => [performance.now(), cpu()] as const, ms = ([a, b]: readonly [number, number]) => `${(performance.now() - a).toFixed(0)} ms (${(cpu() - b).toFixed(0)} of the processor)`;
  fs.mkdirSync(dir);
  let e = opened(E, new E.RealFS(dir), "m"), t = clock(), now = 1;
  const each = 1000, body = "b".repeat(200), put = (changes: (log: R.LogState | undefined) => Change[]) => {
    const log = e.log("L"), c = `m.${++now}`, r = e.change(1, { c, clock: { now, next: now }, log: R.partOf("L", log, changes(log), { gen: 1, c }).part });
    if (r !== "ok") throw new Error(r);
  };
  put(() => [{ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: { ...LIMITS, room: { bytes: 1e12, policy: "oldest" } } }]);
  for (let k = 0; k < n; k += each) put(() => Array.from({ length: Math.min(each, n - k) }, (_, i) => app(`k${(k + i) % 1000}`, { n: k + i, body }, now)));
  console.log(`${n} records of ${body.length} characters, ${each} in a frame: ${ms(t)}`);
  const size = () => mb(fs.readdirSync(dir).filter((x) => !/^(body|tmp)-/.test(x)).reduce((s, x) => s + fs.statSync(path.join(dir, x)).size, 0));
  const open = (what: string) => {
    e.close(); e = undefined as never; (globalThis as { gc?: () => void }).gc?.();
    const was = process.memoryUsage().heapUsed;
    t = clock(); e = opened(E, new E.RealFS(dir), `o${now}`);
    const all = ms(t), bad = R.checkLog("L", e.log("L")); if (bad.length) throw new Error(bad.join());
    (globalThis as { gc?: () => void }).gc?.();
    console.log(`${what} (${size()}): ${all}; ${mb(process.memoryUsage().heapUsed - was)} of memory`);
    const things = [...e.log("L")!.pieces[0]!.records.from(0)];
    t = clock(); for (const r of things) hashText(plain([["record", ...r.at], r]));
    console.log(`  of it, the texts and hashes of ${things.length} records: about ${ms(t)}`);
    t = clock(); for (let i = 0; i < 1000; i++) R.checkLog("L", e.log("L"));
    console.log(`  the check of the log, which an opening and each append ask: ${((performance.now() - t[0]) / 1000).toFixed(4)} ms`);
  };
  open("an opening from the frames");
  t = clock(); e.compact(); console.log(`a compaction: ${ms(t)}`);
  t = clock(); let k = 0; while (e.tend() === "more") k++; console.log(`the bodies written again in ${k} frames: ${ms(t)}`);
  open("an opening from the snapshot");
  const all = e.log("L")!.pieces[0]!, ats = Array.from({ length: 2000 }, (_, i) => all.records.get((i * 7919) % n)!.at);
  t = clock(); for (const at of ats) e.body("L", at); console.log(`${ats.length} bodies, each read by its position: ${ms(t)}`);
  e.close();
}

async function main(): Promise<number> {
  const every = [...GATES, ...REAL];
  checkArgs(["quick", "no-mutants", "real"], { gate: every.map(([n]) => n), mutant: MUTATIONS.map((m) => m.name), shard: /^[1-9]\d*\/[1-9]\d*$/, measure: /^[1-9]\d{0,6}$/ });
  const only = argOf("gate"), one = argOf("mutant"), none = process.argv.includes("--no-mutants"), t0 = performance.now();
  if (one && none) throw new Error("--mutant and --no-mutants exclude each other");
  const shard = argOf("shard"), all = one || none ? [] : MUTATIONS.filter((m) => !only || m.gate === only), part = shard && all.length ? partOf(all, shard) : undefined, list = one ? MUTATIONS.filter((m) => m.name === one) : part?.list ?? all;
  if (shard && one) throw new Error("--shard takes a part of the gates and of the mutations, and --mutant names one");
  spread = shard ? shard.split("/").map(Number) : null;
  // (the package as it is built, since tsx gives each small function its name again wherever it is made)
  if (argOf("measure")) return measure(await import(pathToFileURL(path.join(here, "..", "dist", "runtime", "store", "engine", "index.js")).href) as Eng, Number(argOf("measure"))), 0;
  let failed = 0;
  const attempt = async (E: Eng, g: Gate) => { const f = new Fails(); try { await g(E, f); } catch (e) { f.list.push(`throws: ${(e as Error).stack ?? String(e)}`); } return f; };
  if (!one) {
    console.log("the engine's code:");
    for (const [n, g] of [...GATES, ...(process.argv.includes("--real") || only ? REAL : [])].filter(([n]) => (!only || n === only) && (!spread || spread[0] === 1 || ["model", "full", "back"].includes(n)))) {
      const t = performance.now(), f = await attempt(await load(), g);
      console.log(`  ${f.list.length ? "FAIL" : "ok  "} ${n} (~${((performance.now() - t) / 1000).toFixed(1)} s)${(f.list.length ? f.list : f.notes).map((x) => `\n         ${x.slice(0, 1500)}`).join("")}`);
      if (f.list.length) failed++;
    }
  }
  spread = null;
  if (list.length) console.log("the mutations; each must fail the gate it names:");
  for (const mu of list) {
    const { list: fails } = await attempt(await load(mu), GATES.find(([n]) => n === mu.gate)![1]), broken = fails.some((x) => /\b(ReferenceError|SyntaxError)\b/.test(x)), bad = broken || !fails.length;
    console.log(`  ${bad ? "FAIL" : "ok  "} ${mu.name}: ${mu.what}: ${broken ? "it cannot run" : bad ? `survives gate ${mu.gate}` : `fails ${mu.gate}`}`);
    if (fails.length) console.log(`         ${mu.gate}: ${fails[0]!.slice(0, 300).replace(/\n/g, " ")}`);
    if (bad) failed++;
  }
  console.log(failed ? `log-engine: ${failed} FAILED` : `log-engine: ${passed({ gate: only, code: !one, mutants: list.length, one, ...(part && { part: { ...part, of: all.length } }) })}${shard ? ` (the part ${shard} of the cases)` : ""} (~${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return failed ? 1 : 0;
}
let code = 1;
if (process.argv[2] === "--child") kid(await load(), process.argv[3]!, process.argv[4]!);
try { code = await main(); } catch (e) { console.error(e); } finally { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); }
process.exit(code);
