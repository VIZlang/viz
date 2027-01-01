// Differential test: the checker against the reference explorer (reference.ts) on the cases of test/exactness and
// on many small random services and components (generate.ts). For each pair, both must give the same verdict; for a
// violation, the checker's kind and property must be one of those the reference finds at the first breadth-first
// level that has a violation, and at that same level. (When several violations tie at that level, which one the
// checker reports depends on its fixed exploration order, which the reference does not follow.)
//
//   tsx packages/vizlang/test/differential/run.ts [--count N] [--from SEED] [--verbose] [--checker <module>]
//
// --checker runs another build of the checker (a module that exports `check`, such as an older dist/check/oracle.js),
// to see which pairs tell it apart from the reference.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { check as CheckFn } from "../../src/check/oracle.js";
import { parse } from "../../src/lang/parser.js";
import { buildModel } from "../../src/lang/typecheck.js";
import { Domains } from "../../src/check/domains.js";
import { generate } from "./generate.js";
import { RefResult, referenceCheck } from "./reference.js";
import { endOfSeeds, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 300);
const from = Number(opt("--from") ?? 1);
const verbose = args.includes("--verbose");
const checkerPath = opt("--checker");
// a build of the checker given by path is not part of a part's identity (shard.ts binds the repository's sources):
// with it, the seeds run in one process
if (checkerPath && (args.includes("--shard") || args.includes("--merge"))) throw new Error("--checker runs in one process: it cannot be split with --shard or merged with --merge");
const { check } = (await import(checkerPath ? pathToFileURL(path.resolve(checkerPath)).href : "../../src/check/oracle.js")) as { check: typeof CheckFn };
const MAIN_BUDGET = 300_000, REF_BUDGET = 1_000_000;

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const exactDir = path.join(repo, "test", "exactness");
// the fixtures of test/exactness, read once: expected.json and the two files of each case it lists, as the cases below
// read them, and nothing else of the tree. The cases are tested from these bytes, and their digest is the one a merge
// compares, so a merge accepts part 1 only if part 1 tested the fixtures as they are now (a file changed on disk
// while part 1 ran changes nothing part 1 tested)
type Case = { dir: string; result: string; property?: string };
const expectedBytes = fs.readFileSync(path.join(exactDir, "expected.json"));
const expected = JSON.parse(expectedBytes.toString("utf8")) as { cases: Case[] };
const caseFiles = expected.cases.map((c) => ({ c, svc: fs.readFileSync(path.join(exactDir, c.dir, "service.viz")), comp: fs.readFileSync(path.join(exactDir, c.dir, "component.viz")) }));
const fixtures = (() => {
  const h = createHash("sha256");
  const add = (name: string, bytes: Buffer) => { h.update(name + "\0"); h.update(bytes); h.update("\0"); };
  add("expected.json", expectedBytes);
  for (const f of caseFiles) { add(`${f.c.dir}/service.viz`, f.svc); add(`${f.c.dir}/component.viz`, f.comp); }
  return h.digest("hex");
})();
const sh = shardOf(args, from, count, fixtures);

type Outcome = "agree" | "skip" | "disagree";
const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0, ties = 0;

