// Milestone M3 of docs/design/durable-proof.md (section 9): the gates of the store of the durable runtime,
// src/runtime/store/ (the interface, the reference model, CHECK, the deletion rule with D1 and D2's holds, fencing at
// the interface, the fault-injecting store). Each gate runs on the store's code as it is, and on each mutation of G6
// that M3's code carries (and some beyond G6: K2 without its extra records, and no K0, among them); every gate must pass on the code
// (the converse: no false alarm on an honest store), and every mutation must fail the gate that its row names.
//
//   ref     the reference model (2.3, durable-op6.md 3.1): fence, commit (ok, conflict, fenced), list, outbox, reads
//           that are copies;
//   check   CHECK on a correct chain passes; each kind of witness (K0 to K6) is reported, a fenced check is not a
//           breach, and the breach names what 5.5 lists;
//   texts   5.6 and 6.3: what a commit stores of each record, and what each hash is of, are its canonical bytes (the definition
//           written again in test/texts.ts), and the texts of a fixed chain are those of the versions before; a value changed after its
//           text was made or read is hashed and stored as changed; a store's text that is not canonical checks as the same
//           value, and a damaged one is the breach it was;
//   rule    the deletion rule of 3.4, clause by clause (D1; settled; acknowledged and out of the response index; D2's
//           holds and their lifts);
//   g2      G2 (8.2), on a small runtime written here over the real store and CHECK (M4a wrote the real one): for each
//           commit of a workload, a lost update (a second executor of the same generation, the lock failed, commits
//           first), every strict part of the commit answered `ok` and every part answered `conflict`, each also with
//           the rest applied later (right after the commit, after 1 to 6, 8 or 10 more points, or at the end of the
//           run; `--quick`: fewer), with and without a crash before the commit's check, then a restart; at every check,
//           S1 to S3 of durable-p5.md at a pass and N at a failure (the breach names every effect since the last pass),
//           and, with no crash and nothing left for later, the first check after the commit reports it. The converse:
//           the honest store, a crash at every point and a restart, and no breach;
//   p5run   the run of durable-p5.md section 3.1 (two faulty commits, two crashes), on the faulty store: reported;
//   op6     fencing at the interface: the run of durable-op6.md section 1 (named, through the holds); an executor
//           paused at every point, a takeover by a second one paused at each of its points in turn, then the first
//           resumed alone or the two in turn, also with the second one's first commit applied in part (no breach on an
//           honest store, Lemma D, and every effect a fenced receiver takes named at every check, P4F); a commit that
//           applies and whose answer follows a fence (`fenced`, and its run stops);
//   models  the bounded models of test/durable-p5.ts and test/durable-op6.ts, checked against this code: seeded random
//           walks over the models' own transitions (600 per configuration, 60 with `--quick`), and at every state the transaction the store's code computes for each
//           commit (the keys it deletes, the live set with its statuses and holds) and the verdict of its CHECK (pass,
//           fenced or breach, and the keys a breach names) must be the model's.
//
//   tsx test/durable-store.ts [--quick] [--gate NAME] [--mutant NAME | --no-mutants]
// With --quick (part of `npm test`), the gates run fewer cases. A mutation runs against the gate that its row names.
// The exit code is 1 when a gate fails on the code, or a mutation passes its gate or cannot run (with --gate, all of them run
// against that one, and another gate's mutation that survives it is reported, not failed). An unknown --gate or --mutant, or --mutant with --no-mutants, is an error.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkArgs, passed } from "./durable-args.js";
import type * as Real from "../src/runtime/store/index.js";
import type { CommitId, RecordKey, Snapshot, StoredRecord, Txn, CheckResult, Plan } from "../src/runtime/store/index.js";
import * as P5 from "./durable-p5.js";
import * as O6 from "./durable-op6.js";
import { checkNames } from "./names.js";
import { CHANGES, NOT_CANONICAL, chainSpec, hashText, hashesOf, long, ownEmpty, plain, readAgain, remade, type Changed } from "./texts.js";

type M = typeof Real;
const here = path.dirname(fileURLToPath(import.meta.url));
const storeDir = path.join(here, "..", "src", "runtime", "store");
const quick = process.argv.includes("--quick");
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };

// ---------------------------------------------------------------------------------------------------------------
// The mutations of G6 that M3's code carries (section 9), and some beyond G6. Each is a text of src/runtime/store/
// replaced in a copy of the directory.

interface Mutation { name: string; gate: string; what: string; file: string; from: string; to: string }
const MUTATIONS: Mutation[] = [
  { name: "no-D1", gate: "rule", what: "D1 removed: a commit deletes the commit record of the state record it read", file: "rule.ts",
    from: "if (e.input === null) return !(read !== null && e.key === commitKey(read.v, read.c));", to: "if (e.input === null) return true;" },
  { name: "no-ack-mark", gate: "rule", what: "the deletion rule without the `acknowledged` mark: a pending input's record is released", file: "rule.ts",
    from: "return e.input.status === \"acknowledged\" && !index.has(e.key);", to: "return !index.has(e.key);" },
  { name: "no-horizon", gate: "rule", what: "the deletion rule without the response horizon", file: "rule.ts",
    from: "return e.input.status === \"acknowledged\" && !index.has(e.key);", to: "return e.input.status === \"acknowledged\";" },
  { name: "no-holds", gate: "rule", what: "R4 removed: no holds (D2)", file: "rule.ts", from: "if (readGen < s.g && !released(e, D.state, s.index)) {", to: "if (false) {" },
  { name: "o2b-read-hold", gate: "ref", what: "O2 (b) judged on the read's hold, not the one R4 raises in the same commit (a raised hold lifted)", file: "rule.ts",
    from: "const h = held.get(e.key);", to: "const h = e.held;" },
  { name: "no-version-check", gate: "ref", what: "no version check in the store (SA2)", file: "memory.ts",
    from: "if (this.version(x) !== expect || g !== this.F) return \"conflict\";", to: "if (g !== this.F) return \"conflict\";" },
  { name: "no-R1", gate: "ref", what: "R1 removed: the commit does not compare the generation", file: "memory.ts",
    from: "if (g < this.F) return \"fenced\";\n    if (this.version(x) !== expect || g !== this.F) return \"conflict\";", to: "if (this.version(x) !== expect) return \"conflict\";" },
  { name: "no-extra", gate: "check", what: "beyond G6: K2 without the extra records (a lost update's witness)", file: "check.ts",
    from: "if (extra.length) failed.push(", to: "if (false) failed.push(" },
  { name: "no-K0", gate: "check", what: "beyond G6: no K0 (the executor's expectation)", file: "check.ts",
    from: "if (o.expect !== undefined && (S?.c ?? null) !== o.expect)", to: "if (false)" },
  // the witnesses of CHECK, each clause alone, and what the runtime takes from the records it writes
  { name: "no-K1", gate: "check", what: "K1 removed: records without a state record", file: "check.ts", from: "if (D.records.size) failed.push(", to: "if (false) failed.push(" },
  { name: "no-K4-above", gate: "check", what: "K4 without its bound: a key of live above the state record's version", file: "check.ts", from: "if (parseKey(e.key).v > S.v) failed.push", to: "if (false) failed.push" },
  { name: "no-K4-manifest", gate: "check", what: "K4 without the comparison of the manifest and the state record", file: "check.ts", from: "if (S.man.v !== S.v || S.man.c !== S.c) failed.push", to: "if (false) failed.push" },
  { name: "K3-outbox-only", gate: "check", what: "K3 on the outbox entries only: a commit record changed under its key passes", file: "check.ts",
    from: "if (r && sha256(r) !== e.hash)", to: "if (r && r.kind === \"outbox\" && sha256(r) !== e.hash)" },
  { name: "K5-key-order", gate: "ref", what: "K5 with the entries of a commit in the order of their keys (10 before 2): a sound commit of ten messages is a breach", file: "check.ts",
    from: ".sort((a, b) => parseKey(a.key).j - parseKey(b.key).j)", to: "" },
  { name: "breach-settled-unnamed", gate: "check", what: "5.5: a settled unit named `may have been handed`", file: "check.ts", from: "e?.kind === \"outbox\" && e.status === \"settled\" ? \"settled\" : mem", to: "mem" },
  { name: "breach-ids-unnamed", gate: "check", what: "5.5: a breach names an input without its ids", file: "check.ts", from: "ids: r.input.ids, response: r.response, status", to: "ids: [], response: r.response, status" },
  { name: "breach-response-unnamed", gate: "check", what: "5.5: a breach names an input without its response", file: "check.ts", from: "ids: r.input.ids, response: r.response, status", to: "ids: r.input.ids, response: null, status" },
  { name: "breach-tombs-unnamed", gate: "check", what: "R6: a breach does not name the tombstones", file: "check.ts", from: "tombs: [...(D.state?.man.tomb ?? [])]", to: "tombs: []" },
  { name: "echo-any-sender", gate: "rule", what: "O2 (a): the echo of one VIZ sender lifts the holds of another's records", file: "rule.ts",
    from: " && r?.kind === \"commit\" && r.input?.from === s.echo.from)", to: ")" },
  { name: "commit-hprev-lost", gate: "ref", what: "3.3: the commit record and the manifest without the hash of the state record read", file: "rule.ts", from: "const hprev = read ? stateHash(read) : null;", to: "const hprev = null;" },
  { name: "commit-hprev-whole", gate: "ref", what: "I2-F5: `hprev` is of the whole state record read, and not its commit's `hstate`", file: "rule.ts", from: "const hprev = read ? stateHash(read) : null;", to: "const hprev = read ? sha256(read) : null;" },
  { name: "commit-hstate-lost", gate: "ref", what: "3.3: the commit record without the hash of its state record", file: "rule.ts", from: "hstate: sha256(state)", to: "hstate: \"\"" },
  { name: "manifest-input-lost", gate: "ref", what: "3.3: the manifest without the ids of its input", file: "rule.ts", from: "input: input ? [...input.ids] : null, n: outbox.length", to: "input: null, n: outbox.length" },
  { name: "commit-trace-lost", gate: "ref", what: "3.3: the commit record without the step's trace", file: "rule.ts", from: "trace: s.trace ?? null", to: "trace: null" },
  { name: "live-unsorted", gate: "ref", what: "5.6: live not in the order of its keys (two runs write different bytes for one state)", file: "rule.ts",
    from: "const live = [...m.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));", to: "const live = [...m.values()].reverse();" },
  { name: "prepare-damaged-read", gate: "ref", what: "3.3: a commit computed from a read without its own commit record", file: "rule.ts", from: "if (read && head?.kind !== \"commit\") throw", to: "if (false) throw" },
  { name: "canonical-unsorted", gate: "ref", what: "5.6: the keys of an object in the order they were written", file: "canonical.ts", from: "!== undefined).sort()", to: "!== undefined)" },
  { name: "canonical-unsafe-number", gate: "ref", what: "5.6: a number that is not a safe integer written", file: "canonical.ts", from: "if (!Number.isSafeInteger(u)) throw", to: "if (false) throw" },
  { name: "model-conflict-first", gate: "ref", what: "durable-op6.md 3.1: a commit of a fenced generation on another version answers conflict (a breach, where a fence is none)", file: "memory.ts",
    from: "if (g < this.F) return \"fenced\";\n    if (this.version(x) !== expect || g !== this.F) return \"conflict\";", to: "if (this.version(x) !== expect) return \"conflict\";\n    if (g < this.F) return \"fenced\";\n    if (g !== this.F) return \"conflict\";" },
  { name: "model-key-again", gate: "ref", what: "2.3: the reference model takes a key it already holds", file: "memory.ts", from: "for (const k of t.recs.keys()) if (this.has(x, k)) throw", to: "for (const k of t.recs.keys()) if (false) throw" },
  { name: "model-list-stateless", gate: "ref", what: "2.3: list() without an instance that has records and no state record (its breach is never seen)", file: "memory.ts",
    from: ".filter(([, i]) => i.reg !== null || i.recs.size > 0)", to: ".filter(([, i]) => i.reg !== null)" },
  { name: "stop-record-again", gate: "ref", what: "R6: a second stop record of a generation replaces the first", file: "memory.ts", from: "    if (stopRecs.has(g)) return;\n", to: "" },
  { name: "faulty-ungated", gate: "ref", what: "8.2: the faulty store applies an operation of a fenced generation though SA2g holds", file: "faulty.ts", from: "return this.anyGen || g >= this.inner.generation();", to: "return true;" },
  { name: "faulty-stale-nothing", gate: "ref", what: "8.2: the faulty store's lost update applies nothing", file: "faulty.ts",
    from: "if (p.kind === \"stale\") { for (const o of ops) this.apply(x, o); return \"ok\"; }", to: "if (p.kind === \"stale\") return \"ok\";" },
  { name: "kept-unasked", gate: "texts", what: "5.6 (CT): the text of a value taken though the value was changed since", file: "canonical.ts", from: "if (k && still(u, k.parts, 0) >= 0)", to: "if (k)" },
  { name: "kept-never-used", gate: "texts", what: "5.6 (CT): no kept text is used: each is made at every hash", file: "canonical.ts", from: "if (k && still(u, k.parts, 0) >= 0)", to: "if (k && still(u, k.parts, 0) < -1)" },
  { name: "kept-any-object", gate: "texts", what: "5.6 (CT): an object in the place of another is not seen", file: "canonical.ts", from: "if (!Object.is(v, parts[at++])) return -1;", to: "const was = parts[at++]; if (!Object.is(v, was) && !(typeof v === \"object\" && v !== null && typeof was === \"object\" && was !== null)) return -1;" },
  { name: "kept-long-by-start", gate: "texts", what: "5.6 (CT): a long text is compared by its length and its first characters", file: "canonical.ts", from: "if (!Object.is(v, parts[at++])) return -1;", to: "const was = parts[at++]; if (!Object.is(v, was) && !(typeof v === \"string\" && typeof was === \"string\" && v.length > 64 && v.length === was.length && v.slice(0, 64) === was.slice(0, 64))) return -1;" },
  { name: "kept-whatever-it-holds", gate: "texts", what: "5.6 (CT): the text of many small values is kept, and their parts with it", file: "canonical.ts", from: "return chars >= 32 * parts;", to: "return true;" },
  { name: "string-pair-split", gate: "texts", what: "5.6: a long string is cut between the halves of a pair (each is then escaped)", file: "canonical.ts", from: "=== 0xd800) end--;", to: "=== 0xd800) end += 0;" },
  { name: "kept-value-unasked", gate: "texts", what: "5.6 (CT): a value that differs from the one its text was made of is not seen", file: "canonical.ts", from: "if (!Object.is(v, parts[at++])) return -1;", to: "at++;" },
  { name: "kept-names-unasked", gate: "texts", what: "5.6 (CT): a field under another name is not seen", file: "canonical.ts", from: "if (at < 0 || k !== parts[at++]) return -1;", to: "if (at < 0) return -1; at++;" },
  { name: "kept-count-unasked", gate: "texts", what: "5.6 (CT): a field that is gone from the end of a value is not seen", file: "canonical.ts", from: "ks.length !== parts[at++]) return -1;", to: "at++ < 0) return -1;" },
  { name: "kept-length-unasked", gate: "texts", what: "5.6 (CT): an element that is gone from the end of a value is not seen", file: "canonical.ts", from: "if (v.length !== parts[at++]) return -1;", to: "at++;" },
  { name: "kept-longer-unasked", gate: "texts", what: "5.6 (CT): an array that is longer than it was is not seen", file: "canonical.ts", from: "if (v.length !== parts[at++]) return -1;", to: "if (v.length < (parts[at++] as number)) return -1;" },
  { name: "kept-not-plain", gate: "texts", what: "5.6 (CT): an object that is not plain any more is written by its kept text", file: "canonical.ts", from: "if ((proto !== Object.prototype && proto !== null) || ks", to: "if (ks" },
  { name: "kept-accessor-asked", gate: "texts", what: "5.6 (CT): an accessor in the place of a field is asked, and what it answers taken for data", file: "canonical.ts", from: "Object.getOwnPropertyDescriptor(o, k)?.value", to: "(o as Record<PropertyKey, unknown>)[k]" },
  { name: "commit-reads-again", gate: "texts", what: "2.3: the version beside the register is read from the caller's record after its text was made", file: "memory.ts", from: "return { ...r };", to: "return r;" },
  { name: "commit-key-read-again", gate: "texts", what: "2.3: a record's key is of another read of it than its text", file: "memory.ts", from: "const k = keyOf(r);", to: "const k = keyOf(one);" },
  { name: "commit-array-any", gate: "texts", what: "2.1: a record that is an array, whose text has none of its fields", file: "memory.ts", from: "if (![Object.prototype, null].includes(", to: "if (!Array.isArray(r) && ![Object.prototype, null].includes(" },
  { name: "commit-id-any", gate: "texts", what: "2.1: a key made of a commit id that is no string", file: "memory.ts", from: "if (typeof r.c !== \"string\") throw", to: "if (false) throw" },
  { name: "commit-version-any", gate: "texts", what: "2.1: a key made of a version that is no whole number, or such a version compared", file: "memory.ts", from: "if (!Number.isSafeInteger(r.v)) throw", to: "if (false) throw" },
  { name: "commit-number-any", gate: "texts", what: "2.1: a key made of an entry's number that is no whole number", file: "memory.ts", from: "if (entry && (r as StoredRecord).kind", to: "if (false && (r as StoredRecord).kind" },
  { name: "commit-deletes-any", gate: "texts", what: "2.3: a key to delete that is no string taken", file: "memory.ts", from: "if (typeof k !== \"string\") throw", to: "if (false) throw" },
  { name: "commit-asked-once", gate: "texts", what: "2.3: a commit that an accessor of T made while T was read is not seen", file: "memory.ts", from: "    if (since) return since;\n", to: "" },
  { name: "insert-key-read-again", gate: "texts", what: "2.3: the key of a record inserted is of another read of it than its text", file: "memory.ts", from: "k = keyOf(one);", to: "k = keyOf(r);" },
  { name: "commit-deletes-late", gate: "texts", what: "2.3: the keys to delete are read after the store has changed", file: "memory.ts", from: "del: [...del] };", to: "get del() { return [...T.del]; } };" },
  { name: "text-not-canonical", gate: "texts", what: "6.3: the store keeps a record's text with its keys in the order they were given in", file: "memory.ts", from: "    recs.set(k, canonical(r));", to: "    recs.set(k, JSON.stringify(r));" },
  { name: "no-K3", gate: "texts", what: "K3 removed: a record whose stored text was damaged is not named (an entry of an earlier commit passes)", file: "check.ts", from: "if (r && sha256(r) !== e.hash)", to: "if (false)" },
  { name: "no-K6", gate: "check", what: "R2 removed: the check does not read the fence (no K6)", file: "check.ts",
    from: "if (D.F > o.g) return { verdict: \"fenced\"", to: "if (false) return { verdict: \"fenced\"" },
];

