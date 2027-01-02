// Milestone M5 of docs/design/durable-proof.md (section 9): the gates of the storage engine,
// src/runtime/store/engine/ (section 6, with the fencing layout of docs/design/durable-op6.md section 4, and the lock of
// section 7). Each gate runs on the engine's code as it is, and on each mutation of G6 that M5's code carries (and a
// few beyond G6); every gate must pass on the code, and every mutation must fail the gate that its row names.
//
//   g3       G3: the engine against the reference model (memory.ts) on seeded random sequences of operations (commit:
//            ok, conflict on the version or the generation, fenced, a transaction that throws, an instance id no frame
//            carries exactly; read; list; outbox;
//            fence; compaction; stop records; a restart of the process, with and without a clean stop, after which
//            recovery must give the reference model's store), on the emulated file system and on the real one (where
//            opening a missing file to append must answer ENOENT);
//   g4       G4: a workload of two runs (the first dies between a commit's append and its `fdatasync`; the second
//            recovers, commits, compacts, writes a stop record and stops cleanly), crashed before every file operation:
//            every subset of the unsynced directory operations up to a bound, every length and every subset of the
//            unsynced 512-byte sectors up to a bound (Emu.images); recovery must give the reference model after a
//            prefix of the submitted commits that contains every acknowledged one, and never stop. It may quarantine
//            an instance only when the crash tore the last frame and that frame is a COMMIT of a commit not
//            acknowledged (the false alarm of OP-7 that EO admits). The workload's long instance id makes headers meet
//            sector boundaries (the filler of 6.3). Without `--quick`, recovery is crashed too, at every operation of a sample, and
//            recovered again. Then damage after the `fsync` (6.5 step 3, OP-7): the last acknowledged frame whole with
//            a failing hash quarantines its instance (also after another restart and a compaction: the side file);
//            cut short, it is dropped with a notice; a damaged frame followed by a valid one, a damaged header, and
//            damage inside a sealed part stop recovery;
//   g8lock   G8, the lock: starters racing on a stale LOCK-1, as a search over the states of the emulated
//            directory: two starters with every interleaving of their file operations, three with every interleaving
//            of at most 3 preemptions (1 with `--quick`); judgments of death all right or all wrong: no two hold one
//            generation (Lemma G0), and with right judgments at most one owner (section 7, the Claim);
//   g8fence  G8, fencing: first, two first fences on an empty directory, either paused at every file operation while
//            the other runs (one store id, which recovery reads); two overlapping fences paused at every pair of their
//            file operations, the directory crashed there (no gap in the log of any image); three runs alive at once, a writer paused
//            within a commit and two starts, each paused at every file operation (the last one is never refused, and has each
//            commit that was answered); then a writer of generation 1 (commits, checks, a
//            compaction) and a new run of generation 2 (lock, fence and seal, reads, commits, two compactions, so that
//            the name of the segment after the writer's is free again), the writer paused at every file operation and the new run
//            at every one of its own: every frame the writer appends is within a seal exactly when it was appended
//            before the new run's read that fixed the seal (Lemma E3; SA2g), every commit answered `ok` is within a
//            seal (E2 (a)), a check that passes came before that read and one after it is fenced (K6), the new run
//            reads exactly the frames within the seal, and a recovery gives the reference model, both when the writer
//            is done and the new run paused after its fence (the void frames still on disk) and when both are done;
//   edges    what the random runs above do not meet, one case each: the store used and recovered again after a torn
//            tail and after a clean stop; a recovery that quarantines, crashed at every operation; an error of the file
//            system at each operation of a commit, a check, a compaction and a fence (the engine stops: nothing after
//            it is answered); a log altered by hand for each refusal of recovery; a key twice in one transaction;
//            instance ids of 0, 8, 255 and 256 bytes; the clean-up of a compaction cut short, in increasing order; a
//            compaction and a fence met by another run; a segment another wrote to; an operation after `close`; the
//            sync calls of the real file system, and a name it cannot `stat`;
//   texts    5.6 and 6.3: the bytes of the files are the frames of the canonical text of each commit and each snapshot (the
//            definition written again in test/texts.ts), and the files of a fixed chain of three runs are, commit by commit,
//            those of the versions before; a log whose frames are whole and hold JSON that is not canonical checks and goes
//            on as the canonical one, and one with a damaged record gives the breach it gave;
//   g5real   G5, with `--real`: a child process committing on a real directory, killed (SIGKILL; TerminateProcess
//            on Windows) at random moments, then recovery in this process: the reference model after a prefix that
//            contains every commit the child acknowledged;
//   g8real   G8, with `--real`: child processes racing to take the lock of a stale LOCK-1 on a real directory (no two
//            hold one generation, at most one owner), and a child writing while this process takes over and fences it
//            (its commits are answered `fenced`, every one it acknowledged is in the fencing run's read).
//
//   tsx test/durable-engine.ts [--quick] [--real] [--gate NAME] [--mutant NAME | --no-mutants]
// With --quick (part of `npm test`), the gates run fewer cases. A mutation runs against the gate that its row names. The
// real-process gates run only with --real (or when named by --gate). The exit code is 1 when a gate fails on the code, or
// a mutation passes its gate or cannot run (with --gate, all of them run against that one, and another gate's mutation that
// survives it is reported, not failed). An unknown --gate or --mutant, or --mutant with --no-mutants, is an
// error.
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkArgs, passed } from "./durable-args.js";
import { canonical, check, MemoryStore, commitId, outboxKey, partOf, prepare, sizeOf, type Change, type CommitRecord, type Json, type OutboxEntry, type RecordKey, type Snapshot, type Store, type Txn } from "../src/runtime/store/index.js";
import type * as Real from "../src/runtime/store/engine/index.js";
import { Emu, SECTOR, step, type ActorFS, type Entry, type Rec } from "./durable-engine-fs.js";
import { checkNames } from "./names.js";
import { NOT_CANONICAL, chainSpec, hashText, plain, readAgain } from "./texts.js";

type Eng = typeof Real;
const here = path.dirname(fileURLToPath(import.meta.url));
const storeDir = path.join(here, "..", "src", "runtime", "store");
const quick = process.argv.includes("--quick");
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };

// ---------------------------------------------------------------------------------------------------------------
// The mutations of G6 that M5's code carries, and a few beyond G6. Each is a text of src/runtime/store/engine/
// replaced in a copy of src/runtime/store/.

interface Mutation { name: string; gate: string; what: string; file: string; from: string; to: string; more?: [string, string][] }
const MUTATIONS: Mutation[] = [
  { name: "recovered-as-written", gate: "texts", what: "5.6 (CT): a record of the log is taken with the text the file has, canonical or not", file: "../memory.ts", from: "    recs.set(k, canonical(one));", to: "    recs.set(k, JSON.stringify(one));" },
  { name: "recovered-no-version", gate: "texts", what: "2.3: the register that recovery writes has no version beside it", file: "../memory.ts", from: "i.v = S.v; }", to: "}" },
  { name: "applied-from-caller", gate: "texts", what: "2.3: the index takes the caller's transaction, read again after its frame is durable", file: "engine.ts", from: "this.idx.apply(x, t);", to: "apply(this.idx, x, T);" },
  { name: "engine-asked-once", gate: "texts", what: "2.3: a commit that an accessor of T made while T was read is not seen, and the log holds two on one version", file: "engine.ts", from: "    if (since) return since;\n", to: "" },
  { name: "engine-key-again", gate: "texts", what: "2.3: a key that the store holds is not refused before its frame is written", file: "engine.ts", from: "    idx.checkNew(x, t);\n", to: "" },
  { name: "framed-from-caller", gate: "texts", what: "2.3: the frame takes the caller's transaction, read again after what the index takes", file: "engine.ts", from: "commitBody(x, expect, g, this.o.nonce, t)", to: "[canonical({ x, expect, g, nonce: this.o.nonce, T } as unknown as Json)]" },
  { name: "pieces-as-arguments", gate: "texts", what: "2.3: the pieces of a frame are given to a function as arguments, whose number is bounded", file: "frame.ts",
    from: "sha(head, bs)]);", to: "((...ps: Uint8Array[]) => sha(head, ps))(...bs)]);" },
  { name: "unlink-error-swallowed", gate: "edges", what: "an error of a deletion (a compaction's, a fence's) ignored, and the engine goes on (6.4)", file: "engine.ts",
    from: "      if (codeOf(e) !== \"ENOENT\" && codeOf(e) !== \"EPERM\") throw e;", to: "      /* any error */" },
  { name: "fence-after-close", gate: "edges", what: "a fence taken by a closed engine (it writes a segment to the log)", file: "engine.ts",
    from: "    if (this.broken || this.closed) this.usable();", to: "    if (this.broken) this.usable();" },
  { name: "look-in-place", gate: "look", what: "4.7: a look fences the directory itself", file: "engine.ts", from: "copy = new Engine(files, {", to: "copy = new Engine(this.fs, {" },
  { name: "look-changed-log", gate: "look", what: "4.7: a look whose log changed answers a store that is empty", file: "engine.ts", from: "if (copy.fence(Number.MAX_SAFE_INTEGER) !== \"ok\") throw", to: "if (copy.fence(Number.MAX_SAFE_INTEGER) === undefined as never) throw" },
  { name: "look-says-damage", gate: "look", what: "4.7: a look calls a good log damaged, of which files were made or went while it was read", file: "engine.ts", from: "if (e instanceof EngineError && files.moved(OF_LOG)) throw changed(); ", to: "" },
  { name: "look-hides-damage", gate: "look", what: "4.7: a look says of a damaged store at rest that its log changed", file: "engine.ts", from: "&& files.moved(OF_LOG)", to: "" },
  { name: "look-moved-by-others", gate: "look", what: "4.7: a file that is not of the log hides the damage of it", file: "engine.ts", from: "files.moved(OF_LOG)", to: "files.moved(/^/)" },
  { name: "look-after-close", gate: "look", what: "4.7: a look of a closed engine taken", file: "engine.ts", from: "  look(of?: string): MemoryStore {\n    if (this.closed || this.broken) this.usable();\n", to: "  look(of?: string): MemoryStore {\n" },
  { name: "look-after-error", gate: "look", what: "4.7: a look of an engine that stopped at an error taken", file: "engine.ts", from: "  look(of?: string): MemoryStore {\n    if (this.closed || this.broken) this.usable();\n", to: "  look(of?: string): MemoryStore {\n    if (this.closed) this.usable();\n" },
  { name: "look-calls-damage", gate: "look", what: "4.7: a look whose log changed calls it damaged", file: "engine.ts", from: "    const files = new CopyFS(this.fs), copy = new Engine(files, { nonce: this.o.nonce, copy: true }), changed = (): Error => new LogChanged();\n", to: "    const files = new CopyFS(this.fs), copy = new Engine(files, { nonce: this.o.nonce, copy: true }), changed = (): Error => new Error(\"a look: the log changed while it was read\"), was = this.fs.list().join();\n    copy.fence(Number.MAX_SAFE_INTEGER - 1);\n    if (this.fs.list().join() !== was) throw damage(\"the log is damaged\");\n" },
  { name: "look-read-upwards", gate: "look", what: "4.7: a look reads a segment before the seals of it, and calls a good log damaged", file: "engine.ts", from: "for (const k of [...ns].reverse()) {", to: "for (const k of ns) {" },
  { name: "look-any-change", gate: "look", what: "4.7: a look throws at every change of the directory", file: "engine.ts", from: "    const files = new CopyFS(this.fs), copy = new Engine(files, { nonce: this.o.nonce, copy: true }), changed = (): Error => new LogChanged();\n", to: "    const files = new CopyFS(this.fs), copy = new Engine(files, { nonce: this.o.nonce, copy: true }), changed = (): Error => new Error(\"a look: the log changed while it was read\"), was = this.fs.list().join();\n    copy.fence(Number.MAX_SAFE_INTEGER - 1);\n    if (this.fs.list().join() !== was) throw new Error(\"a look: the log changed while it was read\");\n" },
  { name: "look-no-generation", gate: "look", what: "4.7: a look gives snapshots of the generation 0", file: "engine.ts", from: "    if (F) copy.idx.fence(F);\n", to: "" },
  { name: "look-own-generation", gate: "look", what: "4.7: a look gives the generation of its own fence", file: "engine.ts", from: "    if (F) copy.idx.fence(F);\n", to: "    if (F) copy.idx.fence(copy.F);\n" },
  { name: "no-version-check", gate: "g3", what: "no version check in the engine (6.4 step 1, SA2)", file: "engine.ts",
    from: "if (idx.version(x) !== expect || g !== this.F) return \"conflict\";", to: "if (g !== this.F) return \"conflict\";" },
  { name: "no-dir-fsync", gate: "g4", what: "no directory fsync after a new segment (6.4)", file: "engine.ts",
    from: "private syncNewSegment(): void { this.fs.syncDir(); }", to: "private syncNewSegment(): void { }" },
  { name: "lock-rename", gate: "g8lock", what: "the lock taken over by rename (the first draft of section 7)", file: "lock.ts",
    from: "    const g = Math.max(top, o.above ?? 0, ...names.map((n) => (n.endsWith(\".released\") ? leftover(n) : 0))) + 1;\n", to: "    if (top > 0) fs.rename(lockName(top), `${lockName(top)}.${o.nonce}.old`);\n    const g = Math.max(top, 1);\n" },
  { name: "no-next-check", gate: "g8fence", what: "the writer's check of its next segment removed (durable-op6.md 4.3)", file: "engine.ts",
    from: "if (this.fs.exists(segName(this.n + 1))) return this.fenced();", to: "" },
  { name: "no-R1-commit", gate: "g8fence", what: "R1 removed from the commit: the generation is not compared", file: "engine.ts",
    from: "if (g < this.F) return \"fenced\"; // R1: a generation below the store's\n    if (idx.version(x) !== expect || g !== this.F) return \"conflict\";",
    to: "if (idx.version(x) !== expect) return \"conflict\";" },
  { name: "no-R1-seal", gate: "g8fence", what: "R1 removed from recovery: frames beyond a seal are taken (durable-op6.md 4.4)", file: "engine.ts",
    from: "if (f.end > L) break; // beyond the seal: void (R1)", to: "// beyond the seal: taken (the mutation)" },
  { name: "no-R2", gate: "g8fence", what: "R2 removed from the engine: a read does not do the writer's check, so K6 cannot see a fence", file: "engine.ts",
    from: "if (this.F === this.g) this.guard(() => this.writerCheck());", to: "" },
  { name: "no-R5", gate: "g8fence", what: "R5 removed from the fence: the log is read before the next segment is created", file: "engine.ts",
    from: "const next = this.createNext(h); // the next segment, created exclusively\n    if (!next) return \"fenced\";\n    const log = this.readLog();",
    to: "const log = this.readLog();\n    const next = this.createNext(h);\n    if (!next) return \"fenced\";" },
  { name: "log-read-upwards", gate: "g8fence", what: "recovery reads a segment before the seals of it, and a run that wrote on in it meanwhile makes the next start find damage (durable-op6.md 4.4)", file: "engine.ts",
    from: "for (const k of [...ns].reverse()) {", to: "for (const k of ns) {" },
  { name: "no-nlink", gate: "g8fence", what: "beyond G6: the writer's check without the link count (FS2)", file: "engine.ts",
    from: "if (st.nlink < this.links || st.size !== this.size + this.scrap) return this.fenced();", to: "if (st.size !== this.size) return this.fenced();" },
  { name: "no-fdatasync", gate: "g4", what: "beyond G6: no fdatasync on the commit path (6.4 step 4)", file: "engine.ts",
    from: "this.fs.fdatasync(this.fd); // step 4", to: "// step 4 (the mutation)" },
  { name: "no-seal-sync", gate: "g8fence", what: "beyond G6: the fencing run does not make the segment it seals durable (durable-op6.md 4.2)", file: "engine.ts",
    from: "try { this.fs.fdatasync(sfd); } finally { this.fs.close(sfd); }", to: "this.fs.close(sfd);" },
  { name: "no-quarantine", gate: "g4", what: "beyond G6: a whole last frame that fails its hash is dropped as torn (6.5 step 3)", file: "engine.ts",
    from: ") this.sideFile(`tail-${s.n}-${s.bad}.viz`, tail, h);", to: ") notices.push(\"dropped\");" },
  { name: "no-damage-stop", gate: "g4", what: "beyond G6: damage inside the log is classified as a last frame (6.5 step 3)", file: "engine.ts",
    from: "if (validAfter(s.buf, s.bad)) throw damage(", to: "if (false) throw damage(", more: [["if (after >= 0) throw damage(", "if (false) throw damage("]] },
  { name: "no-second-listing", gate: "g8lock", what: "beyond G6: the lock without its second listing (section 7)", file: "lock.ts",
    from: "if (highest(fs.list()) > g) {", to: "if (false) {" },
  { name: "no-roll-check", gate: "g8fence", what: "beyond G6: compaction rolls with no writer's check before it and no check after the link (Lemma E2)", file: "engine.ts",
    from: "if (!this.writerCheck()) return \"fenced\"; // the roll's check, before it", to: "",
    more: [["if (!this.stillNamed()) { this.shut(\"made\"); this.drop(tmp); return this.fenced(), \"fenced\"; }", ""],
      ["if (top(this.fs.list(), BASE_RE) >= k) { this.shut(\"made\"); return -1; }", ""]] },
  { name: "header-crosses", gate: "g4", what: "beyond G6: a frame's header may cross a sector boundary (no filler before it, 6.3)", file: "frame.ts",
    from: "if (headLen(frame) > rem) return", to: "if (false) return" },
  { name: "instance-unbounded", gate: "g4", what: "beyond G6: a header with an instance longer than a writer writes is taken for a cut one (6.5 step 3)", file: "frame.ts",
    from: "if (n - off - FIXED > NAME) return { kind: \"bad-header\" };", to: "" },
  { name: "instance-end-damaged", gate: "g4", what: "beyond G6: a whole header whose instance has no end is taken for a cut one (6.5 step 3)", file: "frame.ts",
    from: "if (b[n] !== END) return { kind: \"bad-header\" };", to: "if (b[n] !== END) return { kind: \"short\" };" },
  { name: "cut-hash-unchecked", gate: "g4", what: "6.5 step 3: a header cut within its hash is taken for one that a writer cut, whatever is there of it", file: "frame.ts",
    from: "if (!sha(head).subarray(0, its.length).equals(its)) return { kind: \"bad-header\" };\n  if (its.length < HASH) return { kind: \"short\" };", to: "if (its.length < HASH) return { kind: \"short\" };\n  if (!sha(head).equals(its)) return { kind: \"bad-header\" };" },
  { name: "body-length-unchecked", gate: "g4", what: "6.3: a length of the body that is no eight hexadecimal digits is taken in a header that is cut", file: "frame.ts",
    from: "if (!/^[0-9a-f]{8}$/.test(digits)) return { kind: \"bad-header\" };", to: "" },
  { name: "name-to-the-terminal", gate: "edges", what: "6.5: the text of a store that is refused has the control characters of an instance's name", file: "engine.ts",
    from: "super(plain(`${kind}: ${message}`))", to: "super(`${kind}: ${message}`)" },
  { name: "no-link-barrier", gate: "g8fence", what: "beyond G6: a new segment linked before the entries its run listed are durable (no directory fsync before the link)", file: "engine.ts",
    from: "this.fs.syncDir(); // the barrier:", to: "// (the mutation) the barrier:" },
  { name: "store-id-kept", gate: "g8fence", what: "beyond G6: a first fence keeps the store id it drew across its attempts", file: "engine.ts",
    from: "let G = 0, store = \"\";", to: "let G = 0;",
    more: [["for (let attempt = 0; ; attempt++) {\n      if (attempt > 64) throw new Error(\"fence: the segments kept changing\");",
      "let store = this.storeId;\n    for (let attempt = 0; ; attempt++) {\n      if (attempt > 64) throw new Error(\"fence: the segments kept changing\");"],
      ["G = s.g; store = s.store; had", "G = s.g; store ||= s.store; had"], ["store = b.store; had", "store ||= b.store; had"]] },
  { name: "no-id-check", gate: "g3", what: "beyond G6: the engine does not check the instance id before it writes (6.3)", file: "engine.ts",
    from: "checkInstance(x);\n    const t = takeTxn", to: "const t = takeTxn" },
  // each fails the gate edges (or g4)
  { name: "seal-over-torn-tail", gate: "g4", what: "a segment sealed at the end of its torn tail, not of its whole frames (its next recovery stops for ever)", file: "engine.ts",
    from: "{ seg: s.n, len: valid.get(s.n)! }", to: "{ seg: s.n, len: s.buf.length }" },
  { name: "side-file-after-seal", gate: "edges", what: "6.5 step 3: the side file of a quarantine written after the seal (a crash between them loses the only copy, and the instance is served)", file: "engine.ts",
    from: ") this.sideFile(`tail-${s.n}-${s.bad}.viz`, tail, h);", to: ") later.push(() => this.sideFile(`tail-${s.n}-${s.bad}.viz`, tail, h));",
    more: [["for (const s of toSeal.reverse()) {", "const later: (() => void)[] = [];\n    for (const s of toSeal.reverse()) {"], ["    this.syncNewSegment();\n    // the index: the snapshot", "    this.syncNewSegment();\n    for (const l of later) l();\n    // the index: the snapshot"]] },
  { name: "io-error-goes-on", gate: "edges", what: "6.4: an error of the file system does not stop the engine (after a failed fdatasync it goes on answering)", file: "engine.ts",
    from: "catch (e) { this.broken ??= e; throw e; }", to: "catch (e) { throw e; }" },
  { name: "recovery-version-unread", gate: "edges", what: "6.5: a COMMIT that does not follow the version before it taken", file: "engine.ts", from: "if (idx.version(b.x) !== b.expect) throw", to: "if (false) throw" },
  { name: "recovery-commit-generation-unread", gate: "edges", what: "6.5: a COMMIT of another generation than its segment's taken", file: "engine.ts", from: "if (b.g !== sg) throw damage(`${segName(s.n)}: a COMMIT", to: "if (false) throw damage(`${segName(s.n)}: a COMMIT" },
  { name: "recovery-generation-order-unread", gate: "edges", what: "E1: a segment of a generation below the one before it taken", file: "engine.ts", from: "if (b.g < G) throw", to: "if (false) throw" },
  { name: "recovery-store-unread", gate: "edges", what: "2.2: a segment of another store taken", file: "engine.ts", from: "if (store && b.store !== store) throw", to: "if (false) throw" },
  { name: "recovery-gap-unread", gate: "edges", what: "6.5: a log with a segment missing taken", file: "engine.ts", from: "if (ns.some((k, i) => k !== M + 1 + i)) {", to: "if (false) {" },
  { name: "recovery-base-unread", gate: "edges", what: "6.6: a snapshot that is not whole taken", file: "engine.ts",
    from: "if (bad !== buf.length || frames[0]?.type !== FT.SNAP || head!.M !== m || frames.length !== head!.count + 1 || frames.slice(1).some((f) => f.type !== FT.BASE && f.type !== FT.LOG))", to: "if (false)" },
  { name: "recovery-instance-unread", gate: "edges", what: "6.3: a COMMIT whose header names another instance than its body taken", file: "engine.ts", from: "if (b.x !== f.x) throw", to: "if (false) throw" },
  { name: "key-twice-in-commit", gate: "edges", what: "2.3: a key repeated within one transaction not refused before its frame is written", file: "../memory.ts", from: "    const k = keyOf(r);\n    if (recs.has(k)) throw", to: "    const k = keyOf(r);\n    if (false) throw" },
  { name: "close-without-frame", gate: "edges", what: "6.5: a clean stop writes no CLOSE frame", file: "engine.ts", from: "if (!this.broken && this.F === this.g && !this.owed) { this.fs.append", to: "if (false) { this.fs.append" },
  { name: "lock-release-unmarked", gate: "edges", what: "section 7: a clean stop leaves no release mark (the next run judges a process that lives)", file: "lock.ts",
    from: "try { fs.create(`${lockName(g)}.released`, new Uint8Array(0)); } catch (e) { if (codeOf(e) !== \"EEXIST\") throw e; }", to: "" },
  { name: "no-clean-up", gate: "edges", what: "6.5 step 1: the segments a base covers never deleted by a recovery", file: "engine.ts", from: "if (k <= log.M && !this.drop(segName(k))) break; // in increasing order (E2)", to: "void k;" },
  { name: "clean-up-reversed", gate: "edges", what: "E2: a recovery deletes the segments a base covers from the last down", file: "engine.ts", from: "for (const k of nums(names, SEG_RE)) if (k <= log.M", to: "for (const k of nums(names, SEG_RE).reverse()) if (k <= log.M" },
  { name: "tmp-kept", gate: "edges", what: "6.5 step 1: the temporary files of lower runs never deleted", file: "engine.ts", from: "if (t && Number(t[1]) < h) this.drop(name);", to: "" },
  { name: "stop-record-unsynced", gate: "edges", what: "R6: a stop record's name not made durable", file: "engine.ts",
    from: "    this.drop(tmp);\n    this.fs.syncDir();\n  }\n\n  /** the notice", to: "    this.drop(tmp);\n  }\n\n  /** the notice" },
  { name: "size-unchecked", gate: "edges", what: "4.3: the writer's check without the length this run wrote", file: "engine.ts", from: "if (st.nlink < this.links || st.size !== this.size + this.scrap) return", to: "if (st.nlink < this.links) return" },
  { name: "compact-fenced-ok", gate: "edges", what: "4.5: a compaction whose next segment another run created answers ok", file: "engine.ts", from: "if (fd < 0) { this.drop(tmp); return this.fenced(), \"fenced\"; }", to: "if (fd < 0) { this.drop(tmp); return this.fenced(), \"ok\"; }" },
  { name: "segment-below-base", gate: "edges", what: "4.1: a segment linked under a name a compaction freed, below the base, kept (the fence of the highest generation answers fenced)", file: "engine.ts",
    from: "if (top(this.fs.list(), BASE_RE) >= k) { this.shut(\"made\"); return -1; }", to: "" },
  { name: "closed-goes-on", gate: "edges", what: "an operation after close taken", file: "engine.ts", from: "  private open(): void { if (this.closed)", to: "  private open(): void { if (this.closed && this.g < 0)" },
  { name: "real-no-fdatasync", gate: "edges", what: "the real file system: fdatasync does nothing", file: "fs.ts", from: "fdatasync(fd: number): void { fs.fdatasyncSync(fd); }", to: "fdatasync(fd: number): void { void fd; }" },
  { name: "real-create-unsynced", gate: "edges", what: "the real file system: a file made whole is not synced", file: "fs.ts", from: "try { writeAll(fd, data); fs.fsyncSync(fd); made = true; }", to: "try { writeAll(fd, data); made = true; }" },
  { name: "real-unreadable-name-free", gate: "edges", what: "the real file system: a name that cannot be read (deleted while open, on Windows) taken as free (the writer's check passes a fence)", file: "fs.ts",
    from: "if (codeOf(e) === \"ENOENT\") return false; return true; }", to: "return false; }" },
  { name: "instance-256-refused", gate: "edges", what: "6.3: a header of an instance of 256 bytes, the longest, taken as damaged", file: "frame.ts", from: "if (n - off - FIXED > NAME) return { kind: \"bad-header\" };", to: "if (n - off - FIXED >= NAME) return { kind: \"bad-header\" };" },
  { name: "header-zeros-lost", gate: "g4", what: "6.5 step 3: a header of zeros taken for a lost sector though the rest of the sector is there (an acknowledged commit dropped as torn)", file: "frame.ts",
    from: "if (b[p] === 0 && padTo(b, p, base) > 0) return", to: "if (b.subarray(p, p + FIXED).every((v) => v === 0)) return" },
];