function compare(name: string, svc: string, comp: string): Outcome {
  const main = check(svc, comp, { maxStates: MAIN_BUDGET });
  if (main.result === "error") { bump("skipped: does not typecheck"); return "skip"; }
  if (main.result === "inconclusive") { bump("skipped: checker budget exhausted"); return "skip"; }
  const ref: RefResult = referenceCheck(svc, comp, REF_BUDGET);
  if (ref.result === "inconclusive") { bump("skipped: reference budget exhausted"); return "skip"; }
  if (ref.result === "error") { bump("skipped: does not typecheck"); return "skip"; }
  let ok: boolean, what: string;
  if (main.result === "proved") {
    ok = ref.result === "proved";
    what = "proved";
  } else if (main.kind === "unreachable_goal") {
    ok = ref.result === "unreachable_goal";
    what = "violation/unreachable_goal";
  } else {
    const level = main.steps.length - 1 - (main.kind === "deadlock" || main.kind === "obligation" ? 0 : 1);
    ok = ref.result === "violation" && ref.level === level &&
      ref.failures.some((f) => f.kind === main.kind && f.property === main.property);
    what = `violation/${main.kind}`;
    if (ref.result === "violation" && new Set(ref.failures.map((f) => `${f.kind}/${f.property ?? ""}`)).size > 1) ties++;
  }
  if (!ok) {
    disagreements++;
    const mainDesc = main.result === "proved" ? "proved" : `${main.kind}${main.property ? "/" + main.property : ""} after ${main.steps.length} steps`;
    console.log(`DISAGREE ${name}: checker ${mainDesc}; reference ${JSON.stringify(ref)}`);
    if (verbose) console.log(`--- service\n${svc}\n--- component\n${comp}`);
    return "disagree";
  }
  bump(`agree: ${what}`);
  for (const p of paths(svc, comp)) bump(`path exercised by agreeing pairs: ${p}`);
  return "agree";
}

/** Which ways of handling values a pair goes through (see src/check/domains.ts). */
function paths(svc: string, comp: string): string[] {
  const model = buildModel(parse(svc, "service"), parse(comp, "component"));
  const d = new Domains(model.service, model.component, model.service.properties.map(() => []));
  const out = new Set<string>();
  for (const c of d.classes) {
    if (c.kind === "opaque") { out.add("opaque values renamed"); continue; }
    out.add("int values renamed");
    if (c.items.some((it) => "c" in it)) out.add("int values renamed around constants");
    if (c.items.filter((it) => "r" in it).length > 1) out.add("int values renamed in several regions");
  }
  const intSlots = [...d.varSlots, ...d.fieldSlots.flatMap((m) => [...m.values()].flat())].filter((s) => s.type.k === "int");
  if (intSlots.some((s) => s.cls < 0)) out.add("int values listed in full");
  return [...out];
}

// the cases that need exact domains
// in part 1 of a sharded run only (shard.ts)
for (const f of sh.first ? caseFiles : []) {
  const c = f.c;
  const svc = f.svc.toString("utf8");
  const comp = f.comp.toString("utf8");
  const o = compare(`test/exactness/${c.dir}`, svc, comp);
  if (o !== "agree") {
    // a disagreement is counted by `compare`; a skip is a failure here, not one of the random pairs a run may skip
    if (o === "skip") disagreements++;
    console.log(`  test/exactness/${c.dir} must agree with the reference (got: ${o})`);
  }
  const r = check(svc, comp);
  const got = `${r.result}${"property" in r && r.property ? "/" + r.property : ""}`;
  if (got !== `${c.result}${c.property ? "/" + c.property : ""}`) {
    disagreements++;
    console.log(`  test/exactness/${c.dir} must give ${c.result}${c.property ? "/" + c.property : ""} (got: ${got})`);
  }
}

const t0 = Date.now();
for (const seed of sh.seeds) {
  const g = generate(seed);
  compare(`seed ${seed}`, g.service, g.component);
}
({ disagreements, extra: { ties } } = endOfSeeds(sh, { disagreements, tally, extra: { ties } }));
console.log(`differential test: ${count} random pairs (seeds ${from}..${from + count - 1}) and ${expected.cases.length} exactness cases in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
console.log(`  violations where the reference found several kinds or properties at the same level: ${ties}`);
const skipped = [...tally].filter(([k]) => k.startsWith("skipped")).reduce((a, [, v]) => a + v, 0);
if (disagreements) { console.log(`differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped > count / 5) { console.log(`differential test FAILED: too many skipped pairs (${skipped})`); process.exit(1); }
console.log("differential test PASSED: the checker and the reference agree on every pair");