let tmpRoot: string | null = null; // created at the first mutation, removed in main's finally
async function load(mu?: Mutation): Promise<M> {
  if (!mu) return await import("../src/runtime/store/index.js");
  tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-store-"));
  const dir = path.join(tmpRoot, mu.name, "store");
  fs.cpSync(storeDir, dir, { recursive: true });
  fs.cpSync(path.join(storeDir, "..", "log"), path.join(dir, "..", "log"), { recursive: true });
  const f = path.join(dir, mu.file), src = fs.readFileSync(f, "utf8");
  const n = src.split(mu.from).length - 1;
  if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${mu.file}`);
  checkNames(mu.name, mu.file, src, src.replace(mu.from, () => mu.to));
  fs.writeFileSync(f, src.replace(mu.from, () => mu.to));
  return await import(pathToFileURL(path.join(dir, "index.ts")).href);
}

/** a gate collects its failures; it stops at the first few */
class Fails {
  list: string[] = [];
  ok(cond: boolean, what: string) { if (!cond && this.list.length < 5) this.list.push(what); return cond; }
}

// ---------------------------------------------------------------------------------------------------------------
// gate ref: the reference model

function gateRef(M: M, f: Fails): void {
  const s = new M.MemoryStore(), x = "x";
  f.ok(s.fence(1) === "ok" && s.fence(1) === "fenced" && s.fence(0) === "fenced", "fence(h) is ok only above F");
  const D0 = s.read(x);
  f.ok(D0.F === 1 && D0.state === null && D0.records.size === 0 && s.list().length === 0, "an empty instance reads empty, with F");
  const T1 = M.prepare({ read: D0, c: M.commitId("a", 1), g: 1, payload: { n: 1 }, step: "timer", outbox: [{ queue: { port: "q" }, message: "m1" }], index: new Set(), acked: new Set(), firstOfRun: true });
  f.ok(s.commit(x, 1, 1, T1) === "conflict" && s.read(x).state === null && s.read(x).records.size === 0, "a commit on another version is a conflict and changes nothing");
  f.ok(s.commit(x, 0, 2, T1) === "conflict" && s.read(x).state === null, "a commit of a generation above F is a conflict and changes nothing");
  f.ok(s.commit(x, 0, 1, T1) === "ok", "a commit on its version and generation is ok");
  const D1 = s.read(x);
  f.ok(D1.state?.v === 1 && D1.records.size === 2 && s.list().join() === "x", "a commit applies whole: the register, the commit record and the outbox entry");
  f.ok(s.outbox(x).length === 1 && s.outbox(x)[0].status === "unsettled", "outbox(x) projects the entries and their status");
  f.ok(M.check(D1, { g: 1, expect: T1.state.c }).verdict === "pass", "the chain checks");
  const T2 = M.prepare({ read: D1, c: M.commitId("a", 2), g: 1, payload: { n: 2 }, step: "timer", index: new Set(), acked: new Set(), firstOfRun: false });
  f.ok(s.commit(x, 0, 1, T2) === "conflict" && s.read(x).state?.v === 1, "a stale version is a conflict and changes nothing (SA2)");
  f.ok(s.fence(2) === "ok", "fence(2)");
  f.ok(s.commit(x, 1, 1, T2) === "fenced" && s.read(x).state?.v === 1 && s.read(x).records.size === 2, "a commit of a generation below F is fenced and changes nothing (R1)");
  const D2 = s.read(x);
  D2.records.clear(); (D2.state as { v: number }).v = 99;
  f.ok(s.read(x).records.size === 2 && s.read(x).state?.v === 1, "a read is a copy: changing it changes no record");
  // canonical JSON: no holes, plain objects only; an undefined field is left out
  const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
  f.ok(throws(() => M.canonical(Array(2))) && throws(() => M.canonical([1, , 2])) && throws(() => M.canonical(new Date(0))) && throws(() => M.canonical({ a: new Map() }))
    && M.canonical({ a: 1, b: undefined }) === '{"a":1}' && M.canonical(Object.create(null)) === "{}", "canonical JSON refuses an array with a hole and an object that is not plain, and leaves out an undefined field");
  f.ok(M.canonical({ b: 1, a: { d: [2, 1], c: -0 } }) === '{"a":{"c":0,"d":[2,1]},"b":1}' && [1.5, NaN, Infinity, 2 ** 53].every((v) => throws(() => M.canonical({ v }))) && M.canonical(2 ** 53 - 1) === "9007199254740991",
    "canonical JSON sorts the keys of every object and refuses a number that is not a safe integer");
  // the reference model's own refusals: a fenced commit is `fenced` whatever its version; a key it holds is not taken
  // again; an instance with records and no state record is listed; a stop record is written once
  const sf = new M.MemoryStore(); sf.fence(1); sf.commit(x, 0, 1, T1); sf.fence(2);
  f.ok(sf.commit(x, 0, 1, T2) === "fenced", "a commit of a fenced generation on another version is fenced, not a conflict");
  f.ok(throws(() => sf.commit(x, 1, 2, { ...T2, outbox: [structuredClone(T1.outbox[0])] })) && sf.read(x).state?.v === 1, "a key the store holds is not inserted again");
  sf.insert("w", structuredClone(T1.commit));
  f.ok(sf.list().sort().join() === "w,x", `an instance with a record and no state record is listed: ${sf.list()}`);
  sf.stop(1, { why: "first" }); sf.stop(1, { why: "second" });
  f.ok(JSON.stringify(sf.stopRecord(1)) === '{"why":"first"}', `a stop record is written once: ${JSON.stringify(sf.stopRecord(1))}`);
  // what a commit writes for the chain and for a replay
  const si = new M.MemoryStore(); si.fence(1);
  const spec = { payload: { n: 1 }, step: "in", input: { ids: ["m1", "m2"], port: "p" }, response: { ok: 1 }, trace: { t: 1 }, index: new Set<RecordKey>(), acked: new Set<RecordKey>(), firstOfRun: false, g: 1 };
  const I1 = M.prepare({ ...spec, read: si.read(x), c: M.commitId("i", 1) });
  si.commit(x, 0, 1, I1);
  const I2 = M.prepare({ ...spec, read: si.read(x), c: M.commitId("i", 2), outbox: Array.from({ length: 11 }, (_, j) => ({ queue: { port: "q" }, message: j })) });
  si.commit(x, 1, 1, I2);
  const keys = I2.state.man.live.map((e) => e.key);
  // (the state record holds the commit record's hash and the commit record the state's: the state's is taken with that
  // one hash empty)
  // (and the next commit takes the same hash of the record that it reads, so that its `hprev` is the `hstate` of the commit before)
  f.ok(I1.state.man.hprev === null && I2.state.man.hprev === hashText(plain(ownEmpty(I1.state))) && I2.state.man.hprev === I1.commit.hstate && I2.commit.hprev === I2.state.man.hprev && I2.commit.hstate === hashText(plain(ownEmpty(I2.state)))
    && I2.state.man.input?.join() === "m1,m2" && JSON.stringify(I2.commit.trace) === '{"t":1}' && JSON.stringify(I2.commit.response) === '{"ok":1}' && keys.join() === [...keys].sort().join(),
    "a commit holds the hashes of the state record it read and of its own, the ids of its input, its response and its trace, and its live keys in order");
  f.ok(M.check(si.read(x), { g: 1, expect: I2.state.c }).verdict === "pass", "a commit of eleven messages checks (K5 hashes them in the order of their numbers)");
  const cut = si.read(x); cut.records.delete(M.commitKey(2, I2.state.c));
  f.ok(throws(() => M.prepare({ ...spec, read: cut, c: M.commitId("i", 3) })), "a commit is not computed from a read without its own commit record");
  // the faulty store: a lost update applies whole over the other; under SA2g nothing of a fenced generation applies, at
  // once or landed later; without it, both do
  const fs1 = new M.FaultyStore(); fs1.fence(1); fs1.commit(x, 0, 1, T1); fs1.plan = () => ({ kind: "stale" });
  const T1b = M.prepare({ read: D0, c: M.commitId("b", 1), g: 1, payload: { n: 7 }, step: "timer", index: new Set(), acked: new Set(), firstOfRun: true });
  f.ok(fs1.commit(x, 0, 1, T1b) === "ok" && fs1.read(x).state?.c === T1b.state.c && fs1.read(x).records.size === 3, "a lost update is applied whole over the commit it did not see, and answered ok");
  for (const anyGen of [false, true]) {
    const fg = new M.FaultyStore(); fg.anyGen = anyGen; fg.fence(1);
    fg.plan = () => ({ kind: "ops", now: [], later: [0], answer: "ok" });
    fg.commit(x, 0, 1, T1);
    const own = [...fg.pending];
    fg.fence(2);
    fg.pending = own; // (the fence drops them under SA2g: `land` refuses them too)
    const landed = fg.land(own[0].id), before = fg.read(x).state !== null;
    fg.plan = () => ({ kind: "stale" });
    fg.commit("y", 0, 1, T1);
    f.ok(landed === anyGen && before === anyGen && (fg.read("y").state !== null) === anyGen, `an operation of a fenced generation applies only without SA2g (anyGen ${anyGen}: landed ${landed}, a lost update ${fg.read("y").state !== null})`);
  }
  // a key holds its whole commit id, also one with the delimiter
  const odd = M.commitId("a:b", 1), pk = M.parseKey(M.outboxKey(3, odd, 2));
  f.ok(pk.kind === "O" && pk.v === 3 && pk.c === odd && pk.j === 2 && M.parseKey(M.commitKey(3, odd)).c === odd, "a key parses back to its whole commit id");
  // a commit that throws changes nothing: a record that is not JSON, or two records under one key
  const ob = (message: unknown) => ({ kind: "outbox", v: 2, c: T2.state.c, j: 1, queue: { port: "q" }, message }) as Real.OutboxEntry;
  const s3 = new M.MemoryStore(); s3.fence(1); s3.commit(x, 0, 1, T1);
  f.ok(throws(() => s3.commit(x, 1, 1, { ...T2, outbox: [ob([1, , 2])] })) && throws(() => s3.commit(x, 1, 1, { ...T2, outbox: [ob(1), ob(2)] }))
    && s3.read(x).state?.c === T1.state.c && s3.read(x).records.size === 2, "a commit that throws (a record not JSON, a key twice in T) leaves the store as it was");
  // the faulty store: a stale commit that throws applies nothing; an operation kept for later is a copy
  const fz = new M.FaultyStore(); fz.fence(1); fz.plan = () => ({ kind: "stale" });
  f.ok(throws(() => fz.commit(x, 7, 1, { ...T1, outbox: [ob([1, , 2])] })) && fz.read(x).state === null && fz.read(x).records.size === 0, "a stale commit that throws applies nothing");
  const fl = new M.FaultyStore(); fl.fence(1); fl.plan = (c) => ({ kind: "ops", now: [], later: [...c.ops.keys()], answer: "ok" });
  const Tl = structuredClone(T1);
  fl.commit(x, 0, 1, Tl);
  (Tl.state as { payload: unknown }).payload = { n: 99 }; (Tl.outbox[0] as { message: unknown }).message = "changed";
  for (const p of [...fl.pending]) fl.land(p.id);
  f.ok(M.check(fl.read(x), { g: 1, expect: T1.state.c }).verdict === "pass" && (fl.read(x).state?.payload as { n: number }).n === 1, "an operation kept for later applies the record as committed, not as the caller changed it since");
  // O2 (b) with R4 in one commit: a hold R4 raises (here from 2 to 3) is judged on its new generation; a run below it
  // that has not stopped (2) keeps it, though every run below the read's hold (1) has
  const sh = new M.MemoryStore(); sh.fence(1);
  sh.commit(x, 0, 1, M.prepare({ read: sh.read(x), c: M.commitId("h", 1), g: 1, payload: 1, step: "timer", outbox: [{ queue: { port: "q" }, message: "m" }], index: new Set(), acked: new Set(), firstOfRun: true }));
  sh.fence(2);
  sh.commit(x, 1, 2, M.prepare({ read: sh.read(x), c: M.commitId("h", 2), g: 2, payload: 2, step: "timer", index: new Set(), acked: new Set(), firstOfRun: true }));
  const heldOf = () => (sh.read(x).state?.man.live ?? []).find((e) => e.kind === "outbox")?.held;
  const h2 = heldOf();
  sh.fence(3);
  const D3 = sh.read(x);
  const r6 = { outside: () => false, fenced: [1, 2], stopped: new Set([1]) };
  const lifts = M.stopLifts({ read: D3, c: M.commitId("h", 3), g: 3, payload: 3, step: "timer", index: new Set(), acked: new Set(), firstOfRun: true, r6 });
  sh.commit(x, 2, 3, M.prepare({ read: D3, c: M.commitId("h", 3), g: 3, payload: 3, step: "timer", index: new Set(), acked: new Set(), firstOfRun: true, r6 }));
  f.ok(h2 === 2 && heldOf() === 3 && lifts.length === 0, `a hold R4 raises in a commit is not lifted by the stop records of the runs below the read's hold alone (held ${h2}, then ${heldOf()}; lifts ${JSON.stringify(lifts)})`);
  // and once every run below the raised hold has stopped, it is lifted, and counted so
  const D4 = sh.read(x);
  sh.fence(4);
  const r6b = { outside: () => false, fenced: [1, 2, 3], stopped: new Set([1, 2, 3]) };
  const lifts4 = M.stopLifts({ read: sh.read(x), c: M.commitId("h", 4), g: 4, payload: 4, step: "timer", index: new Set(), acked: new Set(), firstOfRun: true, r6: r6b });
  sh.commit(x, 3, 4, M.prepare({ read: sh.read(x), c: M.commitId("h", 4), g: 4, payload: 4, step: "timer", index: new Set(), acked: new Set(), firstOfRun: true, r6: r6b }));
  f.ok(D4.state?.v === 3 && heldOf() === undefined && lifts4.length === 1, `a hold whose runs below have all stopped is lifted, and counted (held ${heldOf()}; lifts ${JSON.stringify(lifts4)})`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate check: CHECK on a correct chain, and each witness

function gateCheck(M: M, f: Fails): void {
  const s = new M.MemoryStore(), x = "x";
  s.fence(1);
  const step = (D: Snapshot, n: number, o: { input?: boolean; out?: number; settles?: RecordKey[]; acked?: RecordKey[] } = {}) =>
    M.prepare({ read: D, c: M.commitId("a", n), g: 1, payload: { n }, step: "s", input: o.input ? { ids: [`m${n}`], port: "p" } : null,
      outbox: Array.from({ length: o.out ?? 0 }, (_, j) => ({ queue: { port: "q" }, message: `${n}.${j}` })), index: new Set(), acked: new Set(o.acked ?? []), firstOfRun: n === 1, settles: o.settles });
  const T1 = step(s.read(x), 1, { input: true, out: 2 });
  s.commit(x, 0, 1, T1);
  const T2 = step(s.read(x), 2, { out: 1 });
  s.commit(x, 1, 1, T2);
  const D = s.read(x);
  const pass = (D: Snapshot, expect?: CommitId | null, g = 1) => M.check(D, { g, expect }).verdict === "pass";
  f.ok(pass(D, T2.state.c) && pass(D) && pass(s.read("y"), null) && pass(s.read("y")), "a correct chain passes, with and without an expectation");
  const breach = (D: Snapshot, o: Partial<Real.CheckOptions> = {}): Real.Named | null => {
    const r = M.check(D, { g: 1, ...o });
    return r.verdict === "breach" ? r.named : null;
  };
  const copy = (D: Snapshot): Snapshot => ({ F: D.F, state: structuredClone(D.state), records: new Map([...D.records].map(([k, r]) => [k, structuredClone(r)])) });
  f.ok(breach(D, { expect: T1.state.c }) !== null, "K0: another commit id than the expectation");
  f.ok(breach(D, { expect: null }) !== null, "K0: a register where none was expected");
  { const E = copy(D); E.state = null; f.ok(breach(E) !== null, "K1: records without a state record"); }
  // the clause a damage is reported by: some of these fail other clauses too, and each is a defence of its own
  const says = (E: Snapshot, k: string) => { const r = M.check(E, { g: 1 }); return r.verdict === "breach" && r.failed.some((x) => x.startsWith(k)); };
  { const E = copy(D); E.state = null; f.ok(says(E, "K1: no state record, and 5"), "K1 names records without a state record"); }
  { const E = copy(D); E.state!.man.v = 7; f.ok(says(E, "K4: the manifest names version 7"), "K4 compares the manifest's version with the state record's"); }
  { const E = copy(D); E.state!.man.c = M.commitId("z", 9); f.ok(says(E, "K4: the manifest names"), "K4 compares the manifest's commit with the state record's"); }
  { const E = copy(D); const k = M.commitKey(3, M.commitId("b", 1)), r: StoredRecord = { ...T2.commit, v: 3, c: M.commitId("b", 1) };
    E.records.set(k, r); E.state!.man.live.push({ key: k, hash: M.sha256(r), kind: "commit", input: null });
    f.ok(says(E, `K4: ${k} in live has a version above 2`), "K4 reports a key of live above the version"); }
  { const E = copy(D); const r = E.records.get(M.commitKey(1, T1.state.c)) as Real.CommitRecord; r.response = { changed: true };
    f.ok(says(E, `K3: ${M.commitKey(1, T1.state.c)}`), "K3 reports a commit record changed under its key"); }
  { // naming (5.5): the input's ids and response, a settled unit, and every tombstone (R6)
    const r = new M.MemoryStore(); r.fence(1);
    const base = { g: 1, index: new Set<RecordKey>(), acked: new Set<RecordKey>(), firstOfRun: false };
    const U1 = M.prepare({ ...base, read: r.read(x), c: M.commitId("n", 1), payload: 1, step: "s", input: { ids: ["i1", "i2"], port: "p" }, response: { r: 5 }, outbox: [{ queue: { port: "q" }, message: 1 }] });
    r.commit(x, 0, 1, U1);
    const o = M.outboxKey(1, U1.state.c, 1);
    r.commit(x, 1, 1, M.prepare({ ...base, read: r.read(x), c: M.commitId("n", 2), payload: 2, step: "s", settles: [o] }));
    const E = copy(r.read(x)), tomb = { key: o, g: 1 } as unknown as Real.Tombstone;
    E.state!.man.tomb = [tomb]; E.state!.man.hout = "0";
    const n = breach(E);
    f.ok(n?.outbox.find((q) => q.key === o)?.status === "settled" && n.inputs[0]?.ids.join() === "i1,i2" && JSON.stringify(n.inputs[0]?.response) === '{"r":5}' && JSON.stringify(n.tombs) === JSON.stringify([tomb]),
      `a breach names a settled unit as settled, an input's ids and response, and the tombstones: ${JSON.stringify(n)}`);
  }
  { const E = copy(D); const k = M.outboxKey(1, T1.state.c, 1); E.records.delete(k); const n = breach(E);
    f.ok(n !== null && n.missing.some((e) => e.key === k), "K2: a missing record is named"); }
  { const E = copy(D); const extra = M.commitKey(2, M.commitId("b", 1)); E.records.set(extra, { ...T2.commit, c: M.commitId("b", 1) });
    f.ok(breach(E)?.extra.includes(extra) === true, "K2: an extra record is named"); }
  { const E = copy(D); const r = E.records.get(M.outboxKey(1, T1.state.c, 2)) as Real.OutboxEntry; r.message = "changed";
    f.ok(breach(E) !== null, "K3: a record changed under its key"); }
  { const E = copy(D); E.state!.man.live = E.state!.man.live.filter((e) => e.key !== M.commitKey(2, T2.state.c)); E.records.delete(M.commitKey(2, T2.state.c));
    f.ok(breach(E) !== null, "K4: live lacks the commit record of the manifest"); }
  { const E = copy(D); E.state!.man.n = 2; f.ok(breach(E) !== null, "K5: the count of the outbox entries"); }
  { const E = copy(D); E.state!.man.hout = M.sha256([]); f.ok(breach(E) !== null, "K5: the hash of the outbox entries"); }
  { const E = copy(D); E.F = 2; const r = M.check(E, { g: 1, expect: T1.state.c, memory: { effects: ["k"] } });
    f.ok(r.verdict === "fenced" && r.effects.join() === "k", "K6: a check of a lower generation is fenced, not a breach, whatever else, with the notice"); }
  { const E = copy(D); E.F = 0; f.ok(breach(E) !== null, "K6: a store below the executor's generation lost the fence"); }
  { // naming (5.5): every unsettled entry may have been handed, the head unit of a queue and those behind it; the pending input
    const E = copy(D); E.records.delete(M.commitKey(2, T2.state.c));
    const n = breach(E, { memory: { effects: [M.commitKey(1, T1.state.c)] } });
    const st = (k: RecordKey) => n?.outbox.find((o) => o.key === k)?.status;
    f.ok(st(M.outboxKey(1, T1.state.c, 1)) === "may have been handed" && st(M.outboxKey(2, T2.state.c, 1)) === "may have been handed", "a breach names the head unit of a queue and the units behind it `may have been handed`");
    f.ok(n?.inputs.length === 1 && n.inputs[0]?.status === "may have been acknowledged" && n.effects.length === 1, "a breach names a pending input and the executor's effects");
    const m = breach(E, { memory: { handed: new Set([M.outboxKey(2, T2.state.c, 1)]), acked: new Set([M.commitKey(1, T1.state.c)]) } });
    f.ok(m?.outbox.find((o) => o.key === M.outboxKey(2, T2.state.c, 1))?.status === "handed" && m.inputs[0]?.status === "acknowledged", "a breach names what the executor's memory holds as handed and acknowledged");
  }
  { // a rollback (5.5): commit 3 settles O1, the publisher hands O2 and crashes, a repeated write restores S2, which
    // shows O1 and O2 unsettled; the restart has no memory, and O2, behind O1 in S2's queue, was handed
    const r = new M.MemoryStore(); r.fence(1);
    const U1 = step(r.read(x), 1, { out: 1 }); r.commit(x, 0, 1, U1);
    const U2 = step(r.read(x), 2, { out: 1 }); r.commit(x, 1, 1, U2);
    const U3 = step(r.read(x), 3, { settles: [M.outboxKey(1, U1.state.c, 1)] }); r.commit(x, 2, 1, U3);
    r.write(x, U2.state);
    const n = breach(r.read(x));
    f.ok(n?.outbox.find((o) => o.key === M.outboxKey(2, U2.state.c, 1))?.status === "may have been handed", "after a rollback, a unit behind an unsettled one in the stale manifest is named `may have been handed`");
  }
}

// ---------------------------------------------------------------------------------------------------------------
// gate rule: the deletion rule (3.4), clause by clause

function gateRule(M: M, f: Fails): void {
  const s = new M.MemoryStore(), x = "x";
  s.fence(1);
  let n = 0;
  const commit = (g: number, o: { input?: { ids: string[]; port: string; from?: string }; out?: boolean; settles?: RecordKey[]; acked?: RecordKey[]; index?: RecordKey[]; first?: boolean; echo?: { from: string; fence: number } } = {}) => {
    const D = s.read(x);
    const T = M.prepare({ read: D, c: M.commitId(`g${g}`, ++n), g, payload: null, step: "s", input: o.input ?? null, outbox: o.out ? [{ queue: { port: "q" }, message: n }] : [],
      index: new Set(o.index ?? []), acked: new Set(o.acked ?? []), firstOfRun: o.first ?? false, settles: o.settles, echo: o.echo });
    const r = s.commit(x, D.state?.v ?? 0, g, T);
    if (r !== "ok") throw new Error(`rule gate: commit ${n} answered ${r}`);
    f.ok(M.check(s.read(x), { g, expect: T.state.c }).verdict === "pass", `commit ${n} leaves a store that checks`);
    return T;
  };
  const live = (T: Txn, k: RecordKey) => T.state.man.live.find((e) => e.key === k);
  const t1 = commit(1, { first: true });
  const c1 = M.commitKey(1, t1.state.c);
  const t2 = commit(1);
  f.ok(!t2.del.includes(c1) && live(t2, c1) !== undefined, "D1: a commit keeps the commit record of the state record it read");
  const t3 = commit(1);
  f.ok(t3.del.includes(c1) && !t3.del.includes(M.commitKey(2, t2.state.c)), "a commit record without an input is released by the commit after the one that read it (D1 postpones it by one)");
  const t4 = commit(1, { input: { ids: ["m"], port: "p" }, out: true });
  const c4 = M.commitKey(4, t4.state.c), o4 = M.outboxKey(4, t4.state.c, 1);
  const t5 = commit(1, { index: [c4] });
  f.ok(live(t5, c4) !== undefined && live(t5, o4) !== undefined, "a pending input and an unsettled entry are kept");
  const t6 = commit(1, { index: [c4], acked: [c4], settles: [o4] });
  f.ok(live(t6, c4)?.kind === "commit" && (live(t6, c4) as { input: { status: string } }).input.status === "acknowledged" && !t6.del.includes(c4), "acked(x) marks the record; in the response index it is kept, for a retry");
  f.ok((live(t6, o4) as { status: string }).status === "settled" && !t6.del.includes(o4), "a settlement marks its unit");
  const t7 = commit(1, { index: [c4] });
  f.ok(!t7.del.includes(c4) && t7.del.includes(o4), "an acknowledged record in the response index is kept; a settled entry is released");
  const t8 = commit(1, { index: [] });
  f.ok(t8.del.includes(c4), "an acknowledged record out of the response index is released");
  // D2: a run of a higher generation holds what a lower one may act on
  const t9 = commit(1, { input: { ids: ["n"], port: "p", from: "peer" }, out: true });
  const c9 = M.commitKey(9, t9.state.c), o9 = M.outboxKey(9, t9.state.c, 1);
  const t10 = commit(1, { index: [], input: { ids: ["e"], port: "p" } }); // an input from a client outside VIZ
  const c10 = M.commitKey(10, t10.state.c);
  f.ok(!t10.del.includes(c9), "a pending input is never released");
  s.fence(2);
  const t11 = commit(2, { first: true, index: [] });
  f.ok((live(t11, c9)?.held ?? 0) === 2 && (live(t11, o9)?.held ?? 0) === 2 && live(t11, c10)?.held === undefined, "the first commit of a higher generation holds the unsettled entries and a VIZ sender's inputs, not a client's outside VIZ");
  const t12 = commit(2, { index: [] });
  f.ok(!t12.del.includes(c9) && t12.del.includes(c10), "a held record is not released (D2); an unheld acknowledged one is");
  const t13 = commit(2, { index: [], input: { ids: ["x1"], port: "p", from: "peer" }, echo: { from: "peer", fence: 1 } });
  f.ok(live(t13, c9)?.held === 2, "an echo below the hold's generation does not lift it");
  const t13b = commit(2, { index: [], input: { ids: ["x3"], port: "p", from: "other" }, echo: { from: "other", fence: 2 } });
  f.ok(live(t13b, c9)?.held === 2, "the echo of another sender does not lift it");
  const t14 = commit(2, { index: [], input: { ids: ["x2"], port: "p", from: "peer" }, echo: { from: "peer", fence: 2 }, settles: [o9] });
  f.ok(live(t14, c9)?.held === undefined && live(t14, o9)?.held === undefined, "the sender's echo and the run's own settlement lift the holds");
  const t15 = commit(2, { index: [] });
  f.ok(t15.del.includes(c9) && t15.del.includes(o9), "lifted, the records are released");
}

// ---------------------------------------------------------------------------------------------------------------
// A small runtime over the real store and CHECK, for g2, p5run and op6: one instance, the steps of durable-proof.md
// 3.3 and 3.5 cut at their store operations and effects (each `yield` is a point where the executor may pause or
// crash), and an observer that judges every check. The receivers keep the highest generation they took (R3).

interface Effect { key: RecordKey; c: CommitId; since: boolean }
class World {
  store: Real.FaultyStore;
  commits = new Map<CommitId, { parent: CommitId | null; T: Txn }>();
  effects: Effect[] = [];
  lastPass: CommitId | null | undefined = undefined;
  peer = 0; client = 0; gens = 0; seq = 0;
  bad: string[] = [];
  reports = 0; checks = 0;
  readonly x = "x";
  constructor(readonly M: M, readonly R = 0, readonly external = false) { this.store = new M.FaultyStore(); }
  below(a: CommitId | null, d: CommitId | null): boolean {
    for (let r = d; ; r = this.commits.get(r)!.parent) { if (r === a) return true; if (r === null) return false; }
  }
  honest(r: CommitId | null): string {
    const chain: Txn[] = [];
    for (let c = r; c !== null; c = this.commits.get(c)!.parent) chain.unshift(this.commits.get(c)!.T);
    const recs = new Set<RecordKey>();
    for (const T of chain) { for (const k of T.del) recs.delete(k); for (const rec of [T.commit, ...T.outbox]) recs.add(recKey(this.M, rec)); }
    return [...recs].sort().join();
  }
  /** judges a check (S1 to S3 of durable-p5.md at a pass; N and B at a failure) */
  observe(r: CheckResult, D: Snapshot) {
    this.checks++;
    if (r.verdict === "pass") {
      const reg = D.state?.c ?? null;
      const orphan = this.effects.filter((e) => !this.below(e.c, reg));
      if (orphan.length) this.bad.push(`S3: a pass on ${reg} with effects off its chain: ${orphan.map((e) => e.key)}`);
      if (this.lastPass !== undefined && !this.below(this.lastPass, reg)) this.bad.push(`S2: a rollback from ${this.lastPass} to ${reg}`);
      if (this.honest(reg) !== [...D.records.keys()].sort().join()) this.bad.push(`S1: the records of a pass are not its chain's`);
      for (const e of this.effects) e.since = false;
      this.lastPass = reg;
      return;
    }
    const named = r.verdict === "breach" ? this.M.namedKeys(r.named) : new Set([...D.records.keys(), ...(D.state?.man.live ?? []).map((e) => e.key)]);
    const miss = this.effects.filter((e) => e.since && !named.has(e.key));
    if (miss.length) this.bad.push(`N: a ${r.verdict === "breach" ? "breach" : "fenced check"} does not name ${miss.map((e) => e.key)}`);
    if (r.verdict === "breach") { this.reports++; if (this.store.faults === 0) this.bad.push(`B: a breach with no faulty commit: ${r.failed.join("; ")}`); }
  }
  /** a receiver takes an effect of generation g, or refuses it (R3); a client outside VIZ takes every answer */
  take(to: "peer" | "client", g: number): boolean {
    if (to === "client" && this.external) return true;
    if (g < (to === "peer" ? this.peer : this.client)) return false;
    if (to === "peer") this.peer = Math.max(this.peer, g); else this.client = Math.max(this.client, g);
    return true;
  }
}
const recKey = (M: M, r: StoredRecord) => (r.kind === "commit" ? M.commitKey(r.v, r.c) : M.outboxKey(r.v, r.c, r.j));

type Kind = "input" | "timer" | "timer+out" | "publish" | "retry";
class Run {
  readonly g: number; readonly nonce: string;
  n = 0; exp: CommitId | null | undefined = undefined; first = true; stopped = false;
  acked = new Set<RecordKey>(); handed = new Set<RecordKey>(); mine: RecordKey[] = [];
  constructor(readonly w: World, o: { fence?: boolean; g?: number } = {}) {
    this.g = o.g ?? ++w.gens; this.nonce = w.M.newNonce();
    if (o.fence !== false && w.store.fence(this.g) === "fenced") this.stopped = true; // R5: fence before any read
  }
  /** read and check; false if the check does not pass (the run stops: a breach quarantines, a fence stops) */
  readCheck(): Snapshot | null {
    if (this.stopped) return null;
    const D = this.w.store.read(this.w.x);
    const r = this.w.M.check(D, { g: this.g, expect: this.exp, memory: { handed: this.handed, acked: this.acked, effects: this.mine } });
    this.w.observe(r, D);
    if (r.verdict !== "pass") { this.stopped = true; return null; }
    this.exp = r.c; this.handed.clear(); this.mine = [];
    return D;
  }
  effect(key: RecordKey, c: CommitId, to: "peer" | "client"): boolean {
    if (!this.w.take(to, this.g)) return false;
    this.w.effects.push({ key, c, since: true }); this.mine.push(key);
    return true;
  }
  *restart(): Generator<string> { if (this.readCheck()) yield "restart check"; }
  /** STEP (3.3) for an input or a timer, with lines 7, 8, 10 and 11 as points; a settlement commit when `settles` */
  *step(kind: "input" | "timer" | "timer+out", settles?: RecordKey[]): Generator<string> {
    const w = this.w, M = w.M;
    const D = this.readCheck(); if (!D) return;
    const idx = ((D.state?.payload as { idx?: RecordKey[] } | null)?.idx) ?? [];
    if (settles && !settles.every((k) => D.state?.man.live.some((e) => e.key === k && e.kind === "outbox" && e.status === "unsettled"))) return;
    const id = ++w.seq, c = M.commitId(this.nonce, ++this.n), v = (D.state?.v ?? 0) + 1;
    const input = kind === "input" ? { ids: [`m${id}`], port: "p", ...(w.external ? {} : { from: "client" }) } : null;
    const T = M.prepare({ read: D, c, g: this.g, step: settles ? "settle" : kind, input, response: input ? { ok: id } : null,
      outbox: kind === "timer+out" ? [{ queue: { port: "q" }, message: id }] : [], index: new Set(idx), acked: this.acked, firstOfRun: this.first,
      settles, echo: input && !w.external ? { from: "client", fence: w.client } : undefined,
      payload: { idx: input ? (w.R ? [...idx, M.commitKey(v, c)].slice(-w.R) : []) : idx } });
    w.commits.set(c, { parent: D.state?.c ?? null, T });
    yield "read and computed";
    if (this.stopped) return;
    const res = w.store.commit(w.x, D.state?.v ?? 0, this.g, T);
    if (res === "fenced") { this.stopped = true; return; } // a crash at χ2
    if (res === "ok") { this.exp = c; this.acked.clear(); this.first = false; if (settles) for (const k of settles) this.handed.delete(k); }
    yield `commit ${c}: ${res}`;
    if (!this.readCheck()) return;
    if (res === "conflict") { w.reports++; if (w.store.faults === 0) w.bad.push("B: a conflict with no faulty commit"); this.stopped = true; return; }
    yield "post-commit check";
    if (!input) return;
    const k = M.commitKey(v, c);
    this.acked.add(k); this.effect(k, c, "client");
    yield "ack";
    if (this.readCheck()) yield "post-ack check";
  }
  /** PUBLISH (3.5): the head unit, its hand-off, the check, its settlement commit */
  *publish(): Generator<string> {
    const D = this.readCheck(); if (!D) return;
    const live = D.state?.man.live ?? [];
    const uns = live.filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => this.w.M.parseKey(e.key));
    if (!uns.length) return;
    const v0 = Math.min(...uns.map((p) => p.v));
    const unit = uns.filter((p) => p.v === v0).sort((a, b) => a.j - b.j).map((p) => this.w.M.outboxKey(p.v, p.c, p.j));
    yield "read to publish";
    if (this.stopped) return;
    let took = false;
    for (const k of unit) { took = this.effect(k, this.w.M.parseKey(k).c, "peer") || took; this.handed.add(k); }
    yield `hand ${unit}${took ? "" : " (refused)"}`;
    if (!this.readCheck()) return;
    yield "post-hand check";
    if (took) yield* this.step("timer", unit);
  }
  /** the answer to a retry from the commit record the response index names (3.7) */
  *retry(): Generator<string> {
    const D = this.readCheck(); if (!D) return;
    const idx = ((D.state?.payload as { idx?: RecordKey[] } | null)?.idx) ?? [];
    const k = idx.find((key) => D.records.has(key));
    if (!k) return;
    yield "read for a retry";
    if (this.stopped) return;
    this.acked.add(k); this.effect(k, this.w.M.parseKey(k).c, "client");
    yield "answer a retry";
    if (this.readCheck()) yield "post-answer check";
  }
  *work(kinds: Kind[]): Generator<string> {
    for (const k of kinds) {
      if (this.stopped) return;
      if (k === "publish") yield* this.publish(); else if (k === "retry") yield* this.retry(); else yield* this.step(k);
    }
  }
}
const drain = (g: Generator<string>, n = Infinity) => { let i = 0; while (i < n && !g.next().done) i++; return i; };

// ---------------------------------------------------------------------------------------------------------------
// gate g2: the fault-injecting store (8.2), and the converse

const W1: Kind[] = ["input", "timer+out", "publish", "input", "retry", "timer"];
const W2: Kind[] = ["publish", "input", "timer+out", "publish", "retry"];

/** every point of a run of W1 (the number of yields) */
const pointsOf = (M: M) => { const w = new World(M, 1); const r = new Run(w); drain(r.restart()); return drain(r.work(W1)); };

function gateG2(M: M, f: Fails): void {
  // the converse: the honest store, a crash at every point, a restart, a second workload, a restart: no breach
  const P = pointsOf(M);
  for (let k = 0; k <= P; k++) {
    const w = new World(M, 1);
    const r1 = new Run(w); drain(r1.restart()); drain(r1.work(W1), k);
    const r2 = new Run(w); drain(r2.restart()); drain(r2.work(W2));
    drain(new Run(w).restart());
    f.ok(!w.bad.length && w.reports === 0, `the honest store, a crash at point ${k}: ${w.bad[0] ?? "a report"}`);
  }
  // the faults: for each commit of run 1, each plan
  const commitsOfW1 = (() => { const w = new World(M, 1); const r = new Run(w); drain(r.restart()); drain(r.work(W1)); return r.n; })();
  const landings = quick ? [0, 1, 3] : [0, 1, 2, 3, 4, 5, 6, 8, 10, 99];
  let runs = 0;
  for (let target = 1; target <= commitsOfW1; target++) {
    // the plans: a lost update; then every part `now` with its answer, the rest later or never
    type Case = { name: string; plan: (c: Real.Call, w: World, r: Run) => Plan; later: boolean };
    const cases: Case[] = [{ name: "a lost update", later: false, plan: (_c, w, r) => {
      // a second executor (the lock failed: the same generation, no fence) commits a step on the version first
      const D = w.store.inner.read(w.x), c2 = M.commitId(M.newNonce(), 1);
      const T = M.prepare({ read: D, c: c2, g: r.g, payload: D.state?.payload ?? { idx: [] }, step: "timer", index: new Set(), acked: new Set(), firstOfRun: true });
      w.commits.set(c2, { parent: D.state?.c ?? null, T });
      w.store.inner.commit(w.x, D.state?.v ?? 0, r.g, T);
      return { kind: "stale" };
    } }];
    const nOps = (() => { // the operations of the target commit
      const w = new World(M, 1); const r = new Run(w); let n = 0;
      w.store.plan = (c) => { if (c.n === target) n = c.ops.length; return { kind: "honest" }; };
      drain(r.restart()); drain(r.work(W1)); return n;
    })();
    for (let mask = 0; mask < 1 << nOps; mask++)
      for (const answer of ["ok", "conflict"] as const) {
        if (mask === (1 << nOps) - 1 && answer === "ok") continue; // the honest commit
        const now = [...Array(nOps).keys()].filter((i) => mask & (1 << i)), rest = [...Array(nOps).keys()].filter((i) => !(mask & (1 << i)));
        cases.push({ name: `ops [${now}] now, answered ${answer}`, later: false, plan: () => ({ kind: "ops", now, answer }) });
        if (rest.length) cases.push({ name: `ops [${now}] now, [${rest}] later, answered ${answer}`, later: true, plan: () => ({ kind: "ops", now, later: rest, answer }) });
      }
    for (const cs of cases)
      for (const crash of [false, true])
        for (const land of cs.later ? landings : [0]) {
          runs++;
          const w = new World(M, 1);
          w.store.anyGen = true; // the runs are one after another, and P5 and P4' need no SA2g: the strongest faulty store
          const r1 = new Run(w);
          let calls = 0, faultAt = -1;
          w.store.plan = (c) => (c.g === r1.g && ++calls === target ? cs.plan(c, w, r1) : { kind: "honest" });
          drain(r1.restart());
          const g1 = r1.work(W1);
          let pts = 0, reportsAtFault = 0, checksAtFault = 0;
          // the rest of a faulty commit lands `land` points after it (0: before its check)
          const tick = () => { if (faultAt >= 0 && pts++ === faultAt + land) for (const p of [...w.store.pending]) w.store.land(p.id); };
          const play = (g: Generator<string>) => { for (let it = g.next(); !it.done; it = g.next()) tick(); };
          for (let it = g1.next(); !it.done; it = g1.next()) {
            // at a crash right after the faulty commit, its point still counts: land = 0 applies the rest before the
            // restart's check
            if (faultAt < 0 && w.store.faults > 0) { faultAt = pts; reportsAtFault = w.reports; checksAtFault = w.checks; if (crash) { tick(); break; } }
            tick();
          }
          if (faultAt < 0) continue; // the target commit was never made (an earlier stop)
          if (!crash && !cs.later)
            f.ok(w.reports === reportsAtFault + 1 && w.checks === checksAtFault + 1, `${cs.name} on commit ${target}: the first check after it reports it`);
          if (crash || !r1.stopped) { const r2 = new Run(w); play(r2.restart()); play(r2.work(W2)); }
          for (const p of [...w.store.pending]) w.store.land(p.id);
          drain(new Run(w).restart());
          f.ok(!w.bad.length, `${cs.name} on commit ${target}${crash ? ", a crash before its check" : ""}${cs.later ? `, the rest landed after ${land} points` : ""}: ${w.bad[0]}`);
        }
  }
  f.ok(runs > 100, `g2 ran ${runs} cases`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate p5run: the run of durable-p5.md section 3.1 on the faulty store

function gateP5run(M: M, f: Fails): void {
  const w = new World(M);
  w.store.anyGen = true; // commit 1 lands after run 2 fenced the store: P5 does not need SA2g
  let deletions: number[] = [];
  w.store.plan = (c) => {
    if (c.n === 1) return { kind: "ops", now: [], later: [...c.ops.keys()], answer: "ok" }; // commit 1: ok, applied later
    if (c.n === 4) { deletions = [...c.ops.keys()].filter((i) => c.ops[i].t === "D"); return { kind: "ops", now: deletions, answer: "ok" }; } // commit 4: only its deletions
    return { kind: "honest" };
  };
  const r1 = new Run(w); drain(r1.restart());
  drain(r1.step("timer"), 2); // commit 1 answered ok, nothing applied; run 1 crashes before its check (χ3)
  const r2 = new Run(w); drain(r2.restart());
  drain(r2.step("timer+out")); // commit 2
  drain(r2.publish()); // hands O2 (the effect), settles it: commit 3
  const g4 = r2.step("timer"); g4.next(); // reads 3, computes commit 4
  for (const p of [...w.store.pending]) w.store.land(p.id); // the store applies commit 1 (a lost update, after its answer)
  g4.next(); // commit 4 answered ok, only its deletions applied; run 2 crashes before its check
  f.ok(w.effects.length === 1 && deletions.length > 0, "the run is the one of durable-p5.md 3.1 (one effect, commit 4 deletes)");
  drain(new Run(w).restart());
  f.ok(!w.bad.length, `the run of durable-p5.md 3.1: ${w.bad[0]}`);
  f.ok(w.reports === 1, "the restart's check reports the run of durable-p5.md 3.1 (with D1)");
}

// ---------------------------------------------------------------------------------------------------------------
// gate op6: fencing at the interface

function gateOp6(M: M, f: Fails): void {
  { // durable-op6.md section 1: E2 takes over while E1 is paused before its ack; with the holds, the ack is named
    const w = new World(M);
    const e1 = new Run(w); drain(e1.restart());
    const s1 = e1.step("input"); drain(s1, 3); // read, commit 1, post-commit check: paused before the ack
    const e2 = new Run(w); drain(e2.restart());
    drain(e2.step("timer")); // commit 2: marks C1 acknowledged (and holds it)
    const s3 = e2.step("timer"); s3.next(); // reads 2, computes commit 3
    s1.next(); // E1 acknowledges the input of commit 1: the client takes it
    s3.next(); // commit 3 lands
    drain(s1); // E1's check after the effect is fenced: it must name the acknowledgement
    drain(s3);
    drain(new Run(w).restart());
    f.ok(w.effects.length === 1 && !w.bad.length, `the run of durable-op6.md section 1: ${w.bad[0] ?? "no effect"}`);
  }
  // a paused executor resumed at every point after a takeover, the newer one paused at every point too: no breach on
  // an honest store (Lemma D), and every effect a fenced receiver takes named (P4F)
  const P = pointsOf(M);
  /** E1 paused at point k, then E2 (its first commit partial or not) restarted: E2's pause points depend on both */
  const takeover = (k: number, partial: boolean) => {
    const w = new World(M, 1);
    const e1 = new Run(w); drain(e1.restart());
    const g1 = e1.work(W1); drain(g1, k);
    const e2 = new Run(w);
    if (partial) { // E2's first commit applies in part: each of its operations but the last
      let first = true;
      w.store.plan = (c) => { if (c.g !== e2.g || !first) return { kind: "honest" }; first = false; return { kind: "ops", now: [...c.ops.keys()].slice(0, -1), answer: "ok" }; };
    }
    drain(e2.restart());
    return { w, g1, g2: e2.work(W2) };
  };
  for (let k = 0; k <= P; k++)
    for (const partial of [false, true]) {
      const Q = drain(takeover(k, partial).g2); // every pause point of E2 after this prefix of E1, under this plan
      for (let m = 0; m <= (quick ? Math.min(Q, 3) : Q); m++)
      for (const alternate of [false, true]) {
        const { w, g1, g2 } = takeover(k, partial);
        drain(g2, m);
        if (alternate) { let a = false, b = false; while (!(a && b)) { a = a || !!g1.next().done; b = b || !!g2.next().done; } }
        else { drain(g1); drain(g2); }
        drain(new Run(w).restart());
        const bad = partial ? w.bad.filter((b) => !b.startsWith("B")) : w.bad;
        f.ok(!bad.length, `E1 paused at point ${k}, E2 at ${m}${partial ? ", E2's first commit partial" : ""}${alternate ? ", then the two in turn" : ", then E1"}: ${bad[0]}`);
      }
    }
  { // a commit that applies and whose answer follows a fence: `fenced`, and the run stops; the next run reads it
    const w = new World(M);
    const e1 = new Run(w); drain(e1.restart());
    const h: { e2?: Run } = {};
    w.store.onApplied = () => { w.store.onApplied = undefined; h.e2 = new Run(w); };
    drain(e1.step("timer+out"));
    const e2 = h.e2;
    f.ok(e1.stopped && e2 !== undefined, "a fence between a commit's application and its answer: the answer is fenced, and the run stops");
    if (!e2) return;
    drain(e2.restart());
    const D = w.store.read(w.x);
    f.ok(D.state?.v === 1 && e2.exp === D.state.c, "the commit answered fenced applied, and the run that fenced reads it");
    drain(e2.work(W2));
    f.ok(!w.bad.length && w.effects.length > 0, `the run that fenced goes on: ${w.bad[0] ?? "no effect"}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// gate models: the bounded models of durable-p5.ts and durable-op6.ts against this code

/** mulberry32 */
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

type AnyState = P5.State | O6.State;
type AnyAttempt = P5.Attempt | O6.Attempt;
interface Model {
  name: string; op6: boolean; external: boolean;
  init: () => AnyState;
  successors: (s: AnyState) => { s: AnyState; end?: boolean; bad?: unknown }[];
  build: (s: AnyState, i: number) => AnyAttempt;
  /** the model's verdict of executor i's check at s, or null when its next action is not a check */
  verdict: (s: AnyState, i: number) => "pass" | "fenced" | "breach" | null;
  live: (s: AnyState, r: number) => [string, string][];
  idx: (s: AnyState, r: number) => number[];
}
const p5Model = (cfg: P5.Cfg): Model => ({
  name: `durable-p5 ${JSON.stringify(cfg)}`, op6: false, external: false,
  init: () => ({ reg: 0, recs: [], pend: [], at: [], ex: Array.from({ length: cfg.execs }, () => P5.fresh(1)), eff: [], faults: 0, crashes: 0, retries: 0, lastPass: -1 }),
  successors: (s) => P5.successors(cfg, s as P5.State),
  build: (s, i) => P5.build(cfg, s as P5.State, (s as P5.State).ex[i], (s as P5.State).ex[i].intent!),
  verdict: (s, i) => {
    const e = (s as P5.State).ex[i];
    if (e.phase === "commit" || e.phase === "ack") return null;
    return P5.passes(s as P5.State, e) ? "pass" : "breach";
  },
  live: (s, r) => P5.liveOf(s as P5.State, r), idx: (s, r) => P5.idxOf(s as P5.State, r),
});
const op6Model = (cfg: O6.Cfg): Model => ({
  name: `durable-op6 ${JSON.stringify(cfg)}`, op6: true, external: cfg.external,
  init: () => ({ reg: 0, recs: [], pend: [], F: 0, G: 0, gy: 0, gc: 0, at: [], ex: Array.from({ length: cfg.execs }, () => O6.fresh(cfg, 1)), eff: [], stops: [], faults: 0, crashes: 0, retries: 0, lastPass: -1 }),
  successors: (s) => O6.successors(cfg, s as O6.State),
  build: (s, i) => O6.build(cfg, s as O6.State, (s as O6.State).ex[i], (s as O6.State).ex[i].intent!),
  verdict: (s0, i) => {
    const s = s0 as O6.State, e = s.ex[i];
    if (!["restart", "idle", "post", "posteff"].includes(e.phase) || e.gen === 0) return null;
    if (e.phase === "post" && e.res === "late" && O6.on(cfg, "R1") && e.gen < s.F) return null; // stops without a check
    if (O6.on(cfg, "R2") && e.gen < s.F) return "fenced";
    return O6.passes(s, e) ? "pass" : "breach";
  },
  live: (s, r) => O6.liveOf(s as O6.State, r), idx: (s, r) => O6.idxOf(s as O6.State, r),
});

const STATUS: Record<string, string> = { none: "none", pending: "pend", acknowledged: "ack", unsettled: "uns", settled: "set" };

/** what the walks compared: commits, holds, and checks by verdict */
interface Seen { commits: number; held: number; pass: number; breach: number; fenced: number }
function agree(M: M, model: Model, walks: number, seed: number, seen: Seen): string[] {
  const f = new Fails();
  const rand = rng(seed);
  for (let walk = 0; walk < walks && f.list.length === 0; walk++) {
    const txn = new Map<number, Txn>(); // attempt id -> the real transaction
    const real = new Map<string, RecordKey>(), back = new Map<RecordKey, string>(), rec = new Map<string, StoredRecord>();
    const realOf = (k: string) => { const r = real.get(k); if (!r) throw new Error(`no real key for ${k}`); return r; };
    const gen = (s: AnyState, i: number) => (model.op6 ? (s as O6.State).ex[i].gen : 0);
    const snapshot = (s: AnyState, reg: number, recs: string[]): Snapshot =>
      ({ F: model.op6 ? (s as O6.State).F : 0, state: reg ? structuredClone(txn.get(reg)!.state) : null, records: new Map(recs.map((k) => [realOf(k), structuredClone(rec.get(k)!)])) });
    let s = model.init();
    for (let depth = 0; depth < 80 && f.list.length === 0; depth++) {
      const at = new Map<string, Txn>();
      for (let i = 0; i < s.ex.length; i++) {
        const e = s.ex[i];
        // the transaction of a commit about to be made: the model's and the code's
        if (e.phase === "commit") {
          const a = model.build(s, i), intent = e.intent!;
          const read = snapshot(s, intent.r, model.live(s, intent.r).map(([k]) => k));
          const c = M.commitId("w", a.id);
          const T = M.prepare({
            read, c, g: gen(s, i), payload: { idx: a.idx }, step: intent.name,
            input: intent.input ? { ids: [`i${a.id}`], port: "p", ...(model.op6 && !model.external ? { from: "client" } : {}) } : null,
            outbox: a.ins.length > 1 ? [{ queue: { port: "q" }, message: a.id }] : [],
            index: new Set(model.idx(s, intent.r).map((id) => realOf(`C${id}`))), acked: new Set(e.acked.map(realOf)), firstOfRun: !e.marked,
            settles: intent.settles ? [realOf(intent.settles)] : undefined,
            echo: model.op6 && intent.input && !model.external ? { from: "client", fence: (intent as O6.Intent).echo } : undefined,
          });
          const mk = (k: RecordKey) => back.get(k) ?? (M.parseKey(k).c === c ? `${M.parseKey(k).kind}${a.id}` : `?${k}`);
          const del = T.del.map(mk).sort().join(), live = T.state.man.live.map((x) => [mk(x.key), STATUS[x.kind === "commit" ? (x.input?.status ?? "none") : x.status]]).sort().join(";");
          const held = T.state.man.live.filter((x) => x.held !== undefined).map((x) => [mk(x.key), x.held]).sort().join(";");
          const mheld = model.op6 ? (a as O6.Attempt).held.map(([k, g]) => [k, g]).sort().join(";") : "";
          if (!f.ok(del === [...a.K].sort().join(), `${model.name}: commit ${a.id} deletes [${del}], the model [${a.K}]`)) break;
          if (!f.ok(live === a.live.map(([k, st]) => [k, st]).sort().join(";"), `${model.name}: commit ${a.id} live [${live}], the model [${a.live.join(";")}]`)) break;
          if (!f.ok(held === mheld, `${model.name}: commit ${a.id} holds [${held}], the model [${mheld}]`)) break;
          at.set(a.sig, T); seen.commits++; if (held) seen.held++;
        }
        // the verdict of a check about to be made: the model's and the code's
        const v = model.verdict(s, i);
        if (v) {
          const exp = (e as { exp: number }).exp;
          const r = M.check(snapshot(s, s.reg, s.recs), { g: gen(s, i), expect: exp < 0 ? undefined : exp === 0 ? null : txn.get(exp)!.state.c });
          if (!f.ok(r.verdict === v, `${model.name}: a check of E${i + 1} ${r.verdict === "breach" ? `(${r.failed.join("; ")})` : ""} is ${r.verdict}, the model's ${v}`)) break;
          seen[r.verdict]++;
          if (r.verdict === "breach") {
            const effectKey = (k: string) => k[0] === "O" || (s.at[Number(k.slice(1)) - 1]?.input ?? false);
            const mine = [...M.namedKeys(r.named)].map((k) => back.get(k)!).filter(effectKey).sort().join();
            const theirs = [...new Set([...s.recs, ...model.live(s, s.reg).map(([k]) => k)])].filter(effectKey).sort().join();
            f.ok(mine === theirs, `${model.name}: a breach names [${mine}], the model [${theirs}]`);
          }
        }
      }
      const outs = model.successors(s);
      if (!outs.length) break;
      const o = outs[Math.floor(rand() * outs.length)];
      if (o.s.at.length > s.at.length) { // a commit was made: its records are now the code's
        const a = o.s.at[o.s.at.length - 1], T = at.get(a.sig);
        if (!T) { f.ok(false, `${model.name}: no transaction for commit ${a.id}`); break; }
        txn.set(a.id, T);
        for (const r of [T.commit, ...T.outbox]) { const k = `${r.kind === "commit" ? "C" : "O"}${a.id}`; real.set(k, recKey(M, r)); back.set(recKey(M, r), k); rec.set(k, r); }
      }
      if (o.end || o.bad) break;
      s = o.s;
    }
  }
  return f.list;
}

function gateModels(M: M, f: Fails): void {
  const n = quick ? 60 : 600;
  const p5: P5.Cfg = { kinds: ["input", "timer+out"], fixed: true, execs: 1, A: 4, N: 4, C: 2, R: 0, retries: 0, repeat: false };
  const op6: O6.Cfg = { kinds: ["input", "timer+out"], execs: 2, A: 4, N: 0, C: 1, R: 0, retries: 0, external: false, extPeer: false, off: [], anyGen: false, lift: "stop" };
  const all = ["input", "input+out", "timer", "timer+out"];
  const models: Model[] = [
    p5Model(p5), p5Model({ ...p5, R: 1, retries: 1 }), p5Model({ ...p5, A: 3, N: 2, repeat: true }), p5Model({ ...p5, execs: 2, A: 3, N: 1, C: 1 }), p5Model({ ...p5, kinds: all }),
    op6Model(op6), op6Model({ ...op6, A: 3, N: 1 }), op6Model({ ...op6, A: 3, R: 1, retries: 1 }), op6Model({ ...op6, external: true }),
    op6Model({ ...op6, A: 3, N: 1, anyGen: true }), op6Model({ ...op6, kinds: all, A: 3 }), op6Model({ ...op6, execs: 3, C: 0, A: 3 }),
  ];
  const seen: Seen = { commits: 0, held: 0, pass: 0, breach: 0, fenced: 0 };
  for (const [i, m] of models.entries()) f.list.push(...agree(M, m, n, 1000 + i, seen));
  // the walks reach every verdict, and commits that hold
  f.ok(Object.values(seen).every((k) => k > 0), `the walks compared ${JSON.stringify(seen)}`);
}

// ---------------------------------------------------------------------------------------------------------------
// gate texts: what is stored of a commit and hashed, against the definition of 5.6 written a second time (test/texts.ts)

const TEXTS = "2360dfe02fc8dc3a214112258d2354f4a8997f753236cfde77b5ea18d83d14f8";

function gateTexts(M: M, f: Fails): void {
  const throws = (fn: () => unknown) => { try { return `gives ${String(fn())}`; } catch (e) { return e instanceof TypeError ? "is refused" : `throws ${String(e)}`; } };
  // a chain of commits: each hash is of the canonical bytes of its record, and the store keeps those bytes
  const s = new M.MemoryStore({ id: "S" }), x = "x", all: string[] = [];
  s.fence(1);
  const kept = () => { const i = (s as unknown as { xs: Map<string, { reg: string | null; recs: Map<string, string> }> }).xs.get(x)!; return { reg: i.reg, recs: i.recs }; };
  let prev: Txn["state"] | null = null;
  const same: string[] = [];
  for (let n = 1; n <= 40; n++) {
    if (n === 15 || n === 30) s.fence(s.generation() + 1);
    const D = s.read(x), spec = chainSpec(D, n, s.generation()), T = M.prepare({ ...spec, read: D });
    if (plain(M.prepare({ ...chainSpec(structuredClone(D), n, s.generation()), read: structuredClone(D) })) !== plain(T)) same.push(`commit ${n}: computed from a copy of the read, it is another`);
    same.push(...hashesOf(T, prev).map((w) => `commit ${n}: ${w}`));
    if (s.commit(x, D.state?.v ?? 0, s.generation(), T) !== "ok") { same.push(`commit ${n} is refused`); break; }
    const at = kept();
    if (at.reg !== plain(T.state)) same.push(`commit ${n}: the register is not the canonical text of the state record`);
    for (const r of [T.commit, ...T.outbox]) if (at.recs.get(M.keyOf(r)) !== plain(r)) same.push(`commit ${n}: ${M.keyOf(r)} is not kept as its canonical text`);
    if (M.check(s.read(x), { g: s.generation(), expect: T.state.c }).verdict !== "pass") same.push(`commit ${n} does not check`);
    all.push(at.reg ?? "", ...[...at.recs].sort(([a], [b]) => (a < b ? -1 : 1)).flat());
    prev = T.state;
  }
  f.ok(!same.length, `what a commit stores and hashes is not the canonical bytes: ${same.slice(0, 3).join("; ")} (${same.length})`);
  f.ok(hashText(all.join("\n")) === TEXTS, `the texts of the chain are not those of the version before (${hashText(all.join("\n"))})`);
  // a value changed after its text was made or read: the text is the value's, in the check, in the next commit and in the store
  const g = s.generation(), v = s.read(x).state!.v;
  for (const [what, change, verdict] of CHANGES) {
    const D = s.read(x), o = [...D.records.values()].find((r) => r.kind === "outbox" && r.v === v) as Real.OutboxEntry;
    change(o as unknown as Changed);
    const copy: Snapshot = { ...D, records: new Map([...D.records].map(([k, r]) => [k, r === o ? remade(r) : r])) };
    const said = (E: Snapshot) => throws(() => { const r = M.check(E, { g }); return r.verdict === "breach" ? r.failed.join("; ") : r.verdict; });
    f.ok(said(D) === said(copy) && said(D).includes(verdict), `a record read, then changed (${what}): the check ${said(D)}; of a copy it ${said(copy)}; expected: ${verdict}`);
    f.ok(throws(() => M.canonical(o)) === throws(() => plain(o)) && throws(() => M.canonical([o])) === throws(() => plain([o])), `a record read, then changed (${what}): its canonical text ${throws(() => M.canonical(o)).slice(0, 200)}`);
    // and the entry of a commit, changed between the commit's computation and the store
    const D1 = s.read(x), T = M.prepare({ ...chainSpec(D1, 41, g), read: D1 }), t = new M.MemoryStore();
    t.fence(1);
    change(T.outbox[0] as unknown as Changed);
    const want = throws(() => plain(T.outbox[0])), got = throws(() => { t.insert(x, T.outbox[0]!); return (t as unknown as { xs: Map<string, { recs: Map<string, string> }> }).xs.get(x)!.recs.get(M.keyOf(T.outbox[0]!)); });
    f.ok(want === got, `an entry changed after its commit was computed (${what}): the store ${got.slice(0, 200)}`);
  }
  // a record changed at its very end, where nothing after it would show the change
  for (const [what, end, change] of [
    ["its last element less", ["a", "b"], (e) => { (e as string[]).pop(); }],
    ["its last field less", { a: 1, b: 2 }, (e) => { delete (e as Record<string, unknown>).b; }],
    ["its last field under another name", { a: 1, b: 2 }, (e) => { const o = e as Record<string, unknown>; o.c = o.b; delete o.b; }],
    ["an element more, and the parts after it as they were", { a: ["x"], b: "b" }, (e) => { const o = e as { a: string[]; b?: string }; o.a.push("b"); o.b = undefined; }],
  ] as [string, unknown, (end: unknown) => void][]) {
    const t = new M.MemoryStore();
    t.insert(x, { kind: "outbox", v: 1, c: "c.1", j: 1, queue: { port: "q" }, message: long(4000), zz: end } as unknown as Real.OutboxEntry);
    const o = [...t.read(x).records.values()][0] as unknown as { zz: unknown };
    change(o.zz);
    f.ok(Object.keys(o).at(-1) === "zz" && M.canonical(o) === plain(o), `a record read, then changed at its end (${what}): its canonical text ends in ${M.canonical(o).slice(-40)}`);
  }
  // a field or an element that is an accessor, which answers otherwise the second time: the check and the text are those of a value with no kept text
  for (const [what, at] of [["a field", (o) => [o.message, "text"]], ["an element", (o) => [o.message.list, 0]]] as [string, (o: Changed) => [object, PropertyKey]][]) {
    const said = [s.read(x), structuredClone(s.read(x))].map((E) => {
      const o = [...E.records.values()].find((r) => r.kind === "outbox" && r.v === v) as unknown as Changed, [of, k] = at(o), was = Reflect.get(of, k) as unknown;
      let n = 0;
      Object.defineProperty(of, k, { enumerable: true, configurable: true, get: () => (n++ ? "another" : was) });
      const r = [JSON.stringify(M.check(E, { g }))];
      n = 0;
      return [...r, M.canonical(o), M.canonical(o)].join(" ");
    });
    f.ok(said[0] === said[1] && said[0]!.includes("does not hash to its hash"), `${what} of a record read is an accessor: ${said[0]!.slice(0, 200)}; with no kept text ${said[1]!.slice(0, 200)}`);
  }
  // a state record whose version throws, or is another, when it is read again, and keys to delete that throw: a commit applies whole or
  // not at all, and the version the store compares is the one it holds
  for (let nth = 1; nth <= 4; nth++) for (const what of ["throws", "is another"]) for (const by of ["commit", "write"] as const) {
    const t = new M.MemoryStore(), y = "y";
    t.fence(1);
    const T = M.prepare({ ...chainSpec(t.read(y), 1, 1), read: t.read(y) }), v1 = T.state.v;
    let n = 0;
    Object.defineProperty(T.state, "v", { enumerable: true, get: () => { if (++n < nth) return v1; if (what === "throws") throw new Error("read again"); return 9; } });
    const got = throws(() => (by === "commit" ? t.commit(y, 0, 1, T) : t.write(y, T.state))), E = t.read(y), took = E.state !== null;
    f.ok(t.version(y) === (E.state?.v ?? 0) && took === !got.startsWith("throws") && (by === "write" || E.records.has(M.keyOf(T.commit)) === took), `a version that ${what} at its read ${nth}: ${by} ${got}; the store compares ${t.version(y)} and holds ${E.state?.v}, the commit record is ${E.records.has(M.keyOf(T.commit)) ? "" : "not "}there`);
  }
  const again = readAgain(() => { const t = new M.MemoryStore(); t.fence(1); return t; }, (t) => t);
  f.ok(!again.length, `a transaction whose fields do not stay as they were: ${again.slice(0, 3).join("; ")} (${again.length})`);
  for (let nth = 2; nth <= 4; nth++) {
    const t = new M.MemoryStore(), r = { kind: "outbox", v: 1, c: "c.1", j: 1, queue: { port: "q" }, message: 1 } as Real.OutboxEntry;
    let n = 0;
    t.insert(x, Object.defineProperty(r, "c", { enumerable: true, get: () => (++n < nth ? "c.1" : "zz.9") }));
    const [[k, had]] = [...t.read(x).records] as [[string, StoredRecord]];
    f.ok(k === M.keyOf(had), `a record inserted whose id is another from its read ${nth} on: ${k} holds ${M.keyOf(had)}`);
  }
  {
    const t = new M.MemoryStore(), y = "y";
    t.fence(1);
    const T = Object.defineProperty(M.prepare({ ...chainSpec(t.read(y), 1, 1), read: t.read(y) }), "del", { get: () => { throw new Error("no keys"); } });
    const got = throws(() => t.commit(y, 0, 1, T));
    f.ok(got.startsWith("throws") && t.read(y).state === null, `keys to delete that throw: the commit ${got}, and the store holds ${t.read(y).state === null ? "nothing" : "its state record"}`);
  }
  { // a state record read, then changed: the next commit's `hprev` is of what it was computed from
    const D = s.read(x); (D.state!.payload as { deep: { list: unknown[] } }).deep.list.push("later");
    f.ok(M.prepare({ ...chainSpec(D, 41, g), read: D }).state.man.hprev === hashText(plain(ownEmpty(D.state!))), "a state record read, then changed: `hprev` is not of the changed record");
  }
  { // how often a long text is written out in a step: of what was read, never, for all its hashes in the check and in the next commit; of what
    // is computed, at each hash and in the store. What holds many small values is written out anew
    const real = JSON.stringify, made = (fn: () => void): number => { let n = 0; JSON.stringify = ((v: unknown, ...a: []) => { if (typeof v === "string" && v.length >= 4000) n++; return real(v, ...a); }) as typeof JSON.stringify; try { fn(); } finally { JSON.stringify = real; } return n; };
    const t = new M.MemoryStore(), y = "y", g1 = 1, ns: number[] = [];
    t.fence(g1);
    let T!: Txn;
    for (let n = 1; n <= 2; n++) {
      const D1 = t.read(y);
      ns.push(made(() => { M.check(D1, { g: g1 }); }), made(() => { T = M.prepare({ ...chainSpec(D1, n, g1), read: D1 }); }), made(() => { if (t.commit(y, n - 1, g1, T) !== "ok") throw new Error("no commit"); }), made(() => { M.check(t.read(y), { g: g1 }); }));
    }
    f.ok(ns.join() === "0,3,2,0,0,5,3,0", `the long texts written out by a check, a commit's computation, the store and the check of what it has, for two commits with one long text in the state and one and two in the outbox: ${ns.join(", ")}`);
    const many = { long: long(4000), list: Array.from({ length: 2000 }, (_, i) => ({ i })) }, D3 = t.read(y);
    if (t.commit(y, 2, g1, M.prepare({ ...chainSpec(D3, 3, g1), read: D3, payload: many, outbox: [] })) !== "ok") throw new Error("no commit");
    const D4 = t.read(y);
    f.ok(made(() => { M.canonical(D4.state); }) === 1, "the text of a list of many small values is kept, whose parts take more than it");
  }
  // a long string is written in parts: its text and its hash are those of the whole, wherever a pair of surrogates, or half of one, lies
  for (const at of [65_534, 65_535, 65_536, 131_070, 131_071, 131_072]) for (const what of ["\u{1f600}", "\ud83d", "\ude00", "\ude00\ud83d", "\"\\\n", "\u00e9"]) {
    const v = { a: `${"x".repeat(at)}${what}${"y".repeat(70_000)}` };
    f.ok(M.canonical(v) === JSON.stringify(v) && M.sha256(v) === hashText(JSON.stringify(v)), `a string with ${JSON.stringify(what)} at ${at} is not written as JSON.stringify writes it`);
  }
  // a store of the host, whose text is JSON and not canonical, and one whose text is damaged
  const D = s.read(x);
  const raw = (to: (text: string, k: string) => string): Snapshot => ({ F: D.F, state: JSON.parse(to(plain(D.state), "")) as Snapshot["state"], records: new Map([...D.records].map(([k, r]) => [k, JSON.parse(to(plain(r), k)) as StoredRecord])) });
  const at = M.outboxKey(v, D.state!.c, 1), next = plain(M.prepare({ ...chainSpec(D, 41, g), read: D }));
  for (const [what, to] of NOT_CANONICAL) {
    const E = raw(to);
    f.ok(plain(E.state) === plain(D.state) && to(plain(D.state)) !== plain(D.state) && M.check(E, { g }).verdict === "pass" && plain(M.prepare({ ...chainSpec(E, 41, g), read: E })) === next, `a store's text ${what}: the check says ${JSON.stringify(M.check(E, { g })).slice(0, 200)}`);
  }
  const bad = M.check(raw((t, k) => (k === at ? t.replace("the message", "the massage") : t)), { g });
  f.ok(bad.verdict === "breach" && bad.failed.join("; ") === `K5: the outbox entries of ${D.state!.c} do not hash to hout; K3: ${at} does not hash to its hash in live`, `a store's text damaged: ${JSON.stringify(bad).slice(0, 300)}`);
}

// ---------------------------------------------------------------------------------------------------------------

const GATES: [string, (M: M, f: Fails) => void][] = [
  ["ref", gateRef], ["check", gateCheck], ["texts", gateTexts], ["rule", gateRule], ["g2", gateG2], ["p5run", gateP5run], ["op6", gateOp6], ["models", gateModels],
];

async function main(): Promise<number> {
  checkArgs(["quick", "no-mutants"], { gate: GATES.map(([n]) => n), mutant: MUTATIONS.map((m) => m.name) });
  const only = argOf("gate"), onlyMutant = argOf("mutant");
  const noMutants = process.argv.includes("--no-mutants");
  // a selection that runs nothing is an error, never an empty pass
  if (only && !GATES.some(([n]) => n === only)) throw new Error(`unknown gate ${only}; the gates: ${GATES.map(([n]) => n).join(", ")}`);
  if (onlyMutant && !MUTATIONS.some((m) => m.name === onlyMutant)) throw new Error(`unknown mutation ${onlyMutant}; the mutations: ${MUTATIONS.map((m) => m.name).join(", ")}`);
  if (onlyMutant && noMutants) throw new Error("--mutant and --no-mutants exclude each other");
  const gates = GATES.filter(([n]) => !only || n === only);
  let failed = 0;
  const t0 = performance.now();
  const attempt = (M: M, g: (M: M, f: Fails) => void) => { const f = new Fails(); try { g(M, f); } catch (e) { f.list.push(`throws: ${e}`); } return f.list; };
  const run = (M: M) => gates.map(([n, g]) => { const t = performance.now(); return { n, fails: attempt(M, g), ms: performance.now() - t }; });
  if (!onlyMutant) {
    console.log("the store's code:");
    for (const { n, fails, ms } of run(await load())) {
      console.log(`  ${fails.length ? "FAIL" : "ok  "} ${n} (~${(ms / 1000).toFixed(1)} s)${fails.map((x) => `\n         ${x}`).join("")}`);
      if (fails.length) failed++;
    }
  }
  if (!noMutants) {
    console.log("the mutations (those of G6 that M3 carries, and some beyond them); each must fail the gate it names:");
    for (const mu of MUTATIONS.filter((m) => !onlyMutant || m.name === onlyMutant)) {
      // (with --gate, every mutation meets that gate, and one that is another's may survive it)
      const at = only ?? mu.gate, fails = attempt(await load(mu), GATES.find(([n]) => n === at)![1]), res = fails.length > 0;
      // (one that cannot run is not one that its gate finds)
      const broken = fails.some((x) => /\b(ReferenceError|TypeError)\b/.test(x)), bad = broken || (!res && at === mu.gate);
      console.log(`  ${res && !broken ? "ok  " : bad ? "FAIL" : "--  "} ${mu.name}: ${mu.what}: ${broken ? "it cannot run" : res ? `fails ${at}` : `survives gate ${at}`}`);
      if (res) console.log(`         ${at}: ${fails[0]}`);
      if (bad) failed++;
    }
  }
  console.log(failed ? `durable-store: ${failed} FAILED` : `durable-store: ${passed({ gate: only, code: !onlyMutant, mutants: noMutants ? 0 : MUTATIONS.length, one: onlyMutant })} (~${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return failed ? 1 : 0;
}
let code = 1;
try { code = await main(); } finally { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); }
process.exit(code);