let tmpRoot: string | null = null; // created at the first use, removed in main's finally
const tmpDir = (name: string): string => {
  tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-engine-"));
  const d = path.join(tmpRoot, `${name}-${fs.readdirSync(tmpRoot).length}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
async function load(mu?: Mutation): Promise<Eng> {
  if (!mu) return await import("../src/runtime/store/engine/index.js");
  const dir = path.join(tmpDir(`mutant-${mu.name}`), "store");
  fs.cpSync(storeDir, dir, { recursive: true });
  fs.cpSync(path.join(storeDir, "..", "log"), path.join(dir, "..", "log"), { recursive: true });
  const f = path.join(dir, "engine", mu.file);
  let src = fs.readFileSync(f, "utf8");
  const was = src;
  for (const [from, to] of [[mu.from, mu.to], ...(mu.more ?? [])]) {
    const n = src.split(from).length - 1;
    if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${mu.file}`);
    src = src.replace(from, () => to);
  }
  checkNames(mu.name, mu.file, was, src);
  fs.writeFileSync(f, src);
  return await import(pathToFileURL(path.join(dir, "engine", "index.ts")).href);
}

/** a gate collects its failures; it stops at the first few */
class Fails {
  list: string[] = [];
  notes: string[] = [];
  ok(cond: boolean, what: string) { if (!cond && this.list.length < 5) this.list.push(what); return cond; }
}

// ---------------------------------------------------------------------------------------------------------------
// records, transactions and stores

/** mulberry32 */
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const WORDS = ["a", "é", "日本", "x\"y", "\\", "💡", "tab\t", "nul\u0000", "long"];

function randJson(r: () => number, depth: number, big: boolean): Json {
  const k = r();
  if (big) return { text: "v".repeat(400 + Math.floor(r() * 1400)), n: Math.floor(r() * 1e9) };
  if (depth <= 0 || k < 0.3) return k < 0.1 ? null : k < 0.2 ? Math.floor((r() - 0.5) * Number.MAX_SAFE_INTEGER) : WORDS[Math.floor(r() * WORDS.length)];
  if (k < 0.6) return [...Array(Math.floor(r() * 4))].map(() => randJson(r, depth - 1, false));
  const o: Record<string, Json> = {};
  for (let i = Math.floor(r() * 4); i > 0; i--) o[WORDS[Math.floor(r() * WORDS.length)] + i] = randJson(r, depth - 1, false);
  return o;
}

/** a transaction of `x` at version `v` with commit id `c`, deleting `del`; its content random but well formed */
function mkT(r: () => number, x: string, v: number, c: string, g: number, del: RecordKey[], big = r() < 0.15): Txn {
  const commit: CommitRecord = {
    kind: "commit", v, c, gen: g, step: r() < 0.5 ? "deliver" : "timer",
    input: r() < 0.5 ? { ids: [`m-${x}-${v}`], port: "p", from: r() < 0.3 ? "S2" : undefined } : null,
    response: { ok: true, n: v }, trace: [x, v], hprev: v > 1 ? `h${v - 1}` : null, hstate: `h${v}`,
  };
  const outbox: OutboxEntry[] = [...Array(Math.floor(r() * 3))].map((_, i) => ({ kind: "outbox", v, c, j: i + 1, queue: { port: "q", conv: r() < 0.5 ? { k: x } : undefined }, message: randJson(r, 2, false) }));
  const live = [...outbox.map((o) => ({ key: outboxKey(v, c, o.j), hash: "0", kind: "outbox" as const, status: "unsettled" as const }))];
  const man = { v, c, hprev: null, input: null, n: outbox.length, hout: "", live, ...(r() < 0.3 ? { tombstones: [{ key: `C:${v}:t`, gens: [1, 2] }] } : {}) };
  return { state: { v, c, payload: randJson(r, 3, big), man } as Txn["state"], commit, outbox, del };
}

interface Readable { list(): string[]; read(x: string): Snapshot }
/** every instance of a store, canonically: its state record and its records by key */
function dump(s: Readable, F = false): string {
  return s.list().map((x) => {
    const D = s.read(x);
    return canonical({ x, F: F ? D.F : 0, state: D.state, records: [...D.records.keys()].sort().map((k) => [k, D.records.get(k)]) } as unknown as Json);
  }).join("\n");
}
/** a transaction applied to a store as the reference model applies it */
function applyTo(m: MemoryStore, x: string, T: Txn): void {
  m.write(x, T.state);
  for (const rec of [T.commit, ...T.outbox]) m.insert(x, rec);
  for (const k of T.del) m.remove(x, k);
}
const attempt = <T>(f: () => T): T | string => { try { return f(); } catch (e) { return `throws (${(e as Error).message})`; } };

/** a recovery: a new run takes the lock (every other owner judged dead) and fences */
function recover(E: Eng, fsys: Real.EngineFS, nonce: string, pid = 900): Real.Engine {
  const a = E.acquire(fsys, { pid, nonce, alive: () => false });
  if (!a.ok) throw new Error(`recovery: the lock refused (${a.why})`);
  const e = new E.Engine(fsys, { nonce, store: "S" });
  if (e.fence(a.g) !== "ok") throw new Error(`recovery: the fence of generation ${a.g} is fenced`);
  return e;
}

// ---------------------------------------------------------------------------------------------------------------
// gate g3: the engine against the reference model

const BAD_IDS = ["\uD800", "a\uDC00b", "z\uDBFF", "\uDC00\uD800", "x".repeat(257), "é".repeat(129)];

