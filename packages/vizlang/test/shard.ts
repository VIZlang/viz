// The seeds of a differential test (test/differential/shard.ts): a whole run, and the merge of its parts, take every
// seed of --count or fail; and the cases of test/exactness are all compared. Run on run.ts, in a copy of the sources,
// as it is and with a fault: a run that takes no seed, parts that lose half of theirs or run those of another part, a
// reference that gives up on an exactness case. And run-timed.ts on no program, on too few for its table of rules, and on 3,000 that miss
// the least counts of --periodic.
//   tsx test/shard.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shardOf } from "./differential/shard.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkg, "..", "..");
const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-shard-"));
const COUNT = 10;
// (run-timed.ts imports the package `typescript`: the copies, in directories below this one, find this checkout's)
{
  const dir = path.join(tmp, "node_modules", "typescript");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "typescript", main: "index.js" }));
  fs.writeFileSync(path.join(dir, "index.js"), `module.exports = require(${JSON.stringify(createRequire(import.meta.url).resolve("typescript"))});\n`);
}

/** A copy of what run.ts reads, with one edit of a file of test/differential; its directory. */
let copies = 0;
function copy(file?: string, from = "", to = ""): string {
  const dir = path.join(tmp, `c${copies++}`), p = path.join(dir, "packages", "vizlang");
  fs.mkdirSync(p, { recursive: true });
  fs.copyFileSync(path.join(pkg, "package.json"), path.join(p, "package.json"));
  fs.cpSync(path.join(pkg, "src"), path.join(p, "src"), { recursive: true });
  fs.cpSync(path.join(pkg, "tz"), path.join(p, "tz"), { recursive: true });
  fs.cpSync(path.join(pkg, "test", "differential"), path.join(p, "test", "differential"), { recursive: true });
  fs.cpSync(path.join(root, "test", "exactness"), path.join(dir, "test", "exactness"), { recursive: true });
  if (file) {
    const f = path.join(p, "test", "differential", file), text = fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
    const n = text.split(from).length - 1;
    if (n !== 1) throw new Error(`the text to replace occurs ${n} times in ${file}: ${from}`);
    fs.writeFileSync(f, text.replace(from, () => to));
  }
  return dir;
}
interface Ran { code: number | null; out: string }
const run = (dir: string, ...args: string[]): Promise<Ran> => ran(dir, "run.ts", args.includes("--count") ? args : ["--count", String(COUNT), ...args]);
/** a script of test/differential in the copy `dir`, or in this checkout */
const ran = (dir: string, script: string, args: string[]): Promise<Ran> => new Promise((resolve) => {
  const p = spawn(process.execPath, [tsx, path.join(dir, "packages", "vizlang", "test", "differential", script), ...args], { cwd: dir });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  p.on("error", (e) => resolve({ code: null, out: out + e.message }));
  p.on("close", (code) => resolve({ code, out }));
});
/** the parts of a run, two if not said, and their merge */
async function split(dir: string, k = 2, ...args: string[]): Promise<{ parts: Ran[]; merge: Ran }> {
  const parts = await Promise.all(Array.from({ length: k }, (_x, i) => run(dir, ...args, "--shard", `${i + 1}/${k}`)));
  const file = path.join(dir, "parts.json");
  fs.writeFileSync(file, `[${parts.map((p) => /^SHARD-RESULT (.*)$/m.exec(p.out)?.[1] ?? "null").join(",")}]`);
  return { parts, merge: await run(dir, ...args, "--merge", file) };
}
/** what a run says but its time */
const said = (r: Ran) => r.out.replace(/ in ~[\d.]+ s$/m, "").trim();
const last = (r: Ran) => r.out.trim().split("\n").pop() ?? "";
const SHORT = /differential test FAILED: \d+ seeds were run, .* of --count/;