function g3seq(E: Eng, fsys: Real.EngineFS, seed: number, len: number): string | null {
  const r = rng(seed), xs = ["a", "b", "c", "d"], ref = new MemoryStore();
  let run = 0, cnt = 0, eng = new E.Engine(fsys, { nonce: `r${seed}x0`, store: "S" });
  const left: Real.Engine[] = []; // the engines of runs that ended with no clean stop, closed at the end
  const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)];
  const fenced = new Set<number>(), stopped = new Set<number>();
  if (eng.fence(1) !== "ok") return "the first fence is fenced";
  ref.fence(1); fenced.add(1);
  const all = (what: string): string | null => {
    const a = dump(ref, true), b = dump(eng, true);
    return a === b ? null : `${what}: the engine's store differs from the reference model's\n  ref ${a.slice(0, 300)}\n  eng ${b.slice(0, 300)}`;
  };
  for (let i = 0; i < len; i++) {
    const k = r(), F = ref.generation();
    if (k < 0.6) {
      const x = pick(xs), D = ref.read(x), v = D.state?.v ?? 0, c = commitId(`r${seed}x${run}`, ++cnt);
      const del = [...D.records.keys()].filter(() => r() < 0.4);
      if (r() < 0.05) del.push("O:99:none:1");
      let expect = v, g = F, T = mkT(r, x, v + 1, c, g, del);
      const w = r();
      if (w < 0.08) expect = v + (r() < 0.5 && v > 0 ? -1 : 1);
      else if (w < 0.13) g = F + (r() < 0.6 && F > 1 ? -1 : 1);
      else if (w < 0.16 && D.records.size) T = { ...T, outbox: [...T.outbox, { ...(D.records.values().next().value as OutboxEntry) }] } as Txn;
      else if (w < 0.18) T = { ...T, state: { ...T.state, payload: { f: 0.5 } } };
      // an instance id no frame carries exactly (a lone surrogate, too long): both stores refuse it alike
      const cx = w >= 0.18 && w < 0.2 ? (expect = 0, pick(BAD_IDS)) : x;
      const a = attempt(() => ref.commit(cx, expect, g, T)), b = attempt(() => eng.commit(cx, expect, g, T));
      if ((a as string).startsWith("throws") !== (b as string).startsWith("throws") || (!(a as string).startsWith("throws") && a !== b))
        return `op ${i}: commit(${JSON.stringify(cx).slice(0, 40)}, ${expect}, ${g}) answers ${b}, the reference model ${a}`;
    } else if (k < 0.7) {
      const x = pick(xs), one = (st: Readable) => dump({ list: () => [x], read: (y) => st.read(y) }, true);
      if (one(ref) !== one(eng)) return `op ${i}: read(${x}) differs`;
    } else if (k < 0.74) {
      if (ref.list().join() !== eng.list().join()) return `op ${i}: list() is [${eng.list()}], the reference model's [${ref.list()}]`;
      const x = pick(xs);
      if (canonical(ref.outbox(x) as unknown as Json) !== canonical(eng.outbox(x) as unknown as Json)) return `op ${i}: outbox(${x}) differs`;
    } else if (k < 0.79) {
      const a = eng.compact();
      if (a !== "ok") return `op ${i}: compact() answers ${a}`;
    } else if (k < 0.84) {
      const h = r() < 0.3 ? F : F + 1, a = ref.fence(h), b = eng.fence(h);
      if (a !== b) return `op ${i}: fence(${h}) answers ${b}, the reference model ${a}`;
      if (a === "ok") fenced.add(h);
    } else if (k < 0.92) {
      // a restart of the process, after a clean stop or not: recovery must give the reference model's store
      if (r() < 0.5) eng.close(); else left.push(eng);
      eng = new E.Engine(fsys, { nonce: `r${seed}x${++run}` });
      const h = F + 1, a = ref.fence(h), b = eng.fence(h);
      if (a !== b) return `op ${i}: the restart's fence(${h}) answers ${b}`;
      fenced.add(h);
      const d = all(`op ${i}, after recovery`);
      if (d) return d;
      if (eng.report.quarantined.length) return `op ${i}: recovery quarantines ${eng.report.quarantined.map((q) => q.x)}`;
    } else if (k < 0.95) {
      const g = 1 + Math.floor(r() * F);
      eng.stop(g, { at: i }); stopped.add(g);
    } else {
      const d = all(`op ${i}`);
      if (d) return d;
    }
  }
  const d = all("at the end");
  if (d) return d;
  const st = eng.stops();
  if (st.stopped.join() !== [...stopped].sort((a, b) => a - b).join()) return `stops(): stopped [${st.stopped}], written [${[...stopped]}]`;
  if (st.fenced.join() !== [...fenced].sort((a, b) => a - b).join()) return `stops(): fenced [${st.fenced}], the fences [${[...fenced]}]`;
  eng.close();
  for (const e of left) e.close(); // a crashed run's files (on Windows, open files keep their directory entries)
  return null;
}