try {
  console.log("[a run in parts compares what a whole run compares]");
  {
    const dir = copy();
    const [whole, two] = await Promise.all([run(dir), split(dir)]);
    line(whole.code === 0 && /PASSED/.test(whole.out), `a whole run of ${COUNT} seeds: ${last(whole)}`);
    line(two.parts.every((p) => p.code === 0) && two.merge.code === 0 && said(two.merge) === said(whole), `two parts and their merge say the same: ${last(two.merge)}`);
  }

  console.log("[a run that does not compare every seed fails]");
  {
    const SEEDS = "for (let o = i - 1; o < count; o += k) yield from + o;";
    const [none, skip] = await Promise.all([
      run(copy("shard.ts", SEEDS, "")),
      run(copy("run.ts", "referenceCheck(svc, comp, REF_BUDGET)", "referenceCheck(svc, comp, name.startsWith(\"test/\") ? 1 : REF_BUDGET)")),
    ]);
    const half = await split(copy("shard.ts", SEEDS, "for (let o = i - 1; o < count; o += k > 1 ? 2 * k : k) yield from + o;"));
    const first = await split(copy("shard.ts", SEEDS, "for (let o = 0; o < count; o += k) yield from + o;"));
    // three parts of the middle one's seeds: as many as the run's, and with the same sum
    const middle = await split(copy("shard.ts", SEEDS, "for (let o = k > 1 ? 1 : 0; o < count; o += k) yield from + o;"), 3, "--count", "9");
    line(middle.parts.every((p) => p.code === 0) && middle.merge.code === 1 && SHORT.test(middle.merge.out), `the merge of three parts that all run the seeds of the second: ${last(middle.merge)}`);
    line(none.code === 1 && SHORT.test(none.out), `a whole run that takes no seed: ${last(none)}`);
    line(half.parts.every((p) => p.code === 0) && half.merge.code === 1 && SHORT.test(half.merge.out), `the merge of parts that lose half their seeds: ${last(half.merge)}`);
    line(first.parts.every((p) => p.code === 0) && first.merge.code === 1 && SHORT.test(first.merge.out), `the merge of two parts that both run the seeds of the first: ${last(first.merge)}`);
    line(skip.code === 1 && /must agree with the reference \(got: skip\)/.test(skip.out), `an exactness case the reference does not finish: ${last(skip)}`);
  }

  console.log("[run-timed.ts says what a run of few programs holds]");
  {
    for (const mode of [[], ["--entries"], ["--periodic"], ["--frontend"], ["--zones"]]) {
      const none = await ran(root, "run-timed.ts", [...mode, "--count", "0"]);
      line(none.code === 1 && /FAILED: --count is 0/.test(none.out) && !/PASSED/.test(none.out), `${mode.join("") || "no option"}, --count 0: ${last(none)}`);
    }
    for (const f of ["run-keyed.ts", "run-e4.ts", "run-collections.ts", "run-faults.ts"]) {
      const none = await ran(root, f, ["--count", "0"]);
      line(none.code === 1 && /FAILED: --count is 0/.test(none.out) && !/PASSED/.test(none.out), `${f} --count 0: ${last(none)}`);
    }
    // the least counts of --periodic, from 3,000 programs on: the merge of a part that says it ran them, and in none of
    // them was a period skipped
    const least = async (dir: string): Promise<Ran> => {
      const one = await ran(dir, "run-timed.ts", ["--periodic", "--count", "1", "--shard", "1/1"]);
      const part = JSON.parse(/^SHARD-RESULT (.*)$/m.exec(one.out)?.[1] ?? "null") as { run: { args: string[] }; seeds: { n: number }; extra: Record<string, number>; tally: Record<string, number> };
      part.run.args = part.run.args.map((x) => (x === "--count 1" ? "--count 3000" : x));
      part.seeds.n = 3000;
      for (const k of Object.keys(part.extra)) if (/prov|viol/.test(k)) part.extra[k] = 1500;
      part.tally = { "agree: proved": 1500, "agree: violation/property": 1500 };
      const file = path.join(tmp, "least.json");
      fs.writeFileSync(file, JSON.stringify([part]));
      return ran(dir, "run-timed.ts", ["--periodic", "--count", "3000", "--merge", file]);
    };
    const short = await least(copy()), unheld = await least(copy("run-timed.ts", "if (short.length && count >= 3000)", "if (short.length && count >= 30000)"));
    line(short.code === 1 && /FAILED: too few programs: periods skipped, proofs: 0, and not 150/.test(short.out), `--periodic, 3,000 programs with no period skipped: ${last(short).slice(0, 130)}`);
    line(unheld.code === 0 && /PASSED/.test(unheld.out), `mutation 'the least counts are held from 30,000 on': ${last(unheld)}`);
    const few = await ran(root, "run-timed.ts", ["--frontend", "--count", "5"]), says = few.out.split("\n").find((x) => /cells of the table/.test(x))?.trim();
    line(few.code === 0 && !!says && /are NOT held by a run of fewer than 150 programs: this one reaches \d+ of them/.test(says) && !/are reached/.test(few.out), `--frontend --count 5: ${says ?? "nothing of its table"}`);
  }

  console.log("[what is refused]");
  {
    const refused = (args: string[], count: number): string | null => { try { shardOf(args, 1, count); return null; } catch (e) { return (e as Error).message; } };
    for (const n of [2.5, 0.5, Infinity, NaN, -1, 2 ** 53]) { const why = refused([], n); line(!!why && /not whole numbers/.test(why), `--count ${n}: ${why ?? "taken"}`); }
    const part = (i: number) => ({ run: shardOf(["--count", "4", "--shard", `${i}/2`], 1, 4).run, seeds: { n: 2, own: true }, disagreements: 0, tally: {}, extra: {} });
    const file = path.join(tmp, "list.json");
    const merge = (parts: unknown[]) => { fs.writeFileSync(file, JSON.stringify(parts)); return refused(["--count", "4", "--merge", file], 4); };
    line(merge([part(1), part(2)]) === null, "the two parts of a run are taken");
    for (const [what, parts] of [["no part", []], ["one part of two", [part(1)]], ["one part twice", [part(1), part(1)]]] as const) {
      const why = merge([...parts]);
      line(!!why && /are not the k parts, each once/.test(why), `a merge of ${what}: ${why ? "refused" : "taken"}`);
    }
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

console.log(failures ? `\n${failures} of ${failures + passes} checks FAILED` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