function gateG3(E: Eng, f: Fails): void {
  const n = quick ? 10 : 100, len = quick ? 80 : 250;
  for (let s = 0; s < n; s++) if (!f.ok(!g3seq(E, new Emu(), 7000 + s, len), `G3, the emulated file system, sequence ${s}: ${g3seq(E, new Emu(), 7000 + s, len)}`)) return;
  for (let s = 0; s < (quick ? 1 : 4); s++) {
    const err = g3seq(E, new E.RealFS(tmpDir("g3")), 9000 + s, quick ? 60 : 200);
    if (!f.ok(!err, `G3, the real file system, sequence ${s}: ${err}`)) return;
  }
  // the real file system's openAppend never creates a file: a name a higher run deleted answers ENOENT
  const rd = new E.RealFS(tmpDir("g3open"));
  let code: string | undefined;
  try { rd.close(rd.openAppend("log-000001.viz")); } catch (e) { code = (e as { code?: string }).code; }
  if (!f.ok(code === "ENOENT" && !rd.list().length, `G3, the real file system: opening a missing file to append answers ${code ?? "a descriptor"}${rd.list().length ? " and creates it" : ""}`)) return;
  f.notes.push(`${n} sequences of ${len} operations on the emulated file system, ${quick ? 1 : 4} on the real one`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate g4: every crash point

/** what the workload has submitted and acknowledged so far */
interface Track {
  /** the commits in the order of their appends, with the reference model's store after each (dumps[k]: after k) */
  appended: { c: string; x: string }[];
  dumps: string[];
  model: MemoryStore;
  /** 1 + the index of the last acknowledged commit among the appended ones */
  acked: number;
}

class ProcessDeath extends Error {}

/** the workload of G4, on `emu`, with every commit tracked */
function g4workload(E: Eng, emu: Emu, t: Track, die: { armed: boolean }): void {
  const r = rng(4242);
  let n = 0;
  const LX = "L".repeat(200); // an instance whose header (243 bytes) often meets a sector boundary
  const cm = (e: Real.Engine, x: string, big = false, stale = false) => {
    const D = e.read(x), v = D.state?.v ?? 0;
    const T = mkT(r, x, v + 1, commitId(`k${e.generation()}`, ++n), e.generation(), [...D.records.keys()].filter((k) => k.startsWith("O:")), big);
    const ans = e.commit(x, stale ? v + 1 : v, e.generation(), T);
    if (ans === "ok") t.acked = t.appended.findIndex((a) => a.c === T.state.c) + 1;
    return ans;
  };
  const a1 = E.acquire(emu, { pid: 101, nonce: "r1", alive: () => false });
  if (!a1.ok) throw new Error("run 1: the lock refused");
  const e1 = new E.Engine(emu, { nonce: "r1", store: "S" });
  if (e1.fence(a1.g) !== "ok") throw new Error("run 1: fenced");
  cm(e1, "a"); cm(e1, LX); cm(e1, "b", true); cm(e1, "a"); cm(e1, LX, true);
  if (cm(e1, "b", false, true) !== "conflict") throw new Error("run 1: a stale commit is not a conflict");
  cm(e1, "c", true);
  if (e1.compact() !== "ok") throw new Error("run 1: compaction fenced");
  cm(e1, "b"); cm(e1, LX); cm(e1, "a", true);
  // run 1 dies between the append of its next commit and its fdatasync (the page cache keeps the bytes)
  die.armed = true;
  try { cm(e1, "c"); throw new Error("run 1 did not die"); } catch (e) { if (!(e instanceof ProcessDeath)) throw e; }
  const a2 = E.acquire(emu, { pid: 202, nonce: "r2", alive: (p) => p === 202 });
  if (!a2.ok) throw new Error(`run 2: the lock refused (${a2.why})`);
  const e2 = new E.Engine(emu, { nonce: "r2" });
  if (e2.fence(a2.g) !== "ok") throw new Error("run 2: fenced");
  cm(e2, "b"); cm(e2, LX, true); cm(e2, "a", true);
  if (e2.compact() !== "ok") throw new Error("run 2: compaction fenced");
  cm(e2, "c"); cm(e2, "d", true);
  e2.stop(a1.g, { notice: "operator" });
  e2.close(); E.release(emu, a2.g, "r2");
}

/** 6.3: the length of a header with its hash */
const headerOf = (x: string): number => 13 + Math.ceil((Buffer.byteLength(x, "utf8") * 4) / 3) + 1 + 43;
interface G4Stats { points: number; images: number; stops: number; quarantines: number; nested: number; crossings: number }

/** recovery of a crash image must give a reference prefix that holds every acknowledged commit */
function verifyImage(E: Eng, img: { fs: Emu; torn: boolean }, lo: number, t: Track, stats: G4Stats, nonce: string, nest: number): string | null {
  stats.images++;
  const hi = t.appended.length, allowed = t.dumps.slice(lo, hi + 1);
  if (nest > 0) {
    // crash the recovery itself at every operation, and recover again
    img.fs.before = () => {
      for (const im of img.fs.images({ dirBound: 2, sectorBound: 2, max: 2 })) {
        stats.nested++;
        const e = verifyImage(E, { fs: im.fs, torn: im.torn || img.torn }, lo, t, stats, `${nonce}n`, nest - 1);
        if (e) throw new Error(`nested: ${e}`);
      }
    };
  }
  let e: Real.Engine;
  try { e = recover(E, img.fs, nonce); }
  catch (err) {
    // no crash stops recovery (6.7, the owner's decision (b)): a crash keeps or loses a header whole
    if (err instanceof E.EngineError) stats.stops++;
    return `recovery fails: ${(err as Error).message}`;
  } finally { img.fs.before = undefined; }
  const d = dump(e);
  if (!allowed.includes(d)) return `recovery gives a store that is no reference prefix from ${lo} to ${hi} commits (every acknowledged one)`;
  for (const q of e.report.quarantined) {
    // only the instance of a torn last frame, a COMMIT of a commit not acknowledged (OP-7's false alarm EO admits)
    const unacked = t.appended.slice(lo).map((a) => a.x), L = Number(/^tail-\d+-(\d+)\.viz$/.exec(q.file)?.[1] ?? -1);
    const side = Buffer.from(img.fs.bytes(q.file)), c = E.classify(side, L);
    const last = c.kind === "acked?" && c.type === E.FT.COMMIT && c.x === q.x && side.subarray(c.end).every((v) => v === 0);
    if (!img.torn || !last || !unacked.includes(q.x)) return `recovery quarantines ${q.x.slice(0, 20)} (${q.file}) with no torn last COMMIT frame of an unacknowledged commit of it`;
    stats.quarantines++;
  }
  return null;
}

function gateG4(E: Eng, f: Fails): void {
  const stats: G4Stats = { points: 0, images: 0, stops: 0, quarantines: 0, nested: 0, crossings: 0 };
  const model = new MemoryStore();
  const t: Track = { appended: [], dumps: [dump(model)], model, acked: 0 };
  const emu = new Emu(), die = { armed: false };
  const bounds = quick ? { dirBound: 3, sectorBound: 3, max: 6 } : { dirBound: 4, sectorBound: 4, max: 48 };
  let failure: string | null = null;
  emu.after = (ev) => {
    if (ev.op !== "append" || !ev.bytes) return;
    const off = E.unplaced(ev.bytes), a = E.at(ev.bytes, off);
    // a header that would cross a sector boundary where the append began (the filler moves it to the next sector)
    if (a.kind === "frame" && ev.end !== undefined) {
      const st = ev.end - ev.bytes.length, H = headerOf(a.f.x);
      if ((st % SECTOR) + H > SECTOR) stats.crossings++;
    }
    if (a.kind === "frame" && a.f.type === E.FT.COMMIT) {
      const b = a.f.body as unknown as { x: string; T: Txn };
      applyTo(t.model, b.x, b.T);
      t.appended.push({ c: b.T.state.c, x: b.x }); t.dumps.push(dump(t.model));
      if (die.armed) { die.armed = false; throw new ProcessDeath("run 1 dies before its fdatasync"); }
    }
  };
  emu.before = () => {
    if (failure) return;
    const p = stats.points++, lo = t.acked;
    const nest = !quick && p % 7 === 3 ? 1 : 0;
    for (const [i, img] of emu.images(bounds).entries()) {
      const e = verifyImage(E, img, lo, t, stats, `c${p}i${i}`, nest && i === 0 ? 1 : 0);
      if (e) { failure = `crash point ${p}, image ${i}${img.torn ? " (torn)" : ""}: ${e}`; return; }
    }
  };
  try { g4workload(E, emu, t, die); } catch (e) { failure ??= `the workload fails: ${(e as Error).message}`; }
  emu.before = emu.after = undefined;
  if (!f.ok(!failure, `G4: ${failure}`)) return;
  f.ok(t.acked > 8 && stats.points > 100 && stats.crossings > 0, `G4: the workload acknowledged ${t.acked} commits over ${stats.points} crash points, ${stats.crossings} headers met a sector boundary`);
  f.notes.push(`${stats.points} crash points, ${stats.images} images recovered (${stats.nested} of them inside a crashed recovery), ${stats.crossings} appends whose header met a sector boundary; stops: ${stats.stops}; false alarms of OP-7 on a torn last COMMIT frame: ${stats.quarantines} quarantines`);
  damageCases(E, f);
}

/** damage after the fsync (6.5 step 3, OP-7) */
function damageCases(E: Eng, f: Fails): void {
  // a store with two commits, both acknowledged; `before` is the reference without the last one
  const base = () => {
    const emu = new Emu(), r = rng(5);
    const a = E.acquire(emu, { pid: 1, nonce: "d1", alive: () => false });
    const e = new E.Engine(emu, { nonce: "d1", store: "S" });
    if (!a.ok || e.fence(a.g) !== "ok") throw new Error("damage: no store");
    const m = new MemoryStore();
    const before = (() => { const T = mkT(r, "a", 1, commitId("d", 1), a.g, [], true); e.commit("a", 0, a.g, T); applyTo(m, "a", T); return dump(m); })();
    const T2 = mkT(r, "b", 1, commitId("d", 2), a.g, [], true);
    if (e.commit("b", 0, a.g, T2) !== "ok") throw new Error("damage: no commit");
    applyTo(m, "b", T2);
    const seg = E.segName(1), frames = E.scan(emu.bytes(seg)).frames;
    return { emu, before, after: dump(m), seg, last: frames[frames.length - 1], first: frames[1] };
  };
  const edit = (b: Buffer, at: number, to?: number) => { const c = Buffer.from(b); c[at] = to ?? c[at] ^ 0xff; return c; };
  const tryRecover = (emu: Emu, nonce: string) => { try { return recover(E, emu, nonce); } catch (e) { return e as Error; } };
  // (1) the last frame whole, its hash failing: its instance quarantined, the side file kept across restarts and a compaction
  {
    const s = base(), b = s.emu.bytes(s.seg);
    s.emu.damage(s.seg, edit(b, s.last.end - 50));
    const e1 = tryRecover(s.emu, "q1");
    if (!f.ok(!(e1 instanceof Error), `damage of the last frame's body: recovery fails (${(e1 as Error).message})`)) return;
    const q = (e1 as Real.Engine).report.quarantined;
    f.ok(q.length === 1 && q[0].x === "b" && dump(e1 as Real.Engine) === s.before, `damage of the last acknowledged frame's body quarantines its instance: [${q.map((z) => z.x)}]`);
    (e1 as Real.Engine).compact();
    const e2 = tryRecover(s.emu, "q2");
    f.ok(!(e2 instanceof Error) && e2.report.quarantined.map((z) => z.x).join() === "b" && dump(e2) === s.before, "the quarantine stays after a compaction and another restart (the side file)");
  }
  // (2) the last sector of the last frame zeroed, its length kept: quarantined
  {
    const s = base(), b = Buffer.from(s.emu.bytes(s.seg));
    b.fill(0, Math.max(s.last.start + 64, Math.floor((s.last.end - 1) / SECTOR) * SECTOR), s.last.end);
    s.emu.damage(s.seg, b);
    const e = tryRecover(s.emu, "z1");
    f.ok(!(e instanceof Error) && e.report.quarantined.map((z) => z.x).join() === "b", "the last acknowledged frame with a zeroed sector quarantines its instance");
  }
  // (3) the last frame cut short: taken as a torn append, dropped with a notice (OP-7 names this loss)
  {
    const s = base();
    s.emu.damage(s.seg, s.emu.bytes(s.seg).subarray(0, s.last.end - 100));
    const e = tryRecover(s.emu, "t1");
    f.ok(!(e instanceof Error) && !e.report.quarantined.length && dump(e) === s.before && e.report.notices.some((n) => n.includes("torn")), "the last frame cut short is a torn append, dropped with a notice");
    if (e instanceof Error) return;
    // the recovered store is used, and recovered again: the seal ends at the last whole frame, not at the torn tail
    const T = mkT(rng(6), "c", 1, commitId("t1", 1), e.generation(), [], true);
    const ans = attempt(() => e.commit("c", 0, e.generation(), T)), used = dump(e);
    const e2 = tryRecover(s.emu, "t2");
    f.ok(ans === "ok" && !(e2 instanceof Error) && dump(e2) === used, `a store recovered from a torn append takes a commit, and is recovered again (${ans}; ${e2 instanceof Error ? e2.message : "a store that differs, or the same"})`);
  }
  // (4) damage followed by a valid frame: recovery stops (damage inside the log)
  {
    const s = base();
    s.emu.damage(s.seg, edit(s.emu.bytes(s.seg), s.first.end - 50));
    const e = tryRecover(s.emu, "m1");
    f.ok(e instanceof E.EngineError && e.kind === "damage", `damage inside the log stops recovery (${e instanceof Error ? e.message : "it recovers"})`);
  }
  // (5) the last frame's header damaged: no instance can be named, recovery stops
  {
    const s = base();
    s.emu.damage(s.seg, edit(s.emu.bytes(s.seg), s.last.start + 2));
    const e = tryRecover(s.emu, "h1");
    f.ok(e instanceof E.EngineError && e.kind === "unreadable", `a damaged header of the last frame stops recovery (${e instanceof Error ? e.message : "it recovers"})`);
  }
  f.ok(headerOf("i".repeat(256)) === 399, "(5b): the longest header");
  // (5b) any one bit of the last frame's header, and each of its bytes set to 0, 1 and 255, for a frame shorter than
  // the longest header and for a longer one, and for ids of 0, 8, 255 and 256 bytes (the longest): its bytes are all
  // there, so it is never taken for a torn append (6.5)
  for (const long of [false, true, 0, 8, 255, 256]) {
    const s = base(), seg = Buffer.from(s.emu.bytes(s.seg));
    const id = typeof long === "number" ? "i".repeat(long) : "b";
    const last = long === true ? seg.subarray(s.last.start, s.last.end) : E.encodeFrame(id ? E.FT.COMMIT : E.FT.CLOSE, id, { a: 1 });
    if (typeof long !== "number") f.ok(long === last.length > 399, `(5b): a frame of ${last.length} bytes`);
    const whole = E.at(last, 0);
    f.ok(whole.kind === "frame" && whole.f.x === id, `(5b) a whole frame of an instance of ${id.length} bytes is read (${whole.kind})`);
    const dropped: string[] = [];
    // (of a long id, a byte in 16)
    const H = headerOf(id);
    for (let i = 0; i < H; i++) if (i < 14 || i > H - 46 || i % 16 === 0) for (const v of new Set([0, 1, 255, ...[...Array(8)].map((_, k) => last[i] ^ (1 << k))])) {
      if (v === last[i]) continue;
      const t = E.classify(edit(last, i, v), s.last.start);
      if (t.kind !== "unreadable") dropped.push(`byte ${i} = ${v}: ${t.kind}`);
    }
    f.ok(!dropped.length, `(5b) a damaged header of a whole last frame of ${last.length} bytes is not reported: ${dropped.slice(0, 4).join("; ")} (${dropped.length} cases)`);
    // cut anywhere, undamaged: a torn append, never a stop
    const stops = [...Array(last.length - 1)].map((_, n) => n + 1).filter((n) => E.classify(last.subarray(0, n), s.last.start).kind !== "torn");
    f.ok(!stops.length, `(5b) a last frame of ${last.length} bytes cut at ${stops.slice(0, 6)} is not a torn append`);
  }
  // (5b) a header at a sector's start, after its filler: zeros in the whole of its sector are a lost sector; zeros in
  // the header's first bytes only are damage, since a crash keeps or loses a sector whole
  {
    const fr = E.encodeFrame(E.FT.COMMIT, "b".repeat(200), { text: "v".repeat(900) }), at0 = SECTOR - 100;
    const tail = E.placed(at0, fr), lost = Buffer.from(tail), cut = Buffer.from(tail);
    lost.fill(0, 100, 100 + SECTOR); cut.fill(0, 100, 113);
    const kinds = [tail, lost, cut].map((t) => (E.at(t, 100).kind === "frame" ? "frame" : E.classify(t, at0).kind));
    f.ok(tail.length === fr.length + 100 && kinds.join() === "frame,torn,unreadable", `(5b) a header after its filler, whole, with its sector lost, and with 13 bytes of zeros: ${kinds.join()}`);
  }
  // two bytes of a short last frame damaged, its instance's end one of them: no reading of the rest makes it a cut one
  {
    const fr = E.encodeFrame(E.FT.COMMIT, "b", { a: 1 }), dot = fr.indexOf("."), dropped: string[] = [];
    f.ok(dot === 15, `(5b) the end of the instance is at ${dot}`);
    for (const v of [0x41, 0x7a, 0xff, 0]) for (let i = 5; i < headerOf("b"); i++) if (i !== dot && E.classify(edit(edit(fr, dot, v), i), 0).kind !== "unreadable") dropped.push(`${v}, ${i}`);
    f.ok(!dropped.length, `(5b) a header whose instance has no end, and another byte damaged, is not reported: ${dropped.slice(0, 4).join("; ")}`);
  }
  // a header that is cut, and that no writer wrote so: one byte of what is there damaged. (Its name damaged, or the end of it, before any of its hash can tell: that is as another name that was cut)
  {
    const fr = E.encodeFrame(E.FT.COMMIT, "b", { a: 1 }), H = headerOf("b"), dropped: string[] = [];
    for (let n = 14; n < H; n++) for (let i = 0; i < n; i++) if ((i < 5 || (n > 17 && i !== 15)) && E.classify(edit(fr.subarray(0, n), i, fr[i]! === 0x51 ? 0x52 : 0x51), 0).kind !== "unreadable") dropped.push(`${i} of ${n}`);
    for (let n = 14; n < H; n++) for (let i = 5; i < 13; i++) if (E.classify(edit(fr.subarray(0, n), i, 0x51), 0).kind !== "unreadable") dropped.push(`${i} of ${n}`);
    // (a name longer than any)
    const long = Buffer.concat([fr.subarray(0, 13), Buffer.alloc(343, "Q")]);
    if (E.classify(long, 0).kind !== "unreadable" || E.classify(long.subarray(0, 13 + 342), 0).kind !== "torn") dropped.push("a name of 343 characters");
    f.ok(!dropped.length, `(5b) a header cut, and a byte of it damaged, is not reported: ${dropped.slice(0, 4).join("; ")} (${dropped.length})`);
  }
  // (5c) the end of the instance damaged, through recovery: it stops, and drops no acknowledged commit; also in a short last frame, here the CLOSE of a clean stop
  for (const v of [0x41, 0xff, 0]) {
    const s = base(), at = s.last.start + 15;
    f.ok(s.emu.bytes(s.seg)[at] === 0x2e, "(5c) the end of the instance");
    s.emu.damage(s.seg, edit(s.emu.bytes(s.seg), at, v));
    const e = tryRecover(s.emu, `n${v}`);
    f.ok(e instanceof E.EngineError && e.kind === "unreadable", `(5c) the end of the instance in the last header set to ${v}: ${e instanceof Error ? e.message : `it recovers with [${e.report.notices.join("; ")}]`}`);
  }
  {
    const s = base(), e0 = tryRecover(s.emu, "c0");
    if (!(e0 instanceof Error)) e0.close();
    const seg = E.segName(2), b = s.emu.bytes(seg), fr = E.scan(b).frames, last = fr[fr.length - 1];
    s.emu.damage(seg, edit(b, last.start + 13, 0x41));
    const e = tryRecover(s.emu, "c1");
    f.ok(last.type === E.FT.CLOSE && b.length - last.start < 342 && e instanceof E.EngineError && e.kind === "unreadable", `(5c) the end of the instance of a short last frame damaged: ${e instanceof Error ? e.message : `it recovers with [${e.report.notices.join("; ")}]`}`);
  }
  // (6) damage inside a sealed part: recovery stops
  {
    const s = base();
    const e0 = tryRecover(s.emu, "s0");
    if (!f.ok(!(e0 instanceof Error) && dump(e0) === s.after, "a recovery with no damage gives the store")) return;
    s.emu.damage(s.seg, edit(s.emu.bytes(s.seg), s.first.end - 50));
    const e = tryRecover(s.emu, "s1");
    f.ok(e instanceof E.EngineError && e.kind === "damage", `damage inside a sealed part stops recovery (${e instanceof Error ? e.message : "it recovers"})`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// gate edges: the cases the random runs do not meet, one each

function gateEdges(E: Eng, f: Fails): void {
  const run = (emu: Real.EngineFS, nonce: string, g: number) => { const e = new E.Engine(emu, { nonce, store: "S" }); return { e, ans: e.fence(g) }; };
  const r = rng(99);
  let n = 0;
  const put = (e: Real.Engine, x: string, big = false) => { const v = e.version(x); return attempt(() => e.commit(x, v, e.generation(), mkT(r, x, v + 1, commitId("e", ++n), e.generation(), [], big))); };
  const again = (emu: Emu, nonce: string, g: number) => { try { const x = run(emu, nonce, g); return x.ans === "ok" ? x.e : new Error("fenced"); } catch (e) { return e as Error; } };
  const kindOf = (e: Real.Engine | Error) => (e instanceof E.EngineError ? e.kind : e instanceof Error ? e.message : "recovers");

  // a recovery that quarantines an instance, crashed at each of its operations, and made again: the instance stays
  // quarantined from every image (the side file's name durable before the seal that hides the tail)
  {
    const emu = new Emu(), a = run(emu, "q", 1).e;
    put(a, "a"); put(a, "b", true);
    const seg = E.segName(1), b = emu.bytes(seg);
    b[b.length - 50] ^= 0xff;
    emu.damage(seg, b);
    const bad: string[] = [];
    let images = 0, op = 0;
    emu.before = (ev) => {
      op++;
      for (const img of emu.images({ dirBound: 3, sectorBound: 2, max: 16 })) {
        images++;
        const e = again(img.fs, `q${op}`, 3);
        if (e instanceof Error || e.report.quarantined.map((q) => q.x).join() !== "b") bad.push(`operation ${op} (${ev.op} ${ev.arg}): ${e instanceof Error ? e.message : `quarantined [${e.report.quarantined.map((q) => q.x)}]`}`);
      }
    };
    const e = again(emu, "q0", 2);
    emu.before = undefined;
    f.ok(!(e instanceof Error) && images > 40 && !bad.length, `a recovery that quarantines, crashed and made again, loses the quarantine: ${bad.slice(0, 2).join("; ")} (${bad.length} of ${images} images)`);
  }

  // an error of the file system at each operation of a commit, a check, a compaction and a fence: thrown, and the
  // engine answers nothing after it; the next run recovers every acknowledged commit
  for (const what of ["commit", "read", "compact", "fence"] as const) {
    const act = (e: Real.Engine) => (what === "commit" ? put(e, "a") : what === "read" ? attempt(() => { e.read("a"); return "ok"; }) : what === "compact" ? attempt(() => e.compact()) : attempt(() => e.fence(2)));
    const ops: string[] = [];
    { const emu = new Emu(), e = run(emu, "w", 1).e; put(e, "a"); emu.before = (ev) => { ops.push(ev.op); }; act(e); emu.before = undefined; }
    const bad: string[] = [];
    for (const [k, op] of ops.entries()) {
      if (op === "exists") continue; // (an error of `exists` counts as a name)
      const emu = new Emu(), e = run(emu, "w", 1).e;
      put(e, "a");
      const v0 = e.version("a");
      let i = 0;
      emu.before = () => { if (i++ === k) throw E.fsError("EIO", `operation ${k}`); };
      const a = String(act(e));
      emu.before = undefined;
      const later = [put(e, "b"), attempt(() => { e.read("a"); return "ok"; }), attempt(() => e.compact()), attempt(() => e.fence(5))].map(String);
      if (!a.includes("EIO") || later.some((x) => !x.startsWith("throws"))) { bad.push(`${op} (${k}): ${a}; then ${later.join(", ")}`); continue; }
      const rec = again(emu, "x", 6);
      if (rec instanceof Error || rec.version("a") < v0) bad.push(`${op} (${k}): recovery ${rec instanceof Error ? rec.message : "loses a commit"}`);
    }
    f.ok(ops.length >= (what === "read" ? 2 : 4) && !bad.length, `an error of the file system at a ${what} does not stop the engine: ${bad.slice(0, 2).join("; ")} (${ops.join()})`);
  }

  // recovery refuses a log no run of the engine writes, each refusal alone: a two-run log with one thing changed, its
  // hashes right
  {
    const two = (): Emu => { const emu = new Emu(), a = run(emu, "l1", 1).e; put(a, "a"); put(a, "b"); const c = run(emu, "l2", 2).e; put(c, "a"); const d = run(emu, "l3", 3).e; put(d, "b"); return emu; };
    /** the frames of a segment written again, each body changed by `to` (undefined: dropped) */
    const rewrite = (emu: Emu, seg: number, to: (fr: Real.Frame, k: number) => { x?: string; body: Json } | undefined) => {
      let out: Buffer = Buffer.alloc(0);
      for (const [k, fr] of E.scan(emu.bytes(E.segName(seg))).frames.entries()) { const v = to(fr, k); if (v) out = Buffer.concat([out, E.placed(out.length, E.encodeFrame(fr.type, v.x ?? fr.x, v.body))]); }
      emu.damage(E.segName(seg), out);
    };
    const body = (fr: Real.Frame) => fr.body as Record<string, Json>;
    const cases: [string, string, (emu: Emu) => void][] = [
      ["nothing changed", "recovers", (emu) => rewrite(emu, 3, (fr) => ({ body: fr.body }))],
      ["a COMMIT that skips a version", "second-writer", (emu) => rewrite(emu, 3, (fr) => ({ body: fr.type === E.FT.COMMIT ? { ...body(fr), expect: 7 } : fr.body }))],
      ["a COMMIT of another generation than its segment", "damage", (emu) => rewrite(emu, 3, (fr) => ({ body: fr.type === E.FT.COMMIT ? { ...body(fr), g: 2 } : fr.body }))],
      ["a segment of a generation below the one before it", "damage", (emu) => rewrite(emu, 3, (fr) => ({ body: fr.type === E.FT.SEG || fr.type === E.FT.COMMIT ? { ...body(fr), g: 1 } : fr.body }))],
      ["a segment of another store", "damage", (emu) => rewrite(emu, 2, (fr) => ({ body: fr.type === E.FT.SEG ? { ...body(fr), store: "T" } : fr.body }))],
      ["a COMMIT whose header names another instance", "damage", (emu) => rewrite(emu, 3, (fr) => ({ x: fr.type === E.FT.COMMIT ? "z" : fr.x, body: fr.body }))],
      ["a segment missing", "damage", (emu) => emu.unlink(E.segName(2))],
    ];
    // (a client named that instance: no text of the engine has a control character of it, which a host would write to its terminal)
    { const emu = two(); rewrite(emu, 3, (fr) => ({ x: fr.type === E.FT.COMMIT ? "z\u001b[2J\u009b\u202e" : fr.x, body: fr.body })); const e = again(emu, "l4", 4), said = e instanceof Error ? e.message : "it recovers"; f.ok(said.includes("names z\\u001b[2J\\u009b\\u202e in"), `a name with control characters is told as ${JSON.stringify(said)}`); }
    for (const [what, want, change] of cases) { const emu = two(); change(emu); const got = kindOf(again(emu, "l4", 4)); f.ok(got === want, `a log with ${what}: ${got}, not ${want}`); }
    // and a snapshot: cut after a frame, with bytes after it, of another segment, or with an instance twice
    const based = (): Emu => { const emu = new Emu(), a = run(emu, "b1", 1).e; put(a, "a"); put(a, "b"); if (a.compact() !== "ok") throw new Error("no compaction"); return emu; };
    const name = E.baseName(1);
    const bases: [string, string, (b: Buffer, fr: Real.Frame[]) => Buffer][] = [
      ["nothing changed", "recovers", (b) => b],
      ["its last instance missing", "damage", (b, fr) => b.subarray(0, fr[fr.length - 1].start)],
      ["bytes after it", "damage", (b) => Buffer.concat([b, Buffer.from("xx")])],
      ["another segment's number", "damage", (b, fr) => Buffer.concat([E.encodeFrame(E.FT.SNAP, "", { ...body(fr[0]), M: 4 }), b.subarray(fr[0].end)])],
      ["a frame of another type", "damage", (b, fr) => Buffer.concat([b.subarray(0, fr[2].start), E.encodeFrame(E.FT.CLOSE, "", { g: 1 })])],
    ];
    for (const [what, want, change] of bases) { const emu = based(), b = emu.bytes(name); emu.damage(name, change(b, E.scan(b).frames)); const got = kindOf(again(emu, "b2", 2)); f.ok(got === want, `a snapshot with ${what}: ${got}, not ${want}`); }
  }

  // a key twice in one transaction: refused before a byte is written, as the reference model refuses it
  {
    const emu = new Emu(), a = run(emu, "k", 1).e;
    put(a, "a");
    const T = mkT(r, "a", 2, commitId("e", ++n), 1, []), o: OutboxEntry = { kind: "outbox", v: 2, c: T.state.c, j: 1, queue: { port: "q" }, message: 1 };
    const len = emu.bytes(E.segName(1)).length, ans = attempt(() => a.commit("a", 1, 1, { ...T, outbox: [o, { ...o, message: 2 }] }));
    f.ok(String(ans).startsWith("throws") && emu.bytes(E.segName(1)).length === len && a.version("a") === 1, `a key twice in one transaction: ${ans}, ${emu.bytes(E.segName(1)).length - len} bytes written`);
  }
  // instances at the edges of the header's length: 256 bytes is the longest, taken and recovered as any other
  {
    const emu = new Emu(), a = run(emu, "i", 1).e, ids = ["i".repeat(8), "i".repeat(255), "i".repeat(256), "\u00e9".repeat(128)];
    const outs = ids.map((x) => put(a, x)), d = dump(a), e = again(emu, "i2", 2);
    f.ok(outs.every((x) => x === "ok") && !(e instanceof Error) && dump(e) === d && e.list().length === 4, `instances of 8, 255 and 256 bytes: ${outs.join()}; recovery ${kindOf(e)}`);
  }
  // a clean stop: the CLOSE frame (recovery's notice), the lock's release mark (the next run takes the lock whatever its
  // judgment of the process), a stop record durable once `stop` returned; and nothing taken after `close`
  {
    const emu = new Emu(), l = E.acquire(emu, { pid: 1, nonce: "c1", alive: () => true });
    const a = run(emu, "c1", 1).e;
    put(a, "a");
    a.stop(1, { why: "x" });
    const kept = emu.images({ dirBound: 4, sectorBound: 1, max: 64 }).map((i) => i.fs.list().includes("STOP-1"));
    f.ok(kept.length > 0 && kept.every(Boolean), `a stop record is durable once written (${kept.filter(Boolean).length} of ${kept.length} images have it)`);
    a.close();
    const after = [attempt(() => a.list().length), put(a, "a"), attempt(() => { a.read("a"); return "ok"; }), attempt(() => a.compact()), attempt(() => a.fence(5)),
      ...[() => { a.stop(1, { why: "y" }); }, () => { a.stop(3, { why: "y" }); }, () => a.stopRecord(1), () => a.stops(), () => a.recorded(), () => a.last(), () => a.heir(), () => a.lost(), () => { a.mark(); }, () => a.current(), () => a.look()].map((g) => attempt(() => { g(); return "ok"; }))].map(String);
    f.ok(after.every((x) => x.startsWith("throws")) && !emu.list().includes(E.segName(2)) && !emu.list().includes("STOP-3"), `an operation after close is refused, a fence among them, and writes nothing (${after.join(", ")}; ${emu.list().join()})`);
    E.release(emu, 1, "c1");
    const l2 = E.acquire(emu, { pid: 2, nonce: "c2", alive: () => true });
    f.ok(l.ok && l2.ok && l2.g === 2, `a run that stopped cleanly left its release mark (${l2.ok ? l2.g : l2.why})`);
    const e = again(emu, "c2", 2);
    f.ok(!(e instanceof Error) && e.report.notices.some((x) => /a clean stop of generation 1/.test(x)) && JSON.stringify(e.stops().stopped) === "[1]", `a clean stop is in the log (${e instanceof Error ? e.message : e.report.notices.join("; ")})`);
  }
  // a compaction cut before it deletes what its base covers: the next recovery deletes it, in increasing order (E2),
  // with the temporary files of lower runs
  {
    const emu = new Emu();
    put(run(emu, "m1", 1).e, "a"); put(run(emu, "m2", 2).e, "b");
    const c = run(emu, "m3", 3).e;
    put(c, "a");
    emu.create("tmp-3-m3-x", Buffer.from("left"));
    emu.before = (ev) => { if (ev.op === "unlink" && /^log-/.test(ev.arg)) throw new ProcessDeath("the compaction dies"); };
    attempt(() => c.compact());
    const left = emu.list().filter((x) => /^log-/.test(x)).length, gone: string[] = [];
    emu.before = undefined;
    emu.after = (ev) => { if (ev.op === "unlink" && /^log-/.test(ev.arg)) gone.push(ev.arg); };
    const e = again(emu, "m4", 4);
    emu.after = undefined;
    const names = emu.list();
    f.ok(left === 4 && !(e instanceof Error) && gone.join() === [1, 2, 3].map((k) => E.segName(k)).join() && !names.some((x) => x.startsWith("tmp-")) && names.includes(E.baseName(3)),
      `the clean-up of a compaction cut short: deleted ${gone.join()}; left ${names.join()} (${kindOf(e)})`);
  }
  // another run at the edges: one that creates the next segment while a compaction makes its own (the compaction is
  // fenced); a lower run that compacts twice while a fence makes its segment (the fence, the highest, still answers ok);
  // bytes another wrote to the open segment (the writer is fenced at its next check)
  {
    const emu = new Emu(), a = run(emu, "n1", 1).e;
    put(a, "a");
    let ans: string | undefined;
    emu.before = (ev) => { if (ev.op === "link" && ev.arg.startsWith("tmp-1-")) { emu.before = undefined; ans = run(emu, "n2", 2).ans; } };
    const c = attempt(() => a.compact());
    f.ok(ans === "ok" && c === "fenced" && String(put(a, "a")) === "fenced", `a compaction whose next segment a new run created answers ${c}`);
    const emu2 = new Emu(), low = run(emu2, "o1", 1).e;
    put(low, "a");
    emu2.before = (ev) => { if (ev.op === "create" && ev.arg.startsWith("tmp-2-")) { emu2.before = undefined; ans = `${low.compact()} ${low.compact()}`; } };
    const hi = run(emu2, "o2", 2);
    f.ok(ans === "ok ok" && hi.ans === "ok" && hi.e.version("a") === 1 && String(put(low, "a")) === "fenced", `the fence of the highest generation, a lower run compacting twice meanwhile (${ans}), answers ${hi.ans}`);
    const emu3 = new Emu(), w = run(emu3, "p1", 1).e;
    put(w, "a");
    const fd = emu3.openAppend(E.segName(1));
    emu3.append(fd, Buffer.from("x"));
    emu3.close(fd);
    const F = w.read("a").F;
    f.ok(F > 1 && String(put(w, "a")) === "fenced", `bytes another wrote to the open segment: the check reads the generation ${F}, above the writer's`);
  }
  // the real file system: what the engine calls durable is synced through the operating system, and a name that cannot be
  // read counts as taken
  {
    const dir = tmpDir("edges"), real = new E.RealFS(dir), calls: string[] = [];
    const was = { fsync: fs.fsyncSync, fdatasync: fs.fdatasyncSync, stat: fs.statSync }, nodeFs = fs as { statSync: unknown };
    let names: boolean[] = [];
    try {
      fs.fsyncSync = (fd) => { calls.push("fsync"); was.fsync(fd); };
      fs.fdatasyncSync = (fd) => { calls.push("fdatasync"); was.fdatasync(fd); };
      real.create("f", Buffer.from("x"));
      const fd = real.openAppend("f");
      real.append(fd, Buffer.from("y"));
      real.fdatasync(fd);
      real.close(fd);
      real.syncDir();
      const there = [real.exists("f"), real.exists("g")];
      nodeFs.statSync = () => { throw E.fsError("EPERM", "a name deleted while a process holds it open"); };
      names = [...there, real.exists("g")];
    } finally { fs.fsyncSync = was.fsync; fs.fdatasyncSync = was.fdatasync; nodeFs.statSync = was.stat; }
    f.ok(calls.join() === (process.platform === "win32" ? "fsync,fdatasync" : "fsync,fdatasync,fsync") && names.join() === "true,false,true",
      `the real file system: a file made whole, an append and the directory are synced (${calls.join()}); a name that is there, one that is not, one that cannot be read exist: ${names.join()}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// gate g8lock: starters racing on a stale LOCK-1

const replacer = (_: string, v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString("base64") : v);

/** every interleaving of the starters' file operations with at most `preempt` preemptions (a switch away from a
 *  starter that has not finished), as a search over states; `preempt` Infinity: every interleaving */
function exploreLock(E: Eng, starters: number, right: boolean, preempt: number, cap: number): { states: number; bad: string | null } {
  const init = new Emu();
  init.create("LOCK-1", Buffer.from(JSON.stringify({ pid: 99, nonce: "old", start: 0 })));
  init.syncDir();
  const actor = (i: number) => (fsys: ActorFS) => E.acquire(fsys, { pid: 100 + i, nonce: `s${i}`, alive: (p) => right && p >= 100 });
  type St = { emu: Emu; hists: Rec[][]; res: (Real.Acquired | string | null)[]; cur: number; pre: number };
  const seen = new Set<string>();
  let states = 0, bad: string | null = null, errors: string | null = null;
  const stack: St[] = [{ emu: init, hists: [...Array(starters)].map(() => []), res: Array(starters).fill(null), cur: -1, pre: 0 }];
  while (stack.length && !bad) {
    const s = stack.pop()!;
    const key = s.emu.fingerprint() + JSON.stringify(s.hists.map((h) => h.map((r) => [r.desc, r.code, r.val])), replacer) + JSON.stringify(s.res) + `|${s.cur}|${s.pre}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (++states > cap) return { states, bad: `more than ${cap} states` };
    const open = s.res.map((r, i) => (r === null ? i : -1)).filter((i) => i >= 0);
    if (!open.length) {
      const owners = s.res.filter((r): r is { ok: true; g: number } => typeof r === "object" && r !== null && r.ok).map((r) => r.g);
      if (new Set(owners).size !== owners.length) bad = `two starters hold one generation: ${owners.join(", ")} (G0)`;
      else if (right && owners.length > 1) bad = `${owners.length} owners with right judgments of death (the Claim of section 7)`;
      const err = s.res.find((r) => typeof r === "string");
      if (err) errors ??= err as string;
      continue;
    }
    for (const i of open) {
      const pre = s.pre + (s.cur >= 0 && s.cur !== i && s.res[s.cur] === null ? 1 : 0);
      if (pre > preempt) continue;
      const emu = s.emu.clone(), hists = s.hists.map((h) => [...h]), res = [...s.res];
      const o = step(emu, `s${i}`, actor(i), hists[i], 1, []);
      if (o.status === "done") res[i] = o.value;
      else if (o.status === "error") res[i] = `starter ${i} throws: ${(o.error as Error).message}`;
      stack.push({ emu, hists, res, cur: i, pre });
    }
  }
  return { states, bad: bad ?? errors };
}

function gateG8lock(E: Eng, f: Fails): void {
  const P3 = quick ? 1 : 3;
  const runs: [number, boolean, number][] = [[2, true, Infinity], [2, false, Infinity], [3, true, P3], [3, false, P3]];
  const counts: string[] = [];
  for (const [n, right, pre] of runs) {
    const { states, bad } = exploreLock(E, n, right, pre, 3_000_000);
    if (!f.ok(!bad, `G8, ${n} starters, judgments of death ${right ? "right" : "all wrong"}: ${bad}`)) return;
    counts.push(`${n} starters, ${right ? "right" : "wrong"} judgments, ${pre === Infinity ? "every interleaving" : `at most ${pre} preemptions`}: ${states} states`);
  }
  f.notes.push(counts.join("; "));
}

// ---------------------------------------------------------------------------------------------------------------
// gate g8fence: a writer paused at every file operation while a new run fences and seals

interface StepRes { kind: string; x?: string; ans?: string; F?: number; T?: Txn; expect?: number; view?: string; ops: [number, number] }

function writer(E: Eng, setupOnly: boolean) {
  return (fsys: ActorFS): StepRes[] => {
    const out: StepRes[] = [];
    const run = (kind: string, fn: () => Omit<StepRes, "kind" | "ops">) => { const k0 = fsys.k; const v = fn(); out.push({ kind, ...v, ops: [k0, fsys.k] }); };
    const a = E.acquire(fsys, { pid: 1, nonce: "w", alive: () => true });
    if (!a.ok) throw new Error("the writer's lock refused");
    const e = new E.Engine(fsys, { nonce: "w", store: "S" });
    if (e.fence(a.g) !== "ok") throw new Error("the writer is fenced at its start");
    const r = rng(77);
    let n = 0;
    const commit = (x: string) => run("commit", () => {
      const v = e.version(x), T = mkT(r, x, v + 1, commitId("w", ++n), 1, [], n % 3 === 0);
      return { x, T, expect: v, ans: e.commit(x, v, 1, T) };
    });
    const read = (x: string) => run("read", () => ({ x, F: e.read(x).F }));
    commit("a"); commit("b");
    run("setup", () => ({}));
    if (setupOnly) return out;
    commit("a"); read("a"); commit("b"); run("compact", () => ({ ans: e.compact() })); commit("a"); read("b"); commit("b"); read("a");
    return out;
  };
}

function newRun(E: Eng) {
  return (fsys: ActorFS): StepRes[] => {
    const out: StepRes[] = [];
    const run = (kind: string, fn: () => Omit<StepRes, "kind" | "ops">) => { const k0 = fsys.k; const v = fn(); out.push({ kind, ...v, ops: [k0, fsys.k] }); };
    const a = E.acquire(fsys, { pid: 2, nonce: "n", alive: () => false }); // the paused writer looks dead
    if (!a.ok) throw new Error(`the new run's lock refused (${a.why})`);
    const e = new E.Engine(fsys, { nonce: "n" });
    run("fence", () => ({ ans: e.fence(a.g) }));
    if (out[0].ans !== "ok") return out;
    run("view", () => ({ view: dump(e) }));
    const r = rng(88);
    let n = 0;
    const commit = (x: string) => run("commit", () => {
      const D = e.read(x), v = D.state?.v ?? 0, T = mkT(r, x, v + 1, commitId("n", ++n), a.g, [...D.records.keys()].filter((k) => k.startsWith("O:")));
      return { x, T, expect: v, ans: e.commit(x, v, a.g, T) };
    });
    commit("c"); commit("a");
    run("compact", () => ({ ans: e.compact() }));
    commit("c");
    run("compact", () => ({ ans: e.compact() })); // twice: the name of the segment after the writer's is free again
    commit("a");
    return out;
  };
}

/** the read that fixed the seal of the writer's last segment (the fence's linearization, durable-op6.md E3): the new
 *  run's last read of the segment below the one it created, before its first append; -1 before its fence */
function sealRead(E: Eng, hn: Rec[]): number {
  const firstAppend = hn.findIndex((r) => r.desc.startsWith("append"));
  if (firstAppend < 0) return -1;
  const made = hn.slice(0, firstAppend).filter((r) => /^link tmp-\S+ log-\d+\.viz$/.test(r.desc) && !r.code).pop();
  const m = made ? Number(/log-(\d+)\.viz$/.exec(made.desc)![1]) : 0;
  return hn.slice(0, firstAppend).filter((r) => r.desc === `read ${E.segName(m - 1)}` && !r.code).pop()?.at ?? -1;
}

/** a recovery on a copy of the directory, once the new run has fenced: it must give the reference model of the
 *  COMMIT frames appended in the global order, the writer's before the seal's read and every one of the new run's */
function midRecovery(E: Eng, emu: Emu, hn: Rec[], log: Entry[]): string | null {
  const Lz = sealRead(E, hn);
  if (Lz < 0) return null;
  const model = new MemoryStore();
  log.forEach((en, at) => {
    if (!en.bytes || (en.actor === "W" && at > Lz)) return;
    const a = E.at(en.bytes, E.unplaced(en.bytes));
    if (a.kind === "frame" && a.f.type === E.FT.COMMIT) { const b = a.f.body as unknown as { x: string; T: Txn }; applyTo(model, b.x, b.T); }
  });
  try {
    const R = recover(E, emu.clone(), "r0");
    return dump(R) === dump(model) ? null : "the store is not the frames within the seals";
  } catch (e) { return `it fails: ${(e as Error).message}`; }
}

/** two first fences on an empty directory, one paused at every file operation while the other runs whole: the store
 *  has one id, and a recovery reads it */
function firstFences(E: Eng, f: Fails): number {
  let schedules = 0;
  for (const [hA, hB] of [[1, 2], [2, 1]]) {
    const fencer = (nonce: string, h: number) => (fsys: ActorFS) => new E.Engine(fsys, { nonce, store: nonce }).fence(h);
    const len = (() => { const h: Rec[] = []; step(new Emu(), "A", fencer("A", hA), h, Infinity, []); return h.length; })();
    for (let i = 0; i <= len; i++) {
      schedules++;
      const emu = new Emu(), ha: Rec[] = [], hb: Rec[] = [];
      step(emu, "A", fencer("A", hA), ha, i, []);
      const b = step(emu, "B", fencer("B", hB), hb, Infinity, []);
      const a = step(emu, "A", fencer("A", hA), ha, Infinity, []);
      const where = `G8, two first fences (generations ${hA} and ${hB}), the first paused after ${i} operations`;
      if (!f.ok(a.status === "done" && b.status === "done", `${where}: a fence throws: ${a.status === "error" ? (a.error as Error).message : b.status === "error" ? (b.error as Error).message : "paused"}`)) return schedules;
      try { const r = new E.Engine(emu, { nonce: "r", store: "R" }); if (!f.ok(r.fence(3) === "ok" && r.store() !== "R", `${where}: the recovery's fence is fenced, or the store has no id`)) return schedules; }
      catch (e) { f.ok(false, `${where}: recovery fails: ${(e as Error).message}`); return schedules; }
    }
  }
  return schedules;
}

/** two overlapping fences (a wrong judgment of death): A of generation 2 paused at every file operation, B of
 *  generation 3 at every one of its own, and the directory crashed there (Emu.images): every image must recover the
 *  store the first run acknowledged, never a log with a gap (a successor's entry durable, its predecessor's lost) */
function overlappingFences(E: Eng, f: Fails): { schedules: number; images: number } {
  const base = new Emu(), r = rng(66), model = new MemoryStore();
  const w = new E.Engine(base, { nonce: "w", store: "S" });
  if (w.fence(1) !== "ok") throw new Error("overlap: no store");
  for (const x of ["a", "b"]) { const T = mkT(r, x, 1, commitId("w", x === "a" ? 1 : 2), 1, []); if (w.commit(x, 0, 1, T) !== "ok") throw new Error("overlap: no commit"); applyTo(model, x, T); }
  const want = dump(model);
  const fencer = (nonce: string, h: number) => (fsys: ActorFS) => new E.Engine(fsys, { nonce }).fence(h);
  const len = (h: number) => { const hist: Rec[] = []; step(base.clone(), "x", fencer("x", h), hist, Infinity, []); return hist.length; };
  const lenA = len(2), lenB = len(3);
  let schedules = 0, images = 0;
  for (let i = 0; i <= lenA; i++) for (let j = 0; j <= lenB; j++) {
    schedules++;
    const emu = base.clone(), ha: Rec[] = [], hb: Rec[] = [];
    step(emu, "A", fencer("A", 2), ha, i, []);
    step(emu, "B", fencer("B", 3), hb, j, []);
    for (const img of emu.images({ dirBound: 3, sectorBound: 1, max: 8 })) {
      images++;
      try {
        const R = new E.Engine(img.fs, { nonce: "r" });
        if (!f.ok(R.fence(9) === "ok" && dump(R) === want, `G8, overlapping fences, A paused after ${i}, B after ${j}: a crash image recovers another store`)) return { schedules, images };
      } catch (e) { f.ok(false, `G8, overlapping fences, A paused after ${i}, B after ${j}: a crash image does not recover: ${(e as Error).message}`); return { schedules, images }; }
    }
  }
  return { schedules, images };
}

/** a look (durable-op6.md 4.7, Lemma E4). At rest, it answers what a recovery of the directory answers, and changes no file:
 *  with the writer paused at every operation, with a new run paused at every one of its own, and on crash images. While the
 *  writer goes on, it answers the store after a prefix of the commits, with every one acknowledged before it began, or
 *  throws; the writer's answers are those that it gives alone. So with a new run that fences, commits and compacts between two
 *  operations of the look. A look throws only when the log changed under it, and says so: a good log is not called damaged.
 *  Each snapshot has the store's generation */
function gateLook(E: Eng, f: Fails): void {
  /** the store a look answers, and the generations of its snapshots */
  const lookAt = (fsys: ActorFS) => { const l = new E.Engine(fsys, { nonce: "l" }).look(); return { s: dump(l), F: [...new Set(l.list().map((x) => l.read(x).F))] }; };
  const CHANGED = "a look: the log changed while it was read";
  /** whether the log changed so that a look may throw: a base linked, a segment or a base removed, or two segments made, one of them above the look's own */
  const took = (h: Rec[]) => h.some((r) => !r.code && /^link \S+ BASE-|^unlink (log|BASE)-/.test(r.desc)) || h.filter((r) => !r.code && /^link \S+ log-/.test(r.desc)).length > 1;
  const asked = /^(list$|read |exists )/;
  let schedules = 0, images = 0, threw = 0, behind = 0;
  /** at rest: the same answer as a recovery of a clone, or both stop */
  const rest = (emu: Emu, where: string): boolean => {
    schedules++;
    const hist: Rec[] = [], l = step(emu, "L", lookAt, hist, Infinity, []);
    const wrote = hist.find((r) => !asked.test(r.desc));
    if (!f.ok(!wrote, `look, ${where}: a look does ${wrote?.desc} on the directory`)) return false;
    let F = 0;
    const r = attempt(() => { const e = new E.Engine(emu.clone(), { nonce: "r" }); e.fence(1000); F = Math.max(0, ...e.stops().fenced.filter((g) => g < 1000)); return dump(e); });
    if (l.status === "done" && !f.ok(l.value.F.every((g) => g === F), `look, ${where}: a look gives the generation ${l.value.F.join()} of a store of the generation ${F}`)) return false;
    const got = l.status === "done" ? l.value.s : l.status === "error" ? `throws (${(l.error as Error).message})` : "paused";
    return f.ok(got === r, `look, ${where}: a look answers another store than a recovery (${got.slice(0, 200)}; the recovery: ${r.slice(0, 200)})`);
  };
  if (!rest(new Emu(), "an empty directory")) return;
  // the writer: commits, a compaction, commits, a compaction twice in a row (the second takes the name that a look gave its own segment)
  const W = (fsys: ActorFS): StepRes[] => {
    const out: StepRes[] = [], e = new E.Engine(fsys, { nonce: "w", store: "S" }), r = rng(55);
    if (e.fence(1) !== "ok") throw new Error("the writer is fenced at its start");
    let n = 0;
    const commit = (x: string) => { const k = fsys.k, v = e.version(x), T = mkT(r, x, v + 1, commitId("w", ++n), 1, [], n % 3 === 0); out.push({ kind: "commit", x, T, expect: v, ans: e.commit(x, v, 1, T), ops: [k, fsys.k] }); };
    const compact = () => { const k = fsys.k; out.push({ kind: "compact", ans: e.compact(), ops: [k, fsys.k] }); };
    commit("a"); commit("b"); commit("a"); compact(); commit("b"); commit("c"); compact(); compact(); commit("a"); commit("b");
    return out;
  };
  const whole: Rec[] = [], alone = step(new Emu(), "W", W, whole, Infinity, []);
  if (!f.ok(alone.status === "done" && alone.value.every((s) => s.ans === "ok"), "look: the writer alone fails")) return;
  const commits = (alone as { value: StepRes[] }).value.filter((s) => s.kind === "commit"), len = whole.length;
  const m = new MemoryStore(), prefixes = [dump(m), ...commits.map((s) => { applyTo(m, s.x!, s.T!); return dump(m); })];
  const ackedAt = (k: number) => commits.filter((s) => s.ops[1] <= k).length, sentAt = (k: number) => commits.filter((s) => s.ops[0] < k).length;
  const stride = quick ? 7 : 1;
  for (let i = 0; i <= len; i += stride) {
    const emu = new Emu(), hw: Rec[] = [];
    step(emu, "W", W, hw, i, []);
    if (!rest(emu, `the writer paused after ${i} operations`)) return;
    if (i % 5 === 0) for (const img of emu.images({ dirBound: 2, sectorBound: 1, max: 6 })) { images++; if (!rest(img.fs, `the writer crashed after ${i} operations`)) return; }
    // the look paused after each of its operations, the writer going on by a few of its own, or to its end
    for (let j = 1; j < 40; j++) {
      let over = false;
      for (const d of [1, 4, 15, 40, len]) {
        const at = emu.clone(), h = [...hw], hl: Rec[] = [], log: Entry[] = [];
        if (step(at, "L", lookAt, hl, j, log).status !== "paused") { over = true; break; }
        schedules++;
        step(at, "W", W, h, d, log);
        const l = step(at, "L", lookAt, hl, Infinity, log), w = step(at, "W", W, h, Infinity, log), where = `the writer paused after ${i} operations, a look after ${j}, the writer ${d} more`;
        if (!f.ok(w.status === "done" && w.value.every((s) => s.ans === "ok"), `look, ${where}: the writer's answers change`)) return;
        if (l.status === "error") {
          threw++;
          const why = (l.error as Error).message, gone = took(h.slice(i, i + d));
          if (!f.ok(why === CHANGED && gone, `look, ${where}: a look throws (${why}), and the log ${gone ? "changed" : "did not"}`)) return;
          continue;
        }
        if (l.status === "done" && !f.ok(l.value.F.every((g) => g === 1), `look, ${where}: a look gives the generation ${l.value.F.join()} of a store of the generation 1`)) return;
        const v = l.status === "done" ? prefixes.indexOf(l.value.s) : -1;
        if (!f.ok(v >= ackedAt(i) && v <= sentAt(i + d), `look, ${where}: the store after ${v} commits, of which ${ackedAt(i)} were acknowledged before the look and ${sentAt(i + d)} sent by its end`)) return;
        if (v < ackedAt(i + d)) behind++;
      }
      if (over) break;
    }
  }
  // a new run paused at each of its operations, the writer (of generation 1) at some of its own
  const base = new Emu(), baseHist: Rec[] = [], baseLog: Entry[] = [];
  step(base, "W", writer(E, true), baseHist, Infinity, baseLog);
  for (let i = 0; i <= 40; i += quick ? 20 : 4) for (let j = 0; ; j += stride) {
    const emu = base.clone(), hw = [...baseHist], hn: Rec[] = [], log = [...baseLog];
    step(emu, "W", writer(E, false), hw, i, log);
    const n = step(emu, "N", newRun(E), hn, j, log);
    if (!rest(emu, `the writer paused after ${i} operations, a new run after ${j}`)) return;
    if (n.status !== "paused") break;
  }
  // the new run fences, commits and compacts between two operations of a look: from its start or on its way; after a commit of the writer that
  // the look may have missed; and with a commit whose check came before the new run's segment and whose append before that run's read (`cut`)
  let news = 0, during = 0, sealed = 0;
  const wall: Rec[] = [...baseHist], wAlone = step(base.clone(), "W", writer(E, false), wall, Infinity, []);
  if (!f.ok(wAlone.status === "done", "look: the writer of generation 1 alone fails")) return;
  const W1 = (wAlone as { value: StepRes[] }).value.filter((s) => s.kind === "commit"), B = baseHist.length;
  const appended = (h: Rec[], s: StepRes, k: number) => h.slice(s.ops[0], Math.min(s.ops[1], k)).some((r) => r.desc.startsWith("append"));
  const cuts = W1.filter((s) => s.ops[0] >= B).map((s) => wall.findIndex((r, k) => k >= s.ops[0] && r.desc.startsWith("append")) - B), ways = quick ? [0, 20] : Array.from({ length: 18 }, (_, k) => 5 * k);
  const plans: { wi: number; starts: number[] | null; more: number }[] = [...(quick ? [0, 9] : [0, 3, 9, 25, 60]).flatMap((wi) => [{ wi, starts: ways, more: 0 }, { wi, starts: [0], more: 8 }]), ...(quick ? cuts.slice(0, 1) : cuts).map((wi) => ({ wi, starts: null, more: 1 }))];
  for (const { wi, starts, more } of plans) {
    // the new run whole, on what the writer leaves it: its commits, and where in its operations each is
    const left = base.clone(), hl0 = [...baseHist], hw1: Rec[] = [];
    step(left, "W", writer(E, false), hl0, wi + more, [...baseLog]);
    const n1 = step(left, "N", newRun(E), hw1, Infinity, []);
    if (!f.ok(n1.status === "done" && n1.value.every((s) => s.kind !== "commit" || s.ans === "ok"), `look: the new run alone fails, the writer paused after ${wi + more} operations`)) return;
    const N1 = (n1 as { value: StepRes[] }).value, NC = N1.filter((s) => s.kind === "commit"), fence = N1.find((s) => s.kind === "fence")!;
    const mine = W1.filter((s) => appended(wall, s, B + wi + more)), first = W1.filter((s) => appended(wall, s, B + wi)).length;
    const m2 = new MemoryStore(), pre = [dump(m2)];
    for (const s of [...mine, ...NC]) { applyTo(m2, s.x!, s.T!); pre.push(dump(m2)); }
    for (const i of starts ?? Array.from({ length: hw1.findIndex((r) => r.at === sealRead(E, hw1)) }, (_, k) => k + 1)) for (let j = 1, last = false; !last; j += quick && starts ? 3 : 1) for (const d of [3, 11, 30, 200]) {
      const emu = base.clone(), hw = [...baseHist], hn: Rec[] = [], hl: Rec[] = [], log = [...baseLog];
      step(emu, "W", writer(E, false), hw, wi, log);
      step(emu, "N", newRun(E), hn, i, log);
      if (step(emu, "L", lookAt, hl, j, log).status !== "paused") { last = true; break; }
      if (more) step(emu, "W", writer(E, false), hw, more, log);
      step(emu, "N", newRun(E), hn, d, log);
      schedules++; news++;
      const l = step(emu, "L", lookAt, hl, Infinity, log), where = `the writer paused after ${wi} operations, a new run after ${i}, a look after ${j}, ${more ? `the writer ${more} more, ` : ""}the new run ${d} more`;
      // (a commit that the writer appends, and the new run seals, between two segments that the look reads)
      const came = hw.slice(B + wi, B + wi + more).find((r) => r.desc.startsWith("append"))?.at ?? -1, reads = hl.filter((r) => r.desc.startsWith("read log-")).map((r) => r.at);
      if (came >= 0 && reads.some((at) => at < came) && reads.some((at) => at > came)) sealed++;
      if (l.status === "error") {
        threw++; during++;
        const why = (l.error as Error).message, gone = took([...hw.slice(B + wi), ...hn.slice(i)]);
        if (!f.ok(why === CHANGED && gone, `look, ${where}: a look throws (${why}), and the log ${gone ? "changed" : "did not"}`)) return;
        continue;
      }
      const got = l.status === "done" ? l.value : { s: "", F: [] }, v = pre.indexOf(got.s), low = first + NC.filter((s) => s.ops[1] <= i).length, high = mine.length + NC.filter((s) => s.ops[0] < i + d).length;
      if (!f.ok(v >= low && v <= high, `look, ${where}: the store after ${v} commits, between ${low} and ${high} expected`)) return;
      if (!f.ok(got.F.every((g) => (g === 2 || (g === 1 && v <= mine.length && fence.ops[1] > i))), `look, ${where}: a look gives the generation ${got.F.join()}`)) return;
    }
  }
  // a store with a log: its run writes the bodies again and lets their file go, or stops, between any two operations of a look. That is no damage: a look that cannot answer says that the log changed
  const logged = (kind: string, acks: number[]) => (fsys: ActorFS): { from: number; e: Real.Engine } => {
    const e = new E.Engine(fsys, { nonce: "w", store: "S" });
    let n = 0;
    const change = (c: Change): void => { const its = { gen: 1, c: commitId("w", ++n) }; if (e.change(1, { c: its.c, clock: { now: n, next: n }, log: partOf("L", e.log("L"), [c], its).part }) !== "ok") throw new Error("a change is refused"); acks.push(fsys.k); };
    const put = (): void => { const body = { text: `message ${n}` }; change({ do: "append", key: "\"k\"", size: sizeOf("\"k\"", body), time: n + 1, body }); };
    acks.length = 0;
    e.fence(1);
    change({ do: "make", id: "i", layouts: [{ pieces: 1, type: null }], limits: { age: 1000, room: { bytes: 1e6, policy: "oldest" }, largest: 4000 } });
    put(); put(); put();
    if (kind !== "a stop") e.compact();
    const from = fsys.k;
    if (kind === "a stop") { put(); e.stop(1, { why: "closed" }); e.close(); } else { while (e.tend() === "more"); put(); put(); }
    return { from, e };
  };
  const count = (fsys: ActorFS): number => new E.Engine(fsys, { nonce: "l" }).look().log("L")!.pieces[0]!.records.count;
  for (const kind of ["bodies written again", "a stop"]) {
    const acks: number[] = [], all: Rec[] = [], w0 = step(new Emu(), "W", logged(kind, acks), all, Infinity, []);
    if (!f.ok(w0.status === "done", `look, ${kind}: the run alone fails (${w0.status === "error" ? (w0.error as Error).message : w0.status})`) || w0.status !== "done") return;
    const { from } = w0.value, at = [...acks], many = (k: number): number => at.filter((a) => a <= k).length - 1;
    let went = 0, answered = 0;
    const few = quick && kind !== "a stop";
    for (let i = from; i < all.length; i += few ? 2 : 1) for (let j = 0; ; j++) {
      const begun = new Emu(), h0: Rec[] = [], l0: Rec[] = [];
      step(begun, "W", logged(kind, acks), h0, i, []);
      if (step(begun, "L", count, l0, j, []).status !== "paused") break;
      for (let d = 1; i + d <= all.length; d += few ? 3 : 1) {
        const emu = begun.clone(), hw = [...h0], hl = [...l0];
        step(emu, "W", logged(kind, acks), hw, d, []);
        schedules++;
        const l = step(emu, "L", count, hl, Infinity, []), where = `look, ${kind}: the run at operation ${i}, a look at ${j}, the run ${d} further`;
        if (l.status === "error") { went++; if (!f.ok(l.error instanceof E.LogChanged && l.error.message === CHANGED && hw.slice(i).some((r) => /^(link|unlink) /.test(r.desc)), `${where}: ${(l.error as Error).message}`)) return; continue; }
        const got = l.status === "done" ? l.value : -1;
        answered++;
        // (one that was written, and not yet answered, may be there)
        if (!f.ok(got >= many(i) && got <= many(i + d) + 1, `${where}: ${got} messages, between ${many(i)} and ${many(i + d) + 1} expected`)) return;
      }
    }
    if (!f.ok(went > 5 && answered > 50, `look, ${kind}: ${went} looks met a log that changed, and ${answered} answered`)) return;
    // damage is told as what it is, also while a file is made that is not of the log: a start refuses such a store before it has written anything
    const emu = new Emu();
    step(emu, "W", logged(kind, acks), [], kind === "a stop" ? Infinity : from, []);
    if (kind === "a stop") emu.cut(E.segName(1), E.scan(emu.read(E.segName(1))).frames[2]!.end); else emu.unlink(E.bodyName(1));
    if (!rest(emu, `${kind}, and then damage`)) return;
    const hl: Rec[] = [];
    step(emu, "L", count, hl, 4, []);
    emu.create("LOCK-7", Buffer.from("{}"));
    const l = step(emu, "L", count, hl, Infinity, []), why = l.status === "error" ? (l.error as Error).message : l.status;
    if (!f.ok(why.startsWith("damage: "), `look, ${kind}, and then damage, beside a lock that is made: ${why}`)) return;
  }
  // an engine that stopped at an error of the file system, or was closed, answers no look
  const sore = new Emu(), dead = new E.Engine(sore, { nonce: "b" });
  dead.fence(1);
  sore.before = (e) => { if (e.op === "fdatasync") throw Object.assign(new Error("EIO"), { code: "EIO" }); };
  attempt(() => dead.commit("a", 0, 1, mkT(rng(5), "a", 1, commitId("b", 1), 1, [])));
  sore.before = undefined;
  f.ok(String(attempt(() => { dead.look(); return "a store"; })).includes("stopped at an error"), "look: an engine that stopped at an error of the file system answers a look");
  const over = new E.Engine(new Emu(), { nonce: "c" });
  over.fence(1); over.close();
  f.ok(String(attempt(() => over.look())).includes("closed"), "look: a closed engine answers a look");
  f.ok(threw > 0 && behind > 0, `look: the schedules reached a log that changed (${threw}) and a look behind the writer (${behind})`);
  f.ok(during > 0 && sealed > 0, `look: the schedules reached a look whose log a new run compacted (${during}), and one with a commit between two segments that it reads (${sealed})`);
  f.notes.push(`${schedules} schedules (${news} with a new run between two operations of the look), ${images} crash images; ${threw} looks threw at a log that changed, ${behind} were behind the writer`);
}

/** three runs alive at once (two wrong judgments of death): a writer of generation 1 paused within its second commit, a start of
 *  generation 2 and one of generation 3, each paused at every file operation; then each goes on to its end. The last run is not
 *  refused, and has each commit that was answered `ok`; the one before it commits nothing once the last has made its segment */
function threeRuns(E: Eng, f: Fails): { schedules: number; between: number } {
  const r = rng(91), Ts = new Map<string, Txn>(), T = (who: string, v: number, g: number): Txn => { const k = `${who} ${v}`; if (!Ts.has(k)) Ts.set(k, mkT(r, "a", v, commitId(who, v), g, [])); return Ts.get(k)!; };
  const run = (who: string, g: number, commits: number) => (fsys: ActorFS): { ans: string[]; v: number } => {
    const e = new E.Engine(fsys, { nonce: who, store: "S" }), ans: string[] = [e.fence(g)], v = ans[0] === "ok" ? e.version("a") : -1;
    for (let k = 1; k <= commits && ans[0] === "ok"; k++) ans.push(e.commit("a", v + k - 1, g, T(who, v + k, g)));
    return { ans, v };
  };
  const W = run("w", 1, 2), A = run("m", 2, 1), B = run("n", 3, 1), all: Rec[] = [];
  const w0 = new Emu(); step(w0, "W", W, all, Infinity, []);
  const lenOf = (emu: Emu, a: typeof W) => { const h: Rec[] = []; step(emu, "x", a, h, Infinity, []); return h.length; }, la = lenOf(w0.clone(), A), appends = all.map((x, i) => (x.desc.startsWith("append") ? i : -1)).filter((i) => i >= 0), at = appends[appends.length - 1];
  let schedules = 0, between = 0;
  for (const i of quick ? [at] : Array.from({ length: all.length - at }, (_, k) => at + k)) for (let j = 1; j <= la; j++) for (let k = 1, over = false; !over; k++) {
    schedules++;
    const emu = new Emu(), hw: Rec[] = [], ha: Rec[] = [], hb: Rec[] = [], log: Entry[] = [], where = `G8, three runs, the writer paused after ${i} operations, the next start after ${j}, the last one after ${k}`;
    step(emu, "W", W, hw, i, log); step(emu, "A", A, ha, j, log);
    over = step(emu, "B", B, hb, k, log).status !== "paused";
    const w = step(emu, "W", W, hw, Infinity, log), a = step(emu, "A", A, ha, Infinity, log), b = step(emu, "B", B, hb, Infinity, log);
    const reads = hb.filter((x) => x.desc.startsWith("read log-")).map((x) => x.at), came = hw.filter((x) => x.desc.startsWith("append")).pop()?.at ?? -1;
    if (reads.some((t) => t < came) && reads.some((t) => t > came)) between++;
    for (const [o, who] of [[w, "the writer"], [a, "the next start"], [b, "the last one"]] as const) if (!f.ok(o.status === "done", `${where}: ${who} ${o.status === "error" ? `throws: ${(o.error as Error).message}` : "is paused"}`)) return { schedules, between };
    if (w.status !== "done" || a.status !== "done" || b.status !== "done") return { schedules, between };
    const answered = w.value.ans.slice(1).filter((x) => x === "ok").length + a.value.ans.slice(1).filter((x) => x === "ok").length;
    if (!f.ok(b.value.ans.join() === "ok,ok" && b.value.v >= answered, `${where}: the last one answers ${b.value.ans.join()} on a store of ${b.value.v} commits, and ${answered} were answered`)) return { schedules, between };
    try { const last = new E.Engine(emu, { nonce: "r", store: "S" }); if (!f.ok(last.fence(4) === "ok" && last.version("a") === b.value.v + 1, `${where}: a later recovery has ${last.version("a")} commits, not ${b.value.v + 1}`)) return { schedules, between }; }
    catch (e) { f.ok(false, `${where}: a later recovery fails: ${(e as Error).message}`); return { schedules, between }; }
  }
  f.ok(between > 0, "G8, three runs: no schedule has a commit between two segments that the last one reads");
  return { schedules, between };
}

function gateG8fence(E: Eng, f: Fails): void {
  const first = firstFences(E, f);
  if (f.list.length) return;
  const over = overlappingFences(E, f);
  if (f.list.length) return;
  const three = threeRuns(E, f);
  if (f.list.length) return;
  // the writer's setup, alone
  const base = new Emu(), baseLog: Entry[] = [], baseHist: Rec[] = [];
  const s0 = step(base, "W", writer(E, true), baseHist, Infinity, baseLog);
  if (!f.ok(s0.status === "done", `G8: the writer's setup fails (${s0.status === "error" ? (s0.error as Error).message : s0.status})`)) return;
  const K = baseHist.length;
  // the lengths of the two runs alone
  const lenOf = (actor: (fsys: ActorFS) => StepRes[], emu: Emu, hist: Rec[]) => { const h = [...hist]; step(emu, "x", actor, h, Infinity, []); return h.length; };
  const wLen = lenOf(writer(E, false), base.clone(), baseHist) - K;
  const nLen = (() => { const emu = base.clone(); const h: Rec[] = []; step(emu, "N", newRun(E), h, Infinity, []); return h.length; })();
  const stride = quick ? 5 : 1;
  let schedules = 0, fencedW = 0, voidW = 0;
  for (let i = 0; i <= wLen; i += i + stride > wLen && i < wLen ? wLen - i : stride) {
    for (let j = 0; j <= nLen; j += j + stride > nLen && j < nLen ? nLen - j : stride) {
      schedules++;
      const emu = base.clone(), log = [...baseLog], hw = [...baseHist], hn: Rec[] = [];
      const w1 = step(emu, "W", writer(E, false), hw, i, log);
      const n1 = step(emu, "N", newRun(E), hn, j, log);
      const w2 = step(emu, "W", writer(E, false), hw, Infinity, log);
      const where = `W paused after ${i} of its operations, N after ${j}`;
      // with the writer done and the new run paused after its fence: a recovery reads the frames within the seals
      const mid = midRecovery(E, emu, hn, log);
      if (!f.ok(!mid, `G8, ${where}, a recovery with the new run paused: ${mid}`)) return;
      const n2 = step(emu, "N", newRun(E), hn, Infinity, log);
      for (const [o, who] of [[w1, "W"], [n1, "N"], [w2, "W"], [n2, "N"]] as const) if (o.status === "error") { f.ok(false, `G8, ${where}: ${who} throws: ${(o.error as Error).stack}`); return; }
      if (w2.status !== "done" || n2.status !== "done") { f.ok(false, `G8, ${where}: a run did not finish`); return; }
      const W = w2.value, N = n2.value;
      const ops = (h: Rec[], s: StepRes) => h.slice(s.ops[0], s.ops[1]);
      // the read that fixed the seal of the writer's last segment
      const fenceStep = N.find((s) => s.kind === "fence")!;
      if (!f.ok(fenceStep.ans === "ok", `G8, ${where}: the new run's fence answers ${fenceStep.ans}`)) return;
      const Lz = sealRead(E, hn);
      if (!f.ok(Lz >= 0, `G8, ${where}: no read fixed the seal`)) return;
      // the writer's commits: applied exactly when appended before Lz (E3, SA2g); ok only then (E2 (a))
      const model = new MemoryStore();
      let fencedSeen = false;
      for (const s of W) {
        if (s.kind === "commit") {
          const ap = ops(hw, s).find((r) => r.desc.startsWith("append"));
          const inside = !!ap && ap.at < Lz;
          if (inside) applyTo(model, s.x!, s.T!);
          else if (ap) voidW++;
          if (!f.ok(s.ans !== "ok" || inside, `G8, ${where}: the writer's commit ${s.T!.state.c} answers ok, appended ${ap ? `at ${ap.at}, after the seal's read at ${Lz}` : "never"} (E2 (a))`)) return;
          if (!f.ok(!fencedSeen || s.ans === "fenced", `G8, ${where}: the writer's commit after a fenced answer answers ${s.ans}`)) return;
          if (s.ans === "fenced") { fencedSeen = true; fencedW++; }
          if (!f.ok(s.ans !== "conflict", `G8, ${where}: the writer's commit answers conflict`)) return;
        } else if (s.kind === "read") {
          const st = ops(hw, s).find((r) => r.desc.startsWith("exists"));
          if (!f.ok(s.F === 1 ? !!st && st.at < Lz : true, `G8, ${where}: the writer's check passes (F = 1) after the seal's read (K6)`)) return;
          if (!f.ok(!st || st.at < Lz || s.F! > 1, `G8, ${where}: the writer's check after the fence reads F = ${s.F} (K6)`)) return;
          if (s.F! > 1) fencedSeen = true;
        } else if (s.kind === "compact" && s.ans === "fenced") fencedSeen = true;
      }
      const view = N.find((s) => s.kind === "view")!.view;
      if (!f.ok(view === dump(model), `G8, ${where}: the new run reads a store that is not the writer's frames within the seal`)) return;
      for (const s of N) if (s.kind === "commit") {
        if (!f.ok(s.ans === "ok", `G8, ${where}: the new run's commit answers ${s.ans}`)) return;
        applyTo(model, s.x!, s.T!);
      }
      // a later recovery gives the same store
      let R: Real.Engine;
      try { R = recover(E, emu, "r3"); } catch (e) { f.ok(false, `G8, ${where}: the later recovery fails: ${(e as Error).message}`); return; }
      if (!f.ok(dump(R) === dump(model) && !R.report.quarantined.length, `G8, ${where}: the later recovery gives a store that is not the reference model's`)) return;
    }
  }
  f.ok(fencedW > 0 && voidW > 0, `G8: the schedules reached fenced commits (${fencedW}) and void frames (${voidW})`);
  f.notes.push(`${first} schedules of two first fences; ${over.schedules} of two overlapping fences, ${over.images} crash images of them; ${three.schedules} of three runs, ${three.between} with a commit between two segments that the last one reads; ${schedules} schedules (the writer paused at each of ${wLen} operations${stride > 1 ? ` by ${stride}` : ""}, the new run at each of ${nLen}); ${fencedW} commits answered fenced, ${voidW} frames beyond a seal`);
}

// ---------------------------------------------------------------------------------------------------------------
// gates g5real and g8real: real processes

const thisFile = fileURLToPath(import.meta.url);
const XS = ["a", "b", "c"];
/** the deterministic i-th commit of the real-process workload, on the store as it stands */
function nthTxn(i: number, D: Snapshot): Txn {
  const x = XS[i % XS.length], v = (D.state?.v ?? 0) + 1;
  return mkT(rng(31 + i), x, v, commitId(`k${i}`, i), 0, [...D.records.keys()].filter((k) => k.startsWith("O:")), i % 4 === 0);
}
/** the reference model's store after the first k commits of that workload */
function refAfter(k: number): string {
  const m = new MemoryStore();
  for (let i = 0; i < k; i++) { const x = XS[i % XS.length]; applyTo(m, x, nthTxn(i, m.read(x))); }
  return dump(m);
}
const aliveReal = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code === "EPERM"; } };

/** a child process: `writer DIR` commits the workload until it is killed or fenced; `locker DIR N` takes the lock */
async function child(role: string, dir: string): Promise<void> {
  const E = await load();
  const fsys = new E.RealFS(dir);
  const say = (s: string) => fs.writeSync(1, `${s}\n`);
  if (role === "locker") {
    say(JSON.stringify(E.acquire(fsys, { pid: process.pid, nonce: `p${process.pid}`, alive: aliveReal })));
    await new Promise<void>((res) => { process.stdin.on("end", () => res()); process.stdin.resume(); });
    return;
  }
  const a = E.acquire(fsys, { pid: process.pid, nonce: `p${process.pid}`, alive: aliveReal });
  if (!a.ok) { say(`refused ${a.why}`); return; }
  const e = new E.Engine(fsys, { nonce: `p${process.pid}`, store: "S" });
  if (e.fence(a.g) !== "ok") { say("fenced"); return; }
  say("ready");
  for (;;) {
    const i = XS.reduce((s, x) => s + e.version(x), 0), x = XS[i % XS.length];
    const ans = e.commit(x, e.version(x), a.g, nthTxn(i, e.read(x)));
    if (ans === "ok") say(`ack ${i}`);
    else { say(ans); break; }
  }
  await new Promise<void>((res) => { process.stdin.on("end", () => res()); process.stdin.resume(); });
}

interface Kid { p: ChildProcess; lines: string[]; exited: Promise<void> }
function spawnKid(args: string[]): Kid {
  const p = spawn(process.execPath, [...process.execArgv, thisFile, "--child", ...args], { stdio: ["pipe", "pipe", "inherit"] });
  const kid: Kid = { p, lines: [], exited: new Promise((res) => p.on("close", () => res())) }; // close: after the last line of its output
  let buf = "";
  p.stdout!.on("data", (d: Buffer) => { buf += d.toString(); const parts = buf.split("\n"); buf = parts.pop()!; kid.lines.push(...parts); });
  return kid;
}
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
async function until(cond: () => boolean, ms: number): Promise<boolean> { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) return false; await sleep(5); } return true; }
const lastAck = (k: Kid) => k.lines.filter((l) => l.startsWith("ack ")).map((l) => Number(l.slice(4))).reduce((a, b) => Math.max(a, b), -1);

async function gateG5real(E: Eng, f: Fails): Promise<void> {
  const dir = tmpDir("g5"), rounds = quick ? 3 : 8, r = rng(55);
  let total = 0;
  for (let round = 0; round < rounds; round++) {
    const kid = spawnKid(["writer", dir]);
    if (!f.ok(await until(() => kid.lines.includes("ready"), 30_000), `G5 round ${round}: the child did not start (${kid.lines.join("; ")})`)) { kid.p.kill("SIGKILL"); return; }
    await until(() => lastAck(kid) >= 0, 10_000);
    await sleep(20 + Math.floor(r() * 300));
    kid.p.kill("SIGKILL");
    await kid.exited;
    const acked = lastAck(kid) + 1;
    const fsys = new E.RealFS(dir), a = E.acquire(fsys, { pid: process.pid, nonce: `g5r${round}`, alive: aliveReal });
    if (!f.ok(a.ok, `G5 round ${round}: the lock refused after the kill (${a.ok ? "" : a.why})`)) return;
    const e = new E.Engine(fsys, { nonce: `g5r${round}` });
    let ans: string;
    try { ans = e.fence((a as { g: number }).g); } catch (err) { f.ok(false, `G5 round ${round}: recovery fails: ${(err as Error).message}`); return; }
    const k = XS.reduce((s, x) => s + e.version(x), 0);
    if (!f.ok(ans === "ok" && k >= acked && k <= acked + 1 && dump(e) === refAfter(k), `G5 round ${round}: recovery gives ${k} commits, ${acked} acknowledged, ${dump(e) === refAfter(k) ? "the reference store" : "not the reference store"}`)) return;
    total = k;
    e.close(); E.release(fsys, (a as { g: number }).g, `g5r${round}`);
  }
  f.notes.push(`${rounds} kills of a writing child; ${total} commits recovered in all`);
}

async function gateG8real(E: Eng, f: Fails): Promise<void> {
  // the lock: children racing on a stale LOCK-1
  const dead = spawn(process.execPath, ["-e", ""]);
  await new Promise((res) => dead.on("exit", res));
  const rounds = quick ? 2 : 5, n = 4;
  for (let round = 0; round < rounds; round++) {
    const dir = tmpDir("g8lock");
    fs.writeFileSync(path.join(dir, "LOCK-1"), JSON.stringify({ pid: dead.pid, nonce: "old", start: 0 }));
    const kids = [...Array(n)].map(() => spawnKid(["locker", dir]));
    const all = await until(() => kids.every((k) => k.lines.length > 0), 60_000);
    const res = kids.map((k) => (k.lines[0] ? JSON.parse(k.lines[0]) as Real.Acquired : null));
    for (const k of kids) k.p.stdin!.end();
    await Promise.all(kids.map((k) => k.exited));
    if (!f.ok(all, "G8 real: a locker did not answer")) return;
    const owners = res.filter((x) => x?.ok).map((x) => (x as { g: number }).g);
    if (!f.ok(new Set(owners).size === owners.length && owners.length <= 1, `G8 real round ${round}: owners of generations [${owners}] (G0, the Claim)`)) return;
  }
  // fencing: a child writes; this process takes over (it judges the child dead) and fences it
  const dir = tmpDir("g8fence");
  const kid = spawnKid(["writer", dir]);
  if (!f.ok(await until(() => lastAck(kid) >= 20, 30_000), `G8 real: the writer did not commit (${kid.lines.slice(0, 3).join("; ")})`)) { kid.p.kill("SIGKILL"); return; }
  const fsys = new E.RealFS(dir), a = E.acquire(fsys, { pid: process.pid, nonce: "g8n", alive: () => false });
  const e = new E.Engine(fsys, { nonce: "g8n" });
  const ans = a.ok ? e.fence(a.g) : "refused";
  const seen = XS.reduce((s, x) => s + e.version(x), 0);
  const stopped = await until(() => kid.lines.includes("fenced"), 10_000);
  kid.p.stdin!.end();
  if (!stopped) kid.p.kill("SIGKILL");
  await kid.exited;
  f.ok(ans === "ok" && stopped, `G8 real: the takeover's fence answers ${ans}; the writer ${stopped ? "was" : "was not"} answered fenced`);
  f.ok(lastAck(kid) + 1 <= seen && dump(e) === refAfter(seen), `G8 real: the writer acknowledged ${lastAck(kid) + 1} commits, the fencing run reads ${seen}`);
  f.notes.push(`${rounds} races of ${n} lockers; a takeover fenced a writer after ${lastAck(kid) + 1} acknowledged commits`);
  e.close();
}

// ---------------------------------------------------------------------------------------------------------------
// gate texts: the bytes of the files (5.6, 6.3), against the definition written a second time (test/texts.ts)

const FILES = "6c10ecc8c2eb86a9cbeb16f285b5bead64b385c3a239993a7c822e5a0bdb6191";

/** a frame of the format of 6.3 whose body is the text `text`, canonical or not */
function rawFrame(type: number, x: string, text: string): Buffer {
  const sha = (...parts: Buffer[]) => crypto.createHash("sha256").update(Buffer.concat(parts)).digest("base64").slice(0, 43).replaceAll("+", "-").replaceAll("/", "_");
  const body = Buffer.from(text, "utf8"), name = Buffer.from(x, "utf8").toString("base64").replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
  const h = Buffer.from(`VIZ1${String.fromCharCode(type)}${(0x1_0000_0000 + body.length).toString(16).slice(1)}${name}.`, "latin1");
  return Buffer.concat([h, Buffer.from(sha(h)), body, Buffer.from(sha(h, body))]);
}
/** the frame of the format that wrote FILES: two lengths in binary (four bytes and two), the instance as it is, each hash its 32 bytes */
function frameBefore(type: number, x: string, text: string): Buffer {
  const sha = (...parts: Buffer[]) => { const h = crypto.createHash("sha256"); for (const p of parts) h.update(p); return h.digest(); };
  const xb = Buffer.from(x, "utf8"), body = Buffer.from(text, "utf8"), head = Buffer.alloc(11);
  head.write("VIZF", 0, "latin1"); head.writeUInt8(type, 4); head.writeUInt32BE(body.length, 5); head.writeUInt16BE(xb.length, 9);
  const h = Buffer.concat([head, xb]);
  return Buffer.concat([h, sha(h), body, sha(h, body)]);
}

function gateTexts(E: Eng, f: Fails): void {
  {
    // (a commit has no bound on its entries, and an argument list has one: 150,000 pieces are more than it takes)
    const n = 150_000, f1 = E.frameOf(E.FT.COMMIT, "x", ["[1", ...Array.from({ length: n - 1 }, () => ",1"), "]"]);
    f.ok(f1.equals(E.encodeFrame(E.FT.COMMIT, "x", Array.from({ length: n }, () => 1))), "a frame of 150,000 pieces is the one of their text");
  }
  const x = "x", run = (emu: Emu, nonce: string, g: number) => { const e = new E.Engine(emu, { nonce, store: "S" }); if (e.fence(g) !== "ok") throw new Error("fenced"); return e; };
  /** the chain on the engine: three runs, a compaction, a stop record; `n` commits, the last in the log */
  const chain = (n: number, each: (emu: Emu, T: Txn, e: Real.Engine) => void = () => {}) => {
    const emu = new Emu();
    let e = run(emu, "r1", 1);
    for (let i = 1; i <= n; i++) {
      if (i === 15 || i === 30) { e.stop(e.generation(), { why: "the end", n: i }); e = run(emu, `r${i}`, e.generation() + 1); }
      const D = e.read(x), T = prepare({ ...chainSpec(D, i, e.generation()), read: D });
      if (e.commit(x, D.state?.v ?? 0, e.generation(), T) !== "ok") throw new Error(`commit ${i} is refused`);
      for (const s of emu.list()) before(emu, s); // (a compaction names the length of a segment that it deletes)
      if (i === 19 && e.compact() !== "ok") throw new Error("no compaction");
      each(emu, T, e);
    }
    return { emu, e };
  };
  /** The files as the format of FILES would have them: each frame in that format, after the filler that it had there, and each length of a segment that a body names (the
   *  `seal` of a SEG, the `len` of a SEAL) the one it had. So FILES stays, and says that the format is all that changed. `ends`: of each segment, where a frame that ends here ended there */
  const ends = new Map<number, Map<number, number>>();
  const there = (seg: number, end: number): number => { const v = ends.get(seg)?.get(end); if (v === undefined) throw new Error(`no frame of ${E.segName(seg)} ends at ${end}`); return v; };
  const reframed = (name: string, b: Uint8Array): Buffer => {
    const k = Number(/^log-(\d+)\.viz$/.exec(name)?.[1] ?? 0), out: Buffer[] = [], its = new Map<number, number>();
    let size = 0;
    const { frames, bad: end } = E.scan(b);
    if (end !== b.length) bad.push(`${name} is not made of whole frames`);
    for (const fr of frames) {
      const y = fr.body as Record<string, Json>;
      const body = fr.type === E.FT.SEG && y.seal !== undefined ? { ...y, seal: there(k - 1, y.seal as number) } : fr.type === E.FT.SEAL ? { ...y, len: there(y.seg as number, y.len as number) } : y;
      const f1 = frameBefore(fr.type, fr.x, plain(body)), rem = SECTOR - (size % SECTOR);
      if (k && 43 + Buffer.byteLength(fr.x, "utf8") > rem) { out.push(Buffer.alloc(rem, 0xff)); size += rem; }
      out.push(f1); size += f1.length; its.set(fr.end, size);
    }
    if (k) ends.set(k, its);
    return Buffer.concat(out);
  };
  const files = (emu: Emu) => emu.list().map((name) => `${name} ${crypto.createHash("sha256").update(before(emu, name)).digest("hex")}`).join("\n");
  /** a file as the version of FILES wrote it: a stop record had no `end`, which is to be the end of the last commit of its run */
  const before = (emu: Emu, name: string): Uint8Array => {
    const b = emu.bytes(name), its = /^STOP-(\d+)$/.exec(name);
    if (!its) return /^(log|BASE)-/.test(name) ? reframed(name, b) : b;
    const { end, ...rest } = JSON.parse(Buffer.from(b).toString("utf8")) as { end?: { n: number; size: number } } & Record<string, Json>;
    const last = end && emu.list().includes(E.segName(end.n)) ? E.scan(emu.bytes(E.segName(end.n))).frames.filter((q) => q.type === E.FT.COMMIT).at(-1)!.end : end?.size;
    if (!end || last !== end.size) bad.push(`${name} says that its log ended at ${end?.size}, and its last commit ends at ${last}`);
    return Buffer.from(canonical(rest), "utf8");
  };
  const bad: string[] = [], all: string[] = [];
  const last = chain(40, (emu, T, e) => {
    const k = Math.max(...emu.list().map((n) => Number(/^log-(\d+)\.viz$/.exec(n)?.[1] ?? 0)));
    const b = emu.bytes(E.segName(k)), fr = E.scan(b).frames.filter((q) => q.type === E.FT.COMMIT).at(-1);
    if (T.state.v !== 19 && (!fr || !b.subarray(fr.start, fr.end).equals(rawFrame(E.FT.COMMIT, x, plain({ x, expect: T.state.v - 1, g: e.generation(), nonce: `r${e.generation() === 1 ? 1 : e.generation() * 15 - 15}`, T }))))) bad.push(`the frame of commit ${T.state.v} is not of the canonical bytes`);
    const D = e.read(x), res = check(D, { g: e.generation(), expect: T.state.c });
    if (res.verdict !== "pass") bad.push(`commit ${T.state.v} does not check`);
    all.push(files(emu));
  });
  for (const name of last.emu.list().filter((n) => /^(BASE|log)-/.test(n))) for (const fr of E.scan(last.emu.bytes(name)).frames)
    if (!last.emu.bytes(name).subarray(fr.start, fr.end).equals(rawFrame(fr.type, fr.x, plain(fr.body)))) bad.push(`${name}: a frame of type ${fr.type} is not of the canonical bytes`);
  f.ok(!bad.length, `the bytes of the files: ${bad.slice(0, 3).join("; ")} (${bad.length})`);
  f.ok(hashText(all.join("\n")) === FILES, `the files of the chain are not those of the version before (${hashText(all.join("\n"))})`);

  // a caller's transaction that does not stay as it was: the index and the log, recovered, are of one reading of it
  const disk = new Map<Store, Emu>();
  const again = readAgain(() => { const emu = new Emu(), e = run(emu, "r1", 1); disk.set(e, emu); return e; }, (s) => run(disk.get(s)!, "r2", 2));
  f.ok(!again.length, `a transaction whose fields do not stay as they were: ${again.slice(0, 3).join("; ")} (${again.length})`);

  // a file whose frames are whole and hold JSON that is not canonical (no version of the engine writes one), and one of a damaged
  // record: a run that recovers it checks and goes on as on the canonical text
  /** the frames of the log and of the snapshot written again, each COMMIT and BASE with its text changed by `to` */
  const rewrite = (emu: Emu, to: (t: string) => string) => {
    for (const name of emu.list().filter((n) => /^(BASE|log)-/.test(n))) {
      let out: Buffer = Buffer.alloc(0);
      for (const fr of E.scan(emu.bytes(name)).frames) {
        const t = plain(fr.body), one = rawFrame(fr.type, fr.x, fr.type === E.FT.COMMIT || fr.type === E.FT.BASE ? to(t) : t);
        out = Buffer.concat([out, name.startsWith("log") ? E.placed(out.length, one) : one]);
      }
      emu.damage(name, out);
    }
  };
  const goOn = (to: (t: string) => string, n: number) => {
    const { emu } = chain(n);
    rewrite(emu, to);
    const e = run(emu, "z", 9), D = e.read(x), res = check(D, { g: 9 }), T = prepare({ ...chainSpec(D, n + 1, 9), read: D });
    const ans = attempt(() => e.commit(x, D.state!.v, 9, T)), after = check(e.read(x), { g: 9 });
    return { failed: res.verdict === "breach" ? res.failed : [res.verdict], next: plain(T), ans, after: after.verdict, dump: dump(e), compacted: e.compact(), files: emu.list().filter((l) => l.startsWith("BASE-")).map((l) => `${l} ${crypto.createHash("sha256").update(emu.bytes(l)).digest("hex")}`).join("\n") };
  };
  for (const n of [19, 25]) { // (the snapshot alone, and commits above it)
    const as = goOn((t) => t, n);
    f.ok(as.failed.join() === "pass" && as.ans === "ok" && as.after === "pass" && as.files !== "", `the log written again as it was: ${JSON.stringify(as).slice(0, 300)}`);
    for (const [what, to] of NOT_CANONICAL) {
      const got = goOn(to, n);
      f.ok(JSON.stringify(got) === JSON.stringify(as), `a log of ${n} commits ${what}: the check says ${got.failed.join("; ")}, then ${got.ans}, ${got.after}${got.next === as.next ? "" : "; another next commit"}${got.files === as.files ? "" : "; another snapshot"}`);
    }
    const c = `${n}:chain.${n}`, hurt = goOn((t) => t.split(`"message":{"list":[0,{"a":${n},"b":"deep"},"last"],"text":"the message"`).join(`"message":{"list":[0,{"a":${n},"b":"deep"},"last"],"text":"the massage"`), n).failed.join("; ");
    f.ok(hurt === `K5: the outbox entries of chain.${n} do not hash to hout; K3: O:${c}:1 does not hash to its hash in live`, `a log of ${n} commits with an entry of the last damaged: the check says ${hurt}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------

type Gate = (E: Eng, f: Fails) => void | Promise<void>;
// edges first: it takes a tenth of a second
const GATES: [string, Gate][] = [["edges", gateEdges], ["texts", gateTexts], ["g3", gateG3], ["g8lock", gateG8lock], ["g8fence", gateG8fence], ["look", gateLook], ["g4", gateG4]];
const REAL: [string, Gate][] = [["g5real", gateG5real], ["g8real", gateG8real]];

async function main(): Promise<number> {
  checkArgs(["quick", "no-mutants", "real"], { gate: [...GATES, ...REAL].map(([n]) => n), mutant: MUTATIONS.map((m) => m.name) });
  const only = argOf("gate"), onlyMutant = argOf("mutant");
  const noMutants = process.argv.includes("--no-mutants"), real = process.argv.includes("--real");
  const every = [...GATES, ...REAL];
  // a selection that runs nothing is an error, never an empty pass
  if (only && !every.some(([n]) => n === only)) throw new Error(`unknown gate ${only}; the gates: ${every.map(([n]) => n).join(", ")}`);
  if (onlyMutant && !MUTATIONS.some((m) => m.name === onlyMutant)) throw new Error(`unknown mutation ${onlyMutant}; the mutations: ${MUTATIONS.map((m) => m.name).join(", ")}`);
  if (onlyMutant && noMutants) throw new Error("--mutant and --no-mutants exclude each other");
  if (onlyMutant && only && REAL.some(([n]) => n === only)) throw new Error("the mutations run against the gates on the emulated file system, not the real-process ones");
  const gates = GATES.filter(([n]) => !only || n === only);
  const reals = REAL.filter(([n]) => (only ? n === only : real));
  let failed = 0;
  const t0 = performance.now();
  const attemptGate = async (E: Eng, g: Gate) => { const f = new Fails(); try { await g(E, f); } catch (e) { f.list.push(`throws: ${(e as Error).stack ?? e}`); } return f; };
  if (!onlyMutant) {
    console.log("the engine's code:");
    for (const [n, g] of [...gates, ...reals]) {
      const t = performance.now(), f = await attemptGate(await load(), g), ms = performance.now() - t;
      console.log(`  ${f.list.length ? "FAIL" : "ok  "} ${n} (~${(ms / 1000).toFixed(1)} s)${f.list.map((x) => `\n         ${x}`).join("")}${f.list.length ? "" : f.notes.map((x) => `\n         ${x}`).join("")}`);
      if (f.list.length) failed++;
    }
  }
  if (!noMutants && gates.length) {
    console.log("the mutations (those of G6 that M5 carries, and some beyond them); each must fail the gate it names:");
    for (const mu of MUTATIONS.filter((m) => !onlyMutant || m.name === onlyMutant)) {
      // (with --gate, every mutation meets that gate, and one that is another's may survive it)
      const at = only ?? mu.gate, f = await attemptGate(await load(mu), GATES.find(([n]) => n === at)![1]), res = f.list.length > 0;
      // (one that cannot run is not one that its gate finds)
      const broken = f.list.some((x) => /\b(ReferenceError|TypeError)\b/.test(x)), bad = broken || (!res && at === mu.gate);
      console.log(`  ${res && !broken ? "ok  " : bad ? "FAIL" : "--  "} ${mu.name}: ${mu.what}: ${broken ? "it cannot run" : res ? `fails ${at}` : `survives gate ${at}`}`);
      if (res) console.log(`         ${at}: ${f.list[0].split("\n")[0]}`);
      if (bad) failed++;
    }
  }
  console.log(failed ? `durable-engine: ${failed} FAILED` : `durable-engine: ${passed({ gate: only, code: !onlyMutant, mutants: noMutants || !gates.length ? 0 : MUTATIONS.length, one: onlyMutant })}${!reals.length ? ` (not run: ${REAL.map(([n]) => n).join(", ")}, on real processes: --real)` : ""} (~${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return failed ? 1 : 0;
}

if (process.argv[2] === "--child") {
  await child(process.argv[3], process.argv[4]);
  process.exit(0);
}
let code = 1;
try { code = await main(); } finally { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); }
process.exit(code);
